// @vitest-environment jsdom
import { parsePlan, serializePlan } from "@app/io";
import { HISTORY_STORAGE_KEY, loadPersistedHistory } from "@app/persistence";
import { createInitialPlan } from "@app/schema";
import { useApp } from "@app/store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../../App";
import { mockPopover } from "../../test/mockPopover";

type TestTool = {
  name: string;
  inputSchema: unknown;
  annotations: { readOnlyHint: boolean };
  execute: (input?: unknown, options?: { signal: AbortSignal }) => unknown;
};

function installBrowserContext(rejectName?: string) {
  const registered = new Map<string, TestTool>();
  const registerTool = vi.fn(
    async (tool: TestTool, { signal }: { signal: AbortSignal }) => {
      if (registered.has(tool.name) || tool.name === rejectName) {
        throw new Error(`Could not register ${tool.name}`);
      }
      registered.set(tool.name, tool);
      signal.addEventListener("abort", () => registered.delete(tool.name), {
        once: true,
      });
    },
  );
  Object.defineProperty(document, "modelContext", {
    value: { registerTool },
    configurable: true,
  });
  return { registered, registerTool };
}

const wall = {
  a: { x: 40.5, y: 80.25 },
  b: { x: 440.5, y: 80.25 },
  thickness: 10,
};

mockPopover();

beforeEach(() => {
  localStorage.clear();
  useApp.getState().loadPlan(createInitialPlan());
  useApp.getState().setTool("select");
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "modelContext");
});

it("renders the editor when WebMCP is absent", () => {
  render(<App />);
  expect(screen.getByLabelText("Floor plan canvas")).toBeTruthy();
});

it("owns tool registration across mount, plan replacement and unmount", () => {
  const { registered, registerTool } = installBrowserContext();
  const editor = render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  expect([...registered.keys()]).toEqual(["get_plan", "add_wall"]);
  expect(registerTool).toHaveBeenCalledTimes(4);
  const staleAdd = registerTool.mock.calls[1][0].execute;
  expect(staleAdd(wall)).toMatchObject({ ok: false });

  const oldPlan = useApp.getState().plan;
  const oldProjectAdd = registered.get("add_wall")!.execute;
  const newPlan = createInitialPlan();
  newPlan.meta.name = "Imported drawing";
  act(() => {
    useApp.getState().loadPlan(newPlan);
    // Exercise a callback already dispatched before React can clean up.
    const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
    expect(oldProjectAdd(wall)).toMatchObject({
      ok: false,
      error: expect.stringContaining("Rediscover"),
    });
    expect(useApp.getState().plan).toBe(newPlan);
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(saved);
  });
  expect([...registered.keys()]).toEqual(["get_plan", "add_wall"]);
  const activeAdd = registered.get("add_wall")!.execute;
  expect(activeAdd).not.toBe(oldProjectAdd);
  expect(oldProjectAdd(wall)).toMatchObject({ ok: false });
  expect(registered.get("get_plan")!.execute({})).toMatchObject({
    plan: { meta: { name: "Imported drawing" } },
  });
  act(() => expect(activeAdd(wall)).toMatchObject({ ok: true }));
  act(() => useApp.getState().undo());
  act(() => useApp.getState().redo());
  expect(oldPlan.walls).toEqual([]);
  expect(registered.get("add_wall")!.execute).toBe(activeAdd);
  expect(registerTool).toHaveBeenCalledTimes(6);

  editor.unmount();
  expect(registered.size).toBe(0);
  expect(activeAdd(wall)).toMatchObject({ ok: false });
  expect(useApp.getState().plan.walls).toHaveLength(1);
});

it("rolls back partial registration when the browser rejects a tool", async () => {
  const { registered } = installBrowserContext("add_wall");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    render(<App />);
    await waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(registered.size).toBe(0);
    expect(screen.getByLabelText("Floor plan canvas")).toBeTruthy();
  } finally {
    warn.mockRestore();
  }
});

it("rejects malformed or cancelled calls and leaves history and the current drag intact", () => {
  const { registered } = installBrowserContext();
  render(<App />);
  const add = registered.get("add_wall")!.execute;
  expect(registered.get("add_wall")!.inputSchema).toMatchObject({
    required: ["a", "b", "thickness"],
    additionalProperties: false,
  });
  const plan = useApp.getState().plan;
  const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
  for (const input of [
    null,
    {},
    { ...wall, planId: "another project" },
    { ...wall, a: { x: "40.5", y: 80.25 } },
    { ...wall, a: { x: Number.MAX_VALUE, y: 0 } },
    { ...wall, b: wall.a },
    { ...wall, b: { x: 40.75, y: 80.25 } },
    { ...wall, thickness: 0.1 },
    { ...wall, thickness: Number.POSITIVE_INFINITY },
  ]) {
    expect(add(input)).toMatchObject({ ok: false, error: expect.any(String) });
  }
  const controller = new AbortController();
  controller.abort();
  expect(add(wall, { signal: controller.signal })).toMatchObject({ ok: false });

  act(() => useApp.getState().beginLiveDrag());
  expect(add(wall)).toMatchObject({
    ok: false,
    error: expect.stringContaining("drag"),
  });
  expect(useApp.getState().liveDragItems).toBe(plan.items);
  expect(useApp.getState().plan).toBe(plan);
  expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(saved);
});

it("rejects out-of-range dimensions and renders minimum thickness at the coordinate limit", () => {
  const { registered } = installBrowserContext();
  render(<App />);
  const add = registered.get("add_wall")!;
  expect(add.inputSchema).toMatchObject({
    properties: {
      a: { properties: { y: { minimum: -1_000_000, maximum: 1_000_000 } } },
      b: { properties: { y: { minimum: -1_000_000, maximum: 1_000_000 } } },
      thickness: { minimum: 1, maximum: 1_000_000 },
    },
  });
  const atY = (y: number) => ({
    a: { x: 40, y },
    b: { x: 440, y },
    thickness: 1,
  });
  const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
  for (const input of [
    atY(Number.MAX_SAFE_INTEGER - 1),
    atY(1_000_001),
    atY(-1_000_001),
    { ...wall, thickness: 1_000_001 },
  ]) {
    expect(add.execute(input)).toMatchObject({ ok: false });
  }
  expect(useApp.getState().plan.walls).toEqual([]);
  expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(saved);

  act(() => expect(add.execute(atY(1_000_000))).toMatchObject({ ok: true }));
  const polygon = screen
    .getByLabelText("Floor plan canvas")
    .querySelector('[data-layer="walls"] polygon');
  const ys = polygon
    ?.getAttribute("points")
    ?.split(" ")
    .map((p) => Number(p.split(",")[1]));
  expect(ys).toEqual([1_000_000.5, 1_000_000.5, 999_999.5, 999_999.5]);
});

it("renders, edits, undoes, redoes and persists a room made through the tools", () => {
  const { registered } = installBrowserContext();
  render(<App />);
  const get = registered.get("get_plan")!;
  const add = registered.get("add_wall")!.execute;
  expect(get.annotations.readOnlyHint).toBe(true);
  expect(get.execute({ unexpected: true })).toMatchObject({ ok: false });
  const start = useApp.getState().plan;
  const bottomLeft = { x: 40.5, y: 380.25 };
  const bottomRight = { x: 440.5, y: 380.25 };
  for (const [a, b] of [
    [wall.a, wall.b],
    [wall.b, bottomRight],
    [bottomRight, bottomLeft],
    [bottomLeft, wall.a],
  ]) {
    act(() =>
      expect(add({ a, b, thickness: 10 })).toMatchObject({
        ok: true,
        wallId: expect.any(String),
        createdWalls: [{ id: expect.any(String), a, b, thickness: 10 }],
      }),
    );
  }
  const canvas = screen.getByLabelText("Floor plan canvas");
  expect(canvas.querySelectorAll('[data-layer="walls"] polygon')).toHaveLength(
    4,
  );
  expect(canvas.querySelectorAll('[data-layer="rooms"] polygon')).toHaveLength(
    1,
  );

  const plan = useApp.getState().plan;
  expect(plan.walls).toHaveLength(4);
  expect(start.walls).toEqual([]);
  const snapshot = get.execute({}) as { plan: typeof plan };
  expect(snapshot).toMatchObject({
    ok: true,
    units: "cm",
    coordinates: {
      positiveX: "right",
      positiveY: "down",
      wallEndpoints: "centerline",
    },
    plan,
  });
  snapshot.plan.walls[0].a.x = -100;
  expect(useApp.getState().plan).toBe(plan);
  expect(plan.walls[0].a.x).toBe(40.5);
  expect(loadPersistedHistory()?.past).toHaveLength(4);

  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(useApp.getState().plan.walls).toHaveLength(3);
  expect(canvas.querySelector('[data-layer="rooms"] polygon')).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Redo" }));
  expect(useApp.getState().plan.walls).toEqual(plan.walls);
  expect(loadPersistedHistory()?.present.walls).toEqual(plan.walls);

  const first = plan.walls[0];
  act(() => {
    useApp.getState().selectWall(first.id);
    useApp.getState().translateSelection(20, 0);
  });
  expect(useApp.getState().plan.walls[0].a.x).toBe(first.a.x + 20);
  const imported = parsePlan(serializePlan(useApp.getState().plan));
  expect(imported.walls).toEqual(useApp.getState().plan.walls);
});

it("returns the committed geometry after the normal T-junction split and weld", () => {
  const { registered } = installBrowserContext();
  render(<App />);
  act(() => useApp.getState().addWall({ ...wall, id: "host" }));
  const stem = {
    a: { x: 180.5, y: 83.25 },
    b: { x: 180.5, y: 180.25 },
    thickness: 10,
  };
  let result: unknown;
  act(() => {
    result = registered.get("add_wall")!.execute(stem);
  });
  const [host, split, added] = useApp.getState().plan.walls;
  expect(host.id).toBe("host");
  expect(host.b).toEqual({ x: 180.5, y: 80.25 });
  expect(split.a).toEqual(host.b);
  expect(added.a).toEqual(host.b);
  expect(result).toEqual({
    ok: true,
    wallId: added.id,
    createdWalls: [split, added],
  });
});

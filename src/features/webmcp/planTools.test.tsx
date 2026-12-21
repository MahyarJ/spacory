// @vitest-environment jsdom
import { parsePlan, serializePlan } from "@app/io";
import { HISTORY_STORAGE_KEY, loadPersistedHistory } from "@app/persistence";
import { createInitialPlan } from "@app/schema";
import { useApp } from "@app/store";
import { DEFAULT_VIEW, VIEW_STORAGE_KEY } from "@app/viewport";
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

function gestureCanvas() {
  const canvas = screen.getByLabelText(
    "Floor plan canvas",
  ) as unknown as SVGSVGElement;
  canvas.setPointerCapture = vi.fn();
  canvas.hasPointerCapture = vi.fn(() => false);
  return canvas;
}

function canvasPointer(
  canvas: SVGSVGElement,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  pointerId: number,
  clientX: number,
  clientY: number,
  pointerType = "mouse",
  buttons = type === "pointerdown" || type === "pointermove" ? 1 : 0,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    clientX,
    clientY,
    buttons,
  });
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    pointerType: { value: pointerType },
  });
  fireEvent(canvas, event);
}

const toolNames = [
  "get_plan",
  "add_wall",
  "add_opening",
  "update_opening",
  "remove_opening",
  "move_wall",
  "remove_wall",
  "add_fixture",
  "update_fixture",
  "set_plan_label",
  "add_cabinet",
  "update_cabinet",
  "add_outline",
  "update_outline",
  "remove_plan_object",
  "add_stair",
  "extend_stair",
  "update_stair",
  "undo",
  "redo",
  "fit_view",
  "export_plan_data",
  "get_rooms",
  "set_room_name",
];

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
  expect([...registered.keys()]).toEqual(toolNames);
  expect(registerTool).toHaveBeenCalledTimes(toolNames.length * 2);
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
  expect([...registered.keys()]).toEqual(toolNames);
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
  expect(registerTool).toHaveBeenCalledTimes(toolNames.length * 3);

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
    planVersion: expect.any(String),
  });
});

it("creates separately detected rooms with hosted openings that follow manual edits", () => {
  const { registered } = installBrowserContext();
  render(<App />);
  const call = (name: string, input = {}) => {
    let result: unknown;
    act(() => {
      result = registered.get(name)!.execute(input);
    });
    return result;
  };
  const topLeft = { x: 40, y: 80 };
  const topRight = { x: 640, y: 80 };
  const bottomRight = { x: 640, y: 480 };
  const bottomLeft = { x: 40, y: 480 };
  const start = { x: 340, y: 80 };
  const end = { x: 340, y: 480 };
  for (const [a, b] of [
    [topLeft, topRight],
    [topRight, bottomRight],
    [bottomRight, bottomLeft],
    [bottomLeft, topLeft],
  ]) {
    expect(call("add_wall", { a, b, thickness: 10 })).toMatchObject({
      ok: true,
    });
  }
  const { wallId, planVersion } = call("add_wall", {
    a: start,
    b: end,
    thickness: 10,
  }) as { wallId: string; planVersion: string };

  const left = { x: 190, y: 280 };
  const right = { x: 490, y: 280 };
  expect(call("get_rooms")).toMatchObject({
    ok: true,
    planVersion,
    rooms: expect.arrayContaining([
      {
        areaCm2: 120000,
        holes: [],
        labelPoint: left,
        name: null,
        polygon: expect.any(Array),
      },
      {
        areaCm2: 120000,
        holes: [],
        labelPoint: right,
        name: null,
        polygon: expect.any(Array),
      },
    ]),
  });
  const doorInput = {
    type: "door",
    wallId,
    offset: 60,
    width: 90,
    planVersion,
  };
  const added = call("add_opening", doorInput) as {
    opening: { id: string };
    planVersion: string;
  };
  expect(added).toMatchObject({
    ok: true,
    opening: {
      type: "door",
      wallAttach: { wallId, offset: 60, length: 90 },
      props: { hingeEdge: "start", swingSide: "outside" },
    },
    centerline: { start: { x: 340, y: 140 }, end: { x: 340, y: 230 } },
  });
  const {
    opening: { id: openingId },
  } = added;
  const canvas = screen.getByLabelText("Floor plan canvas");
  expect(canvas.querySelectorAll('[data-layer="rooms"] polygon')).toHaveLength(
    2,
  );
  expect(canvas.querySelectorAll('[data-layer="items"] path')).toHaveLength(1);
  const updated = call("update_opening", {
    openingId,
    width: 100,
    hingeEdge: "end",
    swingSide: "inside",
    planVersion: added.planVersion,
  }) as { planVersion: string };
  expect(updated).toMatchObject({
    ok: true,
    opening: {
      id: openingId,
      wallAttach: { wallId, offset: 60, length: 100 },
      props: { hingeEdge: "end", swingSide: "inside" },
    },
  });
  expect(
    call("set_room_name", {
      point: right,
      name: "Bedroom",
      planVersion: updated.planVersion,
    }),
  ).toMatchObject({ ok: true, room: { name: "Bedroom", labelPoint: right } });
  expect(canvas.querySelector('[data-layer="rooms"]')?.textContent).toContain(
    "Bedroom",
  );

  const before = useApp.getState().plan;
  const hinge = canvas.querySelector('[data-layer="items"] circle');
  expect(hinge?.getAttribute("cx")).toBe("340");
  act(() => {
    useApp.getState().selectWall(wallId);
    useApp.getState().translateSelection(20, 0);
  });
  expect(
    canvas.querySelector('[data-layer="items"] circle')?.getAttribute("cx"),
  ).toBe("360");
  const after = useApp.getState().plan;
  expect(after.items).toEqual(before.items);
  expect(parsePlan(serializePlan(after)).items).toEqual(after.items);
  expect(loadPersistedHistory()?.present).toMatchObject({
    walls: after.walls,
    items: after.items,
    roomNames: after.roomNames,
  });
  expect(canvas.querySelectorAll('[data-layer="rooms"] polygon')).toHaveLength(
    2,
  );

  const read = call("get_rooms") as { planVersion: string };
  expect(
    call("set_room_name", {
      point: right,
      name: " ",
      planVersion: read.planVersion,
    }),
  ).toMatchObject({ ok: true, room: { name: null } });
  const current = call("get_plan") as { planVersion: string };
  expect(
    call("remove_opening", { openingId, planVersion: current.planVersion }),
  ).toMatchObject({ ok: true });
  expect(canvas.querySelectorAll('[data-layer="items"] path')).toHaveLength(0);
  expect(canvas.querySelectorAll('[data-layer="rooms"] polygon')).toHaveLength(
    2,
  );
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(canvas.querySelectorAll('[data-layer="items"] path')).toHaveLength(1);
});

it("names an imported room at the returned interior point beyond the wall creation limit", () => {
  const { registered } = installBrowserContext();
  const plan = createInitialPlan();
  const points = [
    { x: 1000140, y: 80 },
    { x: 1000540, y: 80 },
    { x: 1000540, y: 380 },
    { x: 1000140, y: 380 },
  ];
  plan.walls = points.map((a, i) => ({
    id: `wall-${i}`,
    a,
    b: points[(i + 1) % points.length],
    thickness: 10,
  }));
  useApp.getState().loadPlan(parsePlan(serializePlan(plan)));
  render(<App />);
  const { planVersion, rooms } = registered.get("get_rooms")!.execute({}) as {
    planVersion: string;
    rooms: Array<{ labelPoint: { x: number; y: number } }>;
  };
  const { labelPoint } = rooms[0];
  expect(labelPoint).toEqual({ x: 1000340, y: 230 });
  const name = registered.get("set_room_name")!.execute;
  expect(
    name({
      point: { x: Infinity, y: 230 },
      name: "Invalid",
      planVersion,
    }),
  ).toMatchObject({ ok: false });
  act(() => {
    expect(
      name({ point: labelPoint, name: "Imported room", planVersion }),
    ).toMatchObject({
      ok: true,
      room: { name: "Imported room", labelPoint },
    });
  });
  expect(loadPersistedHistory()?.present.roomNames).toEqual([
    { anchor: labelPoint, name: "Imported room" },
  ]);
});

it("commits an imported junction split only when the new opening still fits", () => {
  const { registered } = installBrowserContext();
  const plan = createInitialPlan();
  plan.walls = [
    { ...wall, id: "host" },
    {
      id: "stem",
      a: { x: 240.5, y: 80.25 },
      b: { x: 240.5, y: 300 },
      thickness: 10,
    },
  ];
  const imported = parsePlan(serializePlan(plan));
  useApp.getState().loadPlan(imported);
  render(<App />);
  const { planVersion } = registered.get("get_plan")!.execute({}) as {
    planVersion: string;
  };
  const add = registered.get("add_opening")!.execute;
  const input = { wallId: "host", planVersion, type: "door" };
  const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
  act(() => {
    expect(add({ ...input, offset: 75, width: 250 })).toMatchObject({
      ok: false,
      error: expect.stringContaining("splits at a junction"),
    });
  });
  expect(useApp.getState().plan).toBe(imported);
  expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(saved);

  act(() => {
    expect(add({ ...input, offset: 250, width: 90 })).toMatchObject({
      ok: true,
      opening: { wallAttach: { offset: 50, length: 90 } },
      centerline: {
        start: { x: 290.5, y: 80.25 },
        end: { x: 380.5, y: 80.25 },
      },
    });
  });
  const result = useApp.getState().plan;
  expect(result.walls).toHaveLength(3);
  expect(result.items[0].wallAttach.wallId).not.toBe("host");
  expect(loadPersistedHistory()?.past).toHaveLength(1);
});

function importedJunctionPlan(doorLength: number) {
  const plan = createInitialPlan();
  plan.walls = [
    { ...wall, id: "host" },
    {
      id: "stem",
      a: { x: 240.5, y: 80.25 },
      b: { x: 240.5, y: 300 },
      thickness: 10,
    },
    { id: "other", a: { x: 40, y: 380 }, b: { x: 440, y: 380 }, thickness: 10 },
  ];
  plan.items = [
    {
      id: "door",
      type: "door",
      wallAttach: {
        wallId: "host",
        offset: doorLength > 200 ? 75 : 220,
        length: doorLength,
      },
      thickness: 18,
      props: { hingeEdge: "start", swingSide: "outside" },
    },
    {
      id: "window",
      type: "window",
      wallAttach: { wallId: "other", offset: 20, length: 80 },
      thickness: 18,
      props: {},
    },
  ];
  return plan;
}

const openingCommands = [
  ["add_opening", { type: "window", wallId: "other", offset: 180, width: 70 }],
  ["update_opening", { openingId: "window", width: 110 }],
  ["remove_opening", { openingId: "window" }],
] as const;

it.each(
  openingCommands,
)("%s rejects loss of an unrelated door before committing", (tool, input) => {
  const { registered } = installBrowserContext();
  const imported = parsePlan(serializePlan(importedJunctionPlan(250)));
  useApp.getState().loadPlan(imported);
  render(<App />);
  const read = registered.get("get_plan")!.execute;
  const { planVersion } = read({}) as { planVersion: string };
  const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
  act(() => {
    expect(
      registered.get(tool)!.execute({ ...input, planVersion }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("remove another"),
    });
  });
  expect(useApp.getState().plan).toBe(imported);
  expect(read({})).toMatchObject({ planVersion });
  expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(saved);
});

it("rejects opening removal that would discard an unrelated hosted fixture", () => {
  const { registered } = installBrowserContext();
  const plan = importedJunctionPlan(60);
  plan.fixtures = [
    {
      id: "sink",
      type: "sink",
      side: -1,
      depth: 60,
      wallAttach: { wallId: "host", offset: 70, length: 250 },
    },
  ];
  const imported = parsePlan(serializePlan(plan));
  expect(imported.fixtures).toHaveLength(1);
  useApp.getState().loadPlan(imported);
  render(<App />);
  const { planVersion } = registered.get("get_plan")!.execute({}) as {
    planVersion: string;
  };
  act(() => {
    expect(
      registered
        .get("remove_opening")!
        .execute({ openingId: "window", planVersion }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("fixture"),
    });
  });
  expect(useApp.getState().plan).toBe(imported);
  expect(loadPersistedHistory()?.past).toHaveLength(0);
});

it.each(
  openingCommands,
)("%s reports the committed wall and attachment changes", (tool, input) => {
  const { registered } = installBrowserContext();
  const plan = importedJunctionPlan(60);
  plan.fixtures = [
    {
      id: "sink",
      type: "sink",
      side: -1,
      depth: 60,
      wallAttach: { wallId: "host", offset: 300, length: 60 },
    },
  ];
  const imported = parsePlan(serializePlan(plan));
  useApp.getState().loadPlan(imported);
  render(<App />);
  const { planVersion } = registered.get("get_plan")!.execute({}) as {
    planVersion: string;
  };
  let result: unknown;
  act(() => {
    result = registered.get(tool)!.execute({ ...input, planVersion });
  });
  const after = useApp.getState().plan;
  const { walls, items, fixtures } = after;
  const newSegment = walls.find(
    ({ id }) => !imported.walls.some((wall) => wall.id === id),
  )!;
  const door = items.find(({ id }) => id === "door")!;
  expect(newSegment).toMatchObject({ a: { x: 240.5, y: 80.25 }, b: wall.b });
  expect(door.wallAttach).toEqual({
    wallId: newSegment.id,
    offset: 20,
    length: 60,
  });
  expect(fixtures?.[0]).toHaveProperty("wallAttach", {
    wallId: newSegment.id,
    offset: 100,
    length: 60,
  });
  expect(result).toMatchObject({
    ok: true,
    wallChanges: {
      walls: {
        created: [newSegment],
        updated: [{ ...plan.walls[0], b: newSegment.a }],
        removedIds: [],
      },
      openings: {
        created: tool === "add_opening" ? [items.at(-1)] : [],
        updated: tool === "update_opening" ? [door, items[1]] : [door],
        removedIds: tool === "remove_opening" ? ["window"] : [],
      },
      fixtures: { created: [], updated: fixtures, removedIds: [] },
    },
  });
  expect(loadPersistedHistory()?.past).toHaveLength(1);
  act(() => useApp.getState().undo());
  expect(useApp.getState().plan).toEqual(imported);
});

it("rejects stale targets, invalid spans and window hinge edits without changes", () => {
  const { registered } = installBrowserContext();
  render(<App />);
  const add = registered.get("add_opening")!.execute;
  const edit = registered.get("update_opening")!.execute;
  const read = () =>
    registered.get("get_plan")!.execute({}) as { planVersion: string };
  act(() => useApp.getState().addWall({ ...wall, id: "host" }));
  const first = read();
  const window = { type: "window", wallId: "host", offset: 40, width: 100 };
  for (const input of [
    window,
    { ...window, ...first, offset: -1 },
    { ...window, ...first, width: 4 },
    { ...window, ...first, offset: 350 },
    { ...window, ...first, wallId: "missing" },
  ]) {
    expect(add(input)).toMatchObject({ ok: false, error: expect.any(String) });
  }
  expect(useApp.getState().plan.items).toEqual([]);

  act(() => {
    expect(add({ ...window, planVersion: first.planVersion })).toMatchObject({
      ok: true,
    });
  });
  const current = read();
  const { plan } = useApp.getState();
  const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
  expect(add({ ...window, planVersion: first.planVersion })).toMatchObject({
    ok: false,
    error: expect.stringContaining("planVersion"),
  });
  expect(
    edit({
      openingId: plan.items[0].id,
      width: 50,
      hingeEdge: "end",
      planVersion: current.planVersion,
    }),
  ).toMatchObject({
    ok: false,
    error: expect.stringContaining("only to doors"),
  });
  expect(
    registered.get("set_room_name")!.execute({
      point: { x: 70, y: 90 },
      name: "Outside",
      planVersion: current.planVersion,
    }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("inside") });
  expect(useApp.getState().plan).toBe(plan);
  expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(saved);
  act(() => useApp.getState().beginLiveDrag());
  expect(
    edit({
      openingId: plan.items[0].id,
      width: 50,
      planVersion: current.planVersion,
    }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("drag") });
  act(() => useApp.getState().cancelLiveDrag());

  act(() => useApp.getState().loadPlan(structuredClone(plan)));
  expect(
    edit({
      openingId: plan.items[0].id,
      width: 50,
      planVersion: current.planVersion,
    }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("replaced") });
  expect(
    registered.get("update_opening")!.execute({
      openingId: plan.items[0].id,
      width: 50,
      planVersion: current.planVersion,
    }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("planVersion") });
});

it("reports connected wall moves, vacated seam merges and deleted attachments", () => {
  const { registered } = installBrowserContext();
  render(<App />);
  const call = (name: string, input = {}) => {
    let result: unknown;
    act(() => {
      result = registered.get(name)!.execute(input);
    });
    return result;
  };
  const host = { a: { x: 0, y: 0 }, b: { x: 500, y: 0 }, thickness: 10 };
  const stem = { a: { x: 250, y: 0 }, b: { x: 250, y: 300 }, thickness: 10 };
  const { wallId: hostId } = call("add_wall", host) as { wallId: string };
  const { wallId, planVersion } = call("add_wall", stem) as {
    wallId: string;
    planVersion: string;
  };
  const door = call("add_opening", {
    type: "door",
    wallId,
    offset: 70,
    width: 90,
    planVersion,
  }) as {
    opening: { id: string };
    planVersion: string;
  };
  const partId = useApp
    .getState()
    .plan.walls.find(({ id }) => id !== wallId && id !== hostId)!.id;
  const before = useApp.getState().plan;
  expect(
    call("move_wall", {
      wallId,
      delta: { x: -250, y: 0 },
      planVersion: door.planVersion,
    }),
  ).toMatchObject({
    ok: false,
    error: expect.stringContaining("at least 1 cm"),
  });
  expect(useApp.getState().plan).toBe(before);
  const moved = call("move_wall", {
    wallId,
    delta: { x: 20, y: 0 },
    planVersion: door.planVersion,
  }) as { planVersion: string };
  expect(moved).toMatchObject({
    ok: true,
    wallChanges: {
      walls: {
        created: [],
        updated: expect.arrayContaining([
          { ...stem, id: wallId, a: { x: 270, y: 0 }, b: { x: 270, y: 300 } },
          { id: hostId, a: host.a, b: { x: 270, y: 0 }, thickness: 10 },
          { id: partId, a: { x: 270, y: 0 }, b: host.b, thickness: 10 },
        ]),
        removedIds: [],
      },
      openings: { created: [], updated: [], removedIds: [] },
    },
  });
  const canvas = screen.getByLabelText("Floor plan canvas");
  expect(
    canvas.querySelector('[data-layer="items"] circle')?.getAttribute("cx"),
  ).toBe("270");

  expect(
    call("remove_wall", { wallId, planVersion: moved.planVersion }),
  ).toMatchObject({
    ok: true,
    wallChanges: {
      walls: {
        created: [],
        updated: [{ ...host, id: hostId }],
        removedIds: [partId, wallId],
      },
      openings: { removedIds: [door.opening.id] },
    },
  });
  expect(useApp.getState().plan.items).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(useApp.getState().plan.items[0].id).toBe(door.opening.id);
  expect(
    canvas.querySelector('[data-layer="items"] circle')?.getAttribute("cx"),
  ).toBe("270");
});

it("places, edits and removes plan objects through their shared editor operations", () => {
  const { registered } = installBrowserContext();
  render(<App />);
  const canvas = screen.getByLabelText("Floor plan canvas");
  let version: string | undefined;
  const call = (name: string, input: object = {}) => {
    let result: {
      ok: boolean;
      planVersion?: string;
      object?: { id: string };
      wallId?: string;
    };
    act(() => {
      result = registered
        .get(name)!
        .execute(
          name === "add_wall" ? input : { ...input, planVersion: version },
        ) as typeof result;
    });
    if (result!.ok) version = result!.planVersion;
    return result!;
  };
  const host = call("add_wall", {
    a: { x: 40, y: 80 },
    b: { x: 440, y: 80 },
    thickness: 10,
  });
  const door = call("add_opening", {
    type: "door",
    wallId: host.wallId,
    offset: 230,
    width: 90,
  });
  expect(door.ok).toBe(true);
  const old = useApp.getState().plan;
  expect(
    call("add_fixture", { wallId: host.wallId, offset: 250, side: 1 }),
  ).toMatchObject({
    ok: false,
    error: expect.stringContaining("door"),
  });
  expect(useApp.getState().plan).toBe(old);

  const fixture = call("add_fixture", {
    wallId: host.wallId,
    offset: 80,
    side: 1,
  });
  expect(fixture).toMatchObject({
    ok: true,
    object: { side: 1, type: "sink", wallAttach: { offset: 80, length: 60 } },
  });
  expect(
    call("update_fixture", {
      fixtureId: fixture.object!.id,
      width: 80,
      depth: 45,
    }),
  ).toMatchObject({
    ok: true,
    object: { depth: 45, wallAttach: { offset: 70, length: 80 } },
  });
  expect(
    call("update_fixture", {
      fixtureId: fixture.object!.id,
      mount: { wallId: host.wallId, offset: 50, side: -1 },
    }),
  ).toMatchObject({
    ok: true,
    object: { side: -1, wallAttach: { offset: 50, length: 80 } },
  });
  expect(
    canvas.querySelector('[data-layer="fixtures"]')?.children.length,
  ).toBeGreaterThan(0);

  const label = call("set_plan_label", {
    position: { x: 40, y: 140 },
    text: "Kitchen",
  });
  expect(
    call("set_plan_label", { labelId: label.object!.id, text: "Kitchen sink" }),
  ).toMatchObject({ ok: true, object: { text: "Kitchen sink" } });
  expect(
    canvas.querySelector('[data-layer="plan-labels"]')?.textContent,
  ).toContain("Kitchen sink");

  const cabinet = call("add_cabinet", {
    a: { x: 40, y: 220 },
    b: { x: 190, y: 220 },
    depth: 60,
    side: 1,
  });
  expect(
    call("update_cabinet", {
      cabinetId: cabinet.object!.id,
      length: 180,
      upperCabinets: true,
    }),
  ).toMatchObject({
    ok: true,
    object: { b: { x: 220, y: 220 }, upperCabinets: true },
  });
  expect(
    canvas.querySelector('[data-layer="cabinets"]')?.children.length,
  ).toBeGreaterThan(0);

  const points = [
    { x: 40, y: 420 },
    { x: 190, y: 420 },
    { x: 40, y: 520 },
  ];
  const outline = call("add_outline", { points, closed: true });
  const editedPoints = [...points.slice(0, 2), { x: 40, y: 560 }];
  expect(
    call("update_outline", {
      outlineId: outline.object!.id,
      points: editedPoints,
    }),
  ).toMatchObject({
    ok: true,
    object: { points: editedPoints, closed: true },
  });
  expect(
    canvas.querySelector('[data-layer="outlines"]')?.children.length,
  ).toBeGreaterThan(0);

  const stair = call("add_stair", {
    a: { x: 500, y: 100 },
    target: { x: 500, y: 390 },
  });
  expect(stair).toMatchObject({
    ok: true,
    object: { b: { x: 500, y: 380 }, treadCount: 10 },
  });
  expect(
    call("extend_stair", {
      stairId: stair.object!.id,
      end: "b",
      target: { x: 500, y: 530 },
    }),
  ).toMatchObject({
    ok: true,
    object: { after: [{ treadCount: 5 }] },
  });
  expect(
    call("update_stair", {
      stairId: stair.object!.id,
      kind: "width",
      value: 110,
    }),
  ).toMatchObject({
    ok: true,
    object: { width: 110 },
  });
  expect(
    canvas.querySelector('[data-layer="stairs"]')?.children.length,
  ).toBeGreaterThan(0);

  for (const [type, result] of [
    ["fixture", fixture],
    ["label", label],
    ["cabinet", cabinet],
    ["outline", outline],
    ["stair", stair],
  ] as const) {
    expect(
      call("remove_plan_object", { type, objectId: result.object!.id }),
    ).toMatchObject({ ok: true });
  }
  expect(useApp.getState().plan).toMatchObject({
    fixtures: [],
    labels: [],
    cabinets: [],
    outdoorOutlines: [],
    stairs: [],
  });
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(useApp.getState().plan.stairs?.[0].id).toBe(stair.object!.id);
});

it("keeps toilets fixed and restricts enclosure edits to showers through WebMCP", () => {
  const { registered } = installBrowserContext();
  const host = { ...wall, id: "host", a: { x: 0, y: 0 }, b: { x: 400, y: 0 } };
  useApp.getState().loadPlan({
    ...createInitialPlan(),
    walls: [host],
    fixtures: [
      {
        id: "toilet",
        type: "toilet",
        depth: 70,
        side: 1,
        wallAttach: { wallId: host.id, offset: 25, length: 40 },
      },
      {
        id: "shower",
        type: "shower",
        depth: 90,
        side: 1,
        wallAttach: { wallId: host.id, offset: 190, length: 90 },
      },
    ],
  });
  render(<App />);
  const update = (fixtureId: string, input: object) => {
    const { planVersion } = registered.get("get_plan")!.execute({}) as {
      planVersion: string;
    };
    let result: unknown;
    act(() => {
      result = registered
        .get("update_fixture")!
        .execute({ fixtureId, planVersion, ...input });
    });
    return result;
  };
  const original = useApp.getState().plan;
  expect(update("toilet", { width: 50 })).toMatchObject({
    ok: false,
    error: expect.stringContaining("fixed"),
  });
  expect(update("toilet", { depth: 90 })).toMatchObject({
    ok: false,
    error: expect.stringContaining("fixed"),
  });
  expect(update("toilet", { enclosure: true })).toMatchObject({ ok: false });
  expect(update("shower", { enclosure: "true" })).toMatchObject({ ok: false });
  expect(useApp.getState().plan).toBe(original);
  expect(
    update("toilet", { mount: { wallId: host.id, side: -1, offset: 60 } }),
  ).toMatchObject({
    ok: true,
    object: { side: -1, depth: 70, wallAttach: { offset: 60, length: 40 } },
  });
  expect(update("shower", { enclosure: true, depth: 105 })).toMatchObject({
    ok: true,
    object: { enclosure: true, depth: 105 },
  });
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(useApp.getState().plan.fixtures?.[1]).toEqual(original.fixtures?.[1]);
});

it("creates and moves residential fixtures through registered tools", () => {
  const { registered } = installBrowserContext();
  const host = { ...wall, id: "host", a: { x: 0, y: 0 }, b: { x: 400, y: 0 } };
  const island = {
    id: "island",
    a: { x: 100, y: 150 },
    b: { x: 300, y: 150 },
    depth: 70,
    side: 1,
    upperCabinets: false,
  } as const;
  const angled = {
    ...island,
    id: "angled",
    a: { x: 400, y: 300 },
    b: { x: 560, y: 420 },
    side: -1,
  } as const;
  useApp.getState().loadPlan({
    ...createInitialPlan(),
    walls: [host],
    cabinets: [
      island,
      angled,
      { ...island, id: "short", b: { x: 150, y: 150 } },
      { ...island, id: "shallow", depth: 50 },
    ],
  });
  render(<App />);
  const read = () =>
    registered.get("get_plan")!.execute({}) as {
      planVersion: string;
    };
  const edit = (name: string, input: object = {}) => {
    let result: unknown;
    act(() => {
      result = registered.get(name)!.execute({
        planVersion: read().planVersion,
        ...input,
      });
    });
    return result;
  };
  const wallFace = (offset: number) => ({
    kind: "wall",
    wallId: host.id,
    side: 1,
    offset,
  });
  const cabinet = (cabinetId: string, offset: number) => ({
    kind: "cabinet",
    cabinetId,
    offset,
  });
  const free = { kind: "free", back: { x: 550, y: 80 }, angle: Math.PI / 3 };
  const add = (input: object, geometry: object) => {
    const result = edit("add_fixture", input);
    expect(result).toMatchObject({
      ok: true,
      units: "cm",
      object: { id: expect.any(String), ...geometry },
    });
    return (result as { object: { id: string } }).object.id;
  };
  const move = (fixtureId: string, placement: object, geometry: object) => {
    expect(edit("update_fixture", { fixtureId, placement })).toMatchObject({
      ok: true,
      object: { id: fixtureId, ...geometry },
    });
  };

  const stale = read().planVersion;
  add(
    { wallId: host.id, offset: 10, side: 1 },
    { type: "sink", depth: 60, wallAttach: { offset: 10, length: 60 } },
  );
  const toilet = add(
    { type: "toilet", placement: wallFace(80) },
    { type: "toilet", depth: 70, wallAttach: { offset: 80, length: 40 } },
  );
  const shower = add(
    { type: "shower", placement: wallFace(135), depth: 85, enclosure: true },
    { type: "shower", depth: 85, enclosure: true, wallAttach: { length: 90 } },
  );
  const openShower = add(
    { type: "shower", placement: wallFace(235) },
    { type: "shower", depth: 90, wallAttach: { length: 90 } },
  );
  expect(
    useApp.getState().plan.fixtures?.find(({ id }) => id === openShower),
  ).not.toHaveProperty("enclosure");
  const sink = add(
    { type: "sink", placement: cabinet(island.id, 100), width: 50 },
    { type: "sink", width: 50, back: { x: 200, y: 155 } },
  );
  const hob = add(
    { type: "hob", placement: cabinet(island.id, 35) },
    { type: "hob", width: 60, depth: 52, back: { x: 135, y: 159 } },
  );
  const electrical = add(
    { type: "electrical", placement: free },
    {
      type: "electrical",
      width: 60,
      depth: 60,
      back: free.back,
      angle: free.angle,
    },
  );
  expect(
    screen
      .getByLabelText("Floor plan canvas")
      .querySelector('[data-layer="fixtures"]')?.children,
  ).toHaveLength(7);

  move(shower, wallFace(145), { enclosure: true, wallAttach: { offset: 145 } });
  move(sink, cabinet(island.id, 130), { back: { x: 230, y: 155 } });
  move(hob, cabinet(island.id, 65), { back: { x: 165, y: 159 } });
  const before = useApp.getState().plan.fixtures;
  move(hob, cabinet(angled.id, 70), {
    back: { x: expect.closeTo(461.4), y: expect.closeTo(334.8) },
    angle: expect.closeTo(Math.atan2(-0.6, -0.8)),
  });
  const after = useApp.getState().plan.fixtures;
  expect(edit("undo")).toMatchObject({ ok: true });
  expect(useApp.getState().plan.fixtures).toEqual(before);
  expect(edit("redo")).toMatchObject({ ok: true });
  expect(useApp.getState().plan.fixtures).toEqual(after);

  move(electrical, wallFace(330), {
    wallAttach: { wallId: host.id, offset: 330, length: 60 },
  });
  expect(
    useApp.getState().plan.fixtures?.find(({ id }) => id === electrical),
  ).not.toHaveProperty("back");
  move(electrical, cabinet(angled.id, 155), { width: 60, depth: 60 });
  expect(
    useApp.getState().plan.fixtures?.find(({ id }) => id === electrical),
  ).not.toHaveProperty("wallAttach");
  move(electrical, free, { back: free.back, angle: free.angle });

  const unchanged = useApp.getState().plan;
  const history = loadPersistedHistory();
  const version = read().planVersion;
  for (const [name, input, error] of [
    [
      "add_fixture",
      { type: "toilet", placement: wallFace(10), width: 40 },
      "fixed",
    ],
    ["add_fixture", { type: "toilet", placement: free }, "Open-space"],
    [
      "add_fixture",
      { type: "shower", placement: cabinet(island.id, 70) },
      "wall face",
    ],
    [
      "add_fixture",
      { type: "sink", placement: wallFace(10), enclosure: true },
      "shower",
    ],
    ["add_fixture", { type: "hob", placement: wallFace(20) }, "cabinet"],
    ["add_fixture", { type: "hob", placement: cabinet("short", 25) }, "fit"],
    ["add_fixture", { type: "hob", placement: cabinet(island.id, 5) }, "fit"],
    [
      "update_fixture",
      { fixtureId: hob, placement: cabinet("shallow", 60) },
      "fit",
    ],
    ["update_fixture", { fixtureId: hob, placement: wallFace(20) }, "cabinet"],
    ["update_fixture", { fixtureId: toilet, placement: free }, "Open-space"],
    [
      "update_fixture",
      { fixtureId: sink, placement: wallFace(20) },
      "placement mode",
    ],
    [
      "update_fixture",
      {
        fixtureId: electrical,
        placement: { ...free, back: { x: 210, y: -2 }, angle: 0 },
      },
      "walls",
    ],
    ["update_fixture", { fixtureId: hob, depth: 72 }, "cabinet"],
    [
      "update_fixture",
      { fixtureId: hob, placement: cabinet(island.id, 70), depth: 40 },
      "separately",
    ],
    [
      "update_fixture",
      { fixtureId: hob, placement: cabinet(island.id, 70), planVersion: stale },
      "planVersion",
    ],
  ] as const) {
    expect(edit(name, input)).toMatchObject({
      ok: false,
      error: expect.stringContaining(error),
    });
  }
  expect(useApp.getState().plan).toBe(unchanged);
  expect(loadPersistedHistory()).toMatchObject({
    past: history?.past,
    future: history?.future,
  });
  expect(read().planVersion).toBe(version);

  expect(
    edit("update_fixture", { fixtureId: hob, width: 70, depth: 50 }),
  ).toMatchObject({ ok: true, object: { id: hob, width: 70, depth: 50 } });
  const fixtures = useApp.getState().plan.fixtures!;
  expect(
    edit("update_cabinet", { cabinetId: angled.id, length: 40 }),
  ).toMatchObject({ ok: true });
  expect(read()).toMatchObject({ plan: { fixtures } });
  const exported = registered.get("export_plan_data")!.execute({
    format: "json",
  }) as { text: string };
  expect(parsePlan(exported.text).fixtures).toEqual(fixtures);
  for (const { id } of fixtures) {
    expect(
      edit("remove_plan_object", { type: "fixture", objectId: id }),
    ).toMatchObject({ ok: true, objectId: id });
  }
  expect(read()).toMatchObject({ plan: { fixtures: [] } });
});

it("renders and exports free electrical placements with very large angles", () => {
  const { registered } = installBrowserContext();
  render(<App />);
  const { planVersion } = registered.get("get_plan")!.execute({}) as {
    planVersion: string;
  };
  const back = { x: 120, y: 80 };
  const angle = 1e308;
  let created!: { object: { id: string; angle: number }; planVersion: string };
  act(() => {
    created = registered.get("add_fixture")!.execute({
      type: "electrical",
      placement: { kind: "free", back, angle: -angle },
      planVersion,
    }) as typeof created;
  });
  expect(created).toMatchObject({
    ok: true,
    object: { angle: expect.any(Number) },
  });

  let moved!: { object: { id: string; angle: number } };
  act(() => {
    moved = registered.get("update_fixture")!.execute({
      fixtureId: created.object.id,
      placement: { kind: "free", back, angle },
      planVersion: created.planVersion,
    }) as typeof moved;
  });
  expect(moved).toMatchObject({ ok: true, object: { id: created.object.id } });
  const symbol = screen
    .getByLabelText("Floor plan canvas")
    .querySelector('[data-fixture="electrical"]');
  const transform = symbol?.getAttribute("transform");
  expect(transform).toMatch(/^translate\(120 80\) rotate\([-\d.]+\)$/);
  const svg = registered
    .get("export_plan_data")!
    .execute({ format: "svg" }) as {
    text: string;
  };
  expect(svg.text).toContain(`transform="${transform}"`);
  expect(Math.abs(created.object.angle)).toBeLessThanOrEqual(Math.PI);
  expect(Math.abs(moved.object.angle)).toBeLessThanOrEqual(Math.PI);
  expect(Math.cos(moved.object.angle)).toBeCloseTo(Math.cos(angle));
  expect(Math.sin(moved.object.angle)).toBeCloseTo(Math.sin(angle));
});

it("shares manual history and viewport behavior and returns export data through tools", () => {
  const { registered } = installBrowserContext();
  render(<App />);
  const call = (name: string, input = {}) => {
    let result: unknown;
    act(() => {
      result = registered.get(name)!.execute(input);
    });
    return result;
  };
  act(() => useApp.getState().addWall(wall));
  const { planVersion } = call("get_plan") as { planVersion: string };
  const saved = useApp.getState().plan;
  const undone = call("undo", { planVersion }) as { planVersion: string };
  expect(undone).toMatchObject({ ok: true, action: "undo" });
  expect(useApp.getState().plan.walls).toEqual([]);
  expect(call("redo", { planVersion })).toMatchObject({
    ok: false,
    error: expect.stringContaining("planVersion"),
  });
  const done = call("redo", { planVersion: undone.planVersion }) as {
    planVersion: string;
  };
  expect(done).toMatchObject({ ok: true, action: "redo" });
  expect(useApp.getState().plan.walls).toEqual(saved.walls);
  expect(call("redo", { planVersion: done.planVersion })).toMatchObject({
    ok: false,
    error: expect.stringContaining("no edit"),
  });

  act(() =>
    useApp.getState().setView(() => ({ panX: -1800, panY: 4000, scale: 0.2 })),
  );
  const history = localStorage.getItem(HISTORY_STORAGE_KEY);
  const fitted = call("fit_view", { planVersion: done.planVersion });
  expect(fitted).toMatchObject({
    ok: true,
    planVersion: done.planVersion,
    view: useApp.getState().view,
  });
  expect(useApp.getState().view.panX).not.toBe(-1800);
  expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(history);

  expect(call("export_plan_data", { format: "json" })).toMatchObject({
    ok: true,
    filename: "floor-plan.json",
    mediaType: "application/json",
    text: serializePlan(useApp.getState().plan),
  });
  const svg = call("export_plan_data", { format: "svg" }) as { text: string };
  expect(svg).toMatchObject({
    ok: true,
    filename: "floor-plan.svg",
    mediaType: "image/svg+xml",
  });
  expect(svg.text).toContain("<text");
  const withoutDimensions = call("export_plan_data", {
    format: "svg",
    wallLengths: false,
  }) as { text: string };
  expect(withoutDimensions.text).not.toContain("<text");
  expect(call("export_plan_data", { format: "png" })).toMatchObject({
    ok: false,
  });
  expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(history);
});

it.each([
  "undo",
  "redo",
])("%s preserves an unfinished outline and its history", (tool) => {
  const state = useApp.getState();
  state.addWall(wall);
  if (tool === "redo") state.undo();
  state.setTool("outline");
  state.setView(() => DEFAULT_VIEW);
  const { registered } = installBrowserContext();
  render(<App />);
  const canvas = gestureCanvas();
  canvasPointer(canvas, "pointerdown", 1, 100, 100);
  canvasPointer(canvas, "pointerup", 1, 100, 100);
  canvasPointer(canvas, "pointerdown", 1, 300, 100);
  canvasPointer(canvas, "pointerup", 1, 300, 100);
  const { plan, outlineDraft } = useApp.getState();
  expect(outlineDraft).toHaveLength(2);
  const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
  const { planVersion } = registered.get("get_plan")!.execute({}) as {
    planVersion: string;
  };
  const execute = registered.get(tool)!.execute;

  act(() =>
    expect(execute({ planVersion })).toMatchObject({
      ok: false,
      error: expect.stringContaining("outline"),
    }),
  );
  expect(useApp.getState().outlineDraft).toBe(outlineDraft);
  expect(useApp.getState().plan).toBe(plan);
  expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(saved);

  act(() => useApp.getState().setTool("select"));
  act(() =>
    expect(execute({ planVersion })).toMatchObject({ ok: true, action: tool }),
  );
});

it("preserves the view and wall preview when Fit is called during a wall drag", () => {
  const state = useApp.getState();
  state.setTool("wall");
  state.setView(() => ({ ...DEFAULT_VIEW, scale: 0.5 }));
  const { registered } = installBrowserContext();
  render(<App />);
  const canvas = gestureCanvas();
  canvasPointer(canvas, "pointerdown", 1, 100, 100);
  canvasPointer(canvas, "pointermove", 1, 300, 100);
  const preview = canvas.querySelector('line[stroke-dasharray="6 4"]');
  expect(preview?.getAttribute("y2")).toBe("200");
  const { view } = useApp.getState();
  const savedView = localStorage.getItem(VIEW_STORAGE_KEY);
  const { planVersion } = registered.get("get_plan")!.execute({}) as {
    planVersion: string;
  };

  act(() =>
    expect(registered.get("fit_view")!.execute({ planVersion })).toMatchObject({
      ok: false,
      error: expect.stringContaining("gesture"),
    }),
  );
  expect(useApp.getState().view).toBe(view);
  expect(localStorage.getItem(VIEW_STORAGE_KEY)).toBe(savedView);
  expect(canvas.querySelector('line[stroke-dasharray="6 4"]')).toBe(preview);

  canvasPointer(canvas, "pointerup", 1, 300, 100);
  expect(useApp.getState().plan.walls).toMatchObject([
    { a: { x: 200, y: 200 }, b: { x: 600, y: 200 } },
  ]);
});

it("rejects Fit until all touches from a canvas pinch have ended", () => {
  useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.5 }));
  const { registered } = installBrowserContext();
  render(<App />);
  const canvas = gestureCanvas();
  canvasPointer(canvas, "pointerdown", 1, 200, 200, "touch");
  canvasPointer(canvas, "pointerdown", 2, 400, 200, "touch");
  canvasPointer(canvas, "pointermove", 2, 500, 200, "touch");
  const { view } = useApp.getState();
  expect(view.scale).toBe(0.75);
  const savedView = localStorage.getItem(VIEW_STORAGE_KEY);
  const { planVersion } = registered.get("get_plan")!.execute({}) as {
    planVersion: string;
  };
  const callFitView = registered.get("fit_view")!.execute;

  act(() =>
    expect(callFitView({ planVersion })).toMatchObject({
      ok: false,
      error: expect.stringContaining("gesture"),
    }),
  );
  expect(useApp.getState().view).toBe(view);
  expect(localStorage.getItem(VIEW_STORAGE_KEY)).toBe(savedView);

  canvasPointer(canvas, "pointerup", 2, 500, 200, "touch");
  act(() => expect(callFitView({ planVersion })).toMatchObject({ ok: false }));
  canvasPointer(canvas, "pointercancel", 1, 200, 200, "touch");
  act(() =>
    expect(callFitView({ planVersion })).toMatchObject({
      ok: true,
      view: DEFAULT_VIEW,
    }),
  );
});

it("allows Fit and history tools after blur interrupts a wall drag without a release", () => {
  const state = useApp.getState();
  state.addWall(wall);
  state.setTool("wall");
  state.setView(() => DEFAULT_VIEW);
  const { registered } = installBrowserContext();
  render(<App />);
  const canvas = gestureCanvas();
  canvas.hasPointerCapture = vi.fn(() => true);
  canvas.releasePointerCapture = vi.fn();
  canvasPointer(canvas, "pointerdown", 1, 100, 240);
  canvasPointer(canvas, "pointermove", 1, 300, 240);
  expect(canvas.querySelector('line[stroke-dasharray="6 4"]')).toBeTruthy();
  const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
  const plan = useApp.getState().plan;

  fireEvent.blur(window);
  expect(canvas.releasePointerCapture).toHaveBeenCalledWith(1);
  expect(canvas.querySelector('line[stroke-dasharray="6 4"]')).toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  canvasPointer(canvas, "pointermove", 1, 300, 240, "mouse", 0);
  expect(canvas.querySelector('line[stroke-dasharray="6 4"]')).toBeNull();
  expect(useApp.getState().plan).toBe(plan);
  expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(saved);
  const { planVersion } = registered.get("get_plan")!.execute({}) as {
    planVersion: string;
  };
  act(() =>
    expect(registered.get("fit_view")!.execute({ planVersion })).toMatchObject({
      ok: true,
      planVersion,
    }),
  );
  let undone: { planVersion: string };
  act(() => {
    undone = registered.get("undo")!.execute({ planVersion }) as typeof undone;
    expect(undone).toMatchObject({ ok: true, action: "undo" });
  });
  expect(useApp.getState().plan.walls).toEqual([]);
  act(() =>
    expect(
      registered.get("redo")!.execute({ planVersion: undone.planVersion }),
    ).toMatchObject({ ok: true, action: "redo" }),
  );
  expect(useApp.getState().plan.walls).toEqual(plan.walls);
});

it.each([
  { action: "undo", button: "Confirm landing" },
  { action: "redo", button: "Cancel turn" },
])("$action preserves a pending stair turn and succeeds after $button", ({
  action,
  button,
}) => {
  const state = useApp.getState();
  const stair = {
    id: "flight",
    a: { x: 80, y: 120 },
    b: { x: 280, y: 120 },
    width: 80,
    treadCount: 8,
    upTo: "b" as const,
  };
  state.loadPlan({ ...createInitialPlan(), stairs: [stair] });
  state.addWall(wall);
  if (action === "redo") state.undo();
  state.setTool("stairs");
  state.setView(() => DEFAULT_VIEW);
  const { registered } = installBrowserContext();
  render(<App />);
  const canvas = gestureCanvas();
  canvasPointer(canvas, "pointerdown", 1, 280, 120);
  canvasPointer(canvas, "pointerup", 1, 280, 120);
  canvasPointer(canvas, "pointerdown", 1, 260, 320);
  canvasPointer(canvas, "pointerup", 1, 260, 320);
  expect(screen.getByRole("button", { name: "Confirm landing" })).toBeTruthy();
  const { plan, stairDraw } = useApp.getState();
  const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
  const readPlan = registered.get("get_plan")!.execute;
  const { planVersion } = readPlan({}) as { planVersion: string };
  const execute = registered.get(action)!.execute;

  act(() =>
    expect(execute({ planVersion })).toMatchObject({
      ok: false,
      error: expect.stringContaining("stair"),
    }),
  );
  expect(useApp.getState().stairDraw).toBe(stairDraw);
  expect(useApp.getState().plan).toBe(plan);
  expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(saved);
  expect(readPlan({})).toMatchObject({ planVersion });

  fireEvent.click(screen.getByRole("button", { name: button }));
  expect(useApp.getState().stairDraw?.confirmation).toBeUndefined();
  const latest = readPlan({}) as { planVersion: string };
  act(() =>
    expect(execute({ planVersion: latest.planVersion })).toMatchObject({
      ok: true,
      action,
    }),
  );
  expect(useApp.getState().plan.stairs).toEqual([stair]);
  expect(useApp.getState().plan.walls).toHaveLength(1);
});

it.each([
  "move_wall",
  "remove_wall",
])("%s preserves a mount on an unrelated unsplit junction", (tool) => {
  const { registered } = installBrowserContext();
  const original = parsePlan(serializePlan(importedJunctionPlan(250)));
  useApp.getState().loadPlan(original);
  render(<App />);
  const read = registered.get("get_plan")!.execute;
  const { planVersion } = read({}) as { planVersion: string };
  const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
  const input = {
    wallId: "other",
    planVersion,
    ...(tool === "move_wall" && { delta: { x: 20, y: 0 } }),
  };
  act(() => {
    expect(registered.get(tool)!.execute(input)).toMatchObject({
      ok: false,
      error: expect.stringContaining('discard attachment "door"'),
    });
  });
  expect(useApp.getState().plan).toBe(original);
  expect(read({})).toMatchObject({ planVersion });
  expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(saved);
});

it("rejects a move that would weld an endpoint beyond the supported range", () => {
  const { registered } = installBrowserContext();
  const plan = createInitialPlan();
  plan.walls = [
    { ...wall, id: "host", a: { x: 1000002, y: 0 }, b: { x: 1000002, y: 200 } },
    {
      ...wall,
      id: "moved",
      a: { x: 999820, y: 100 },
      b: { x: 999980, y: 100 },
    },
  ];
  const original = parsePlan(serializePlan(plan));
  useApp.getState().loadPlan(original);
  render(<App />);
  const read = registered.get("get_plan")!.execute;
  const { planVersion } = read({}) as { planVersion: string };
  const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
  act(() => {
    expect(
      registered.get("move_wall")!.execute({
        wallId: "moved",
        delta: { x: 19, y: 0 },
        planVersion,
      }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("±1000000 cm"),
    });
  });
  expect(useApp.getState().plan).toBe(original);
  expect(read({})).toMatchObject({ planVersion });
  expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(saved);
  act(() => {
    expect(
      registered.get("move_wall")!.execute({
        wallId: "moved",
        delta: { x: -20, y: 0 },
        planVersion,
      }),
    ).toMatchObject({
      ok: true,
      wallChanges: {
        walls: { updated: [{ id: "moved", b: { x: 999960, y: 100 } }] },
      },
    });
  });
  expect(useApp.getState().plan.walls[0]).toEqual(plan.walls[0]);
});

it("reports an opening removed by directly shortening its host", () => {
  const { registered } = installBrowserContext();
  const plan = createInitialPlan();
  plan.walls = [
    { ...wall, id: "host", a: { x: 0, y: 0 }, b: { x: 250, y: 0 } },
    { ...wall, id: "stem", a: { x: 250, y: 0 }, b: { x: 250, y: 300 } },
  ];
  plan.items = [
    {
      id: "window",
      type: "window",
      thickness: 18,
      props: {},
      wallAttach: { wallId: "host", offset: 0, length: 180 },
    },
  ];
  useApp.getState().loadPlan(parsePlan(serializePlan(plan)));
  render(<App />);
  const { planVersion } = registered.get("get_plan")!.execute({}) as {
    planVersion: string;
  };
  act(() => {
    expect(
      registered.get("move_wall")!.execute({
        wallId: "stem",
        delta: { x: -100, y: 0 },
        planVersion,
      }),
    ).toMatchObject({
      ok: true,
      wallChanges: { openings: { removedIds: ["window"] } },
    });
  });
  expect(useApp.getState().plan.items).toEqual([]);
  expect(loadPersistedHistory()?.past).toHaveLength(1);
});

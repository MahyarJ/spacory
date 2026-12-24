// @vitest-environment jsdom
import { parsePlan, serializePlan } from "@app/io";
import { loadPersistedHistory } from "@app/persistence";
import { MAX_ROOM_NAME_LENGTH } from "@app/roomName";
import {
  createInitialPlan,
  isWallFixture,
  type Plan,
  type Staircase,
  type StairFlight,
  type Wall,
} from "@app/schema";
import type { Tool } from "@app/store";
import { useApp } from "@app/store";
import { DEFAULT_VIEW, MIN_SCALE } from "@app/viewport";
import { MeasurementSystemSwitch } from "@features/toolbar/MeasurementSystemSwitch";
import { PropertiesPanel } from "@features/toolbar/properties/PropertiesPanel";
import { getPlanBounds } from "@geometry/bounds";
import { getCabinetGeometry } from "@geometry/cabinets";
import { buildExportSvg } from "@geometry/exportSvg";
import { getFixtureBounds, getFixtureGeometry } from "@geometry/fixtures";
import { planLabelRect } from "@geometry/planLabels";
import { detectRooms, findRoomAt } from "@geometry/rooms";
import {
  getStairFootprint,
  getStairFootprints,
  getStairRun,
  stairBranch,
  stairTerminal,
  stairTreadDepth,
} from "@geometry/stairs";
import { getPointOnWall } from "@geometry/wall";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../App";
import { mockPopover } from "../../test/mockPopover";
import { CanvasControls } from "./CanvasControls";
import { FloorPlan } from "./FloorPlan";

mockPopover();

const wall = (
  ax: number,
  ay: number,
  bx: number,
  by: number,
  id: string,
): Wall => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 10 });

/** Two walls sharing a corner — real geometry to drag, not a lone wall. */
const cornerPlan = (): Plan => ({
  ...createInitialPlan(),
  walls: [wall(0, 0, 400, 0, "w1"), wall(400, 0, 400, 300, "w2")],
});

const enclosedPlan = (): Plan => {
  const plan = cornerPlan();
  return {
    ...plan,
    walls: [
      ...plan.walls,
      wall(400, 300, 0, 300, "w3"),
      wall(0, 300, 0, 0, "w4"),
    ],
  };
};

function openingConflictPlan(withWindow = false): Plan {
  const plan = createInitialPlan();
  plan.walls = [
    wall(40, 80, 440, 80, "host"),
    wall(240, 80, 240, 280, "partition"),
    wall(40, 380, 440, 380, "other"),
  ];
  plan.items = [
    {
      id: "wide-door",
      type: "door",
      thickness: 18,
      wallAttach: { wallId: "host", offset: 75, length: 250 },
      props: { hingeEdge: "start", swingSide: "outside" },
    },
  ];
  if (withWindow)
    plan.items.push({
      id: "window",
      type: "window",
      thickness: 18,
      wallAttach: { wallId: "other", offset: 40, length: 80 },
      props: {},
    });
  return parsePlan(serializePlan(plan));
}

function openToolMenu(family: string, name: string) {
  fireEvent.click(screen.getByRole("button", { name: family }));
  return screen.getByRole("menuitemradio", { name });
}

function openSinkMenu() {
  return openToolMenu("Fixtures", "Sink");
}

/**
 * jsdom implements neither `PointerEvent` nor pointer capture, so synthesize the
 * parts the canvas actually reads: a bubbling MouseEvent carrying a `pointerId`.
 * React dispatches it to `onPointerDown`/`Move`/`Up`/`Cancel` by type.
 *
 * Note it carries no usable `movementX`/`movementY` — which is exactly the touch
 * situation, since browsers only populate those for mouse pointers.
 */
function pointerEvent(
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  id: number,
  x: number,
  y: number,
  init: {
    altKey?: boolean;
    button?: number;
    buttons?: number;
    ctrlKey?: boolean;
    pointerType?: string;
    shiftKey?: boolean;
  } = {},
): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    altKey: init.altKey,
    button: init.button ?? 0,
    buttons: init.buttons ?? (type === "pointerup" ? 0 : 1),
    ctrlKey: init.ctrlKey,
    shiftKey: init.shiftKey,
  });
  Object.defineProperty(event, "pointerId", { value: id });
  Object.defineProperty(event, "pointerType", {
    value: init.pointerType ?? "touch",
  });
  return event;
}

const view = () => useApp.getState().view;
const walls = () => useApp.getState().plan.walls;
const stairs = () => useApp.getState().plan.stairs;
const stairDepthReadout = () =>
  screen
    .getByText("Tread depth")
    .parentElement?.querySelector("[data-stair-tread-depth]")?.textContent;

const stairHandleCenter = (handle: Element) => {
  const numberAttribute = (name: string) => Number(handle.getAttribute(name));
  return handle.tagName === "rect"
    ? {
        x: numberAttribute("x") + numberAttribute("width") / 2,
        y: numberAttribute("y") + numberAttribute("height") / 2,
      }
    : { x: numberAttribute("cx"), y: numberAttribute("cy") };
};

const straightStair: StairFlight = {
  id: "flight",
  a: { x: 80, y: 120 },
  b: { x: 280, y: 120 },
  width: 80,
  treadCount: 8,
  upTo: "b",
};

const loopingStair: Staircase = {
  ...straightStair,
  a: { x: 400, y: 120 },
  b: { x: 680, y: 120 },
  treadCount: 10,
  after: [
    { treadCount: 5, landing: { turn: 90, side: 1, depth: 80 } },
    { treadCount: 12, landing: { turn: 90, side: 1, depth: 80 } },
    { treadCount: 6, landing: { turn: 90, side: 1, depth: 80 } },
  ],
};

describe("FloorPlan touch gestures", () => {
  let canvas: SVGSVGElement;

  /**
   * Put the store in a known state and render the canvas. The store is set
   * *before* rendering so the component's first render already sees the tool and
   * plan under test (a store write after render would need its own `act`).
   */
  const setup = (
    options: { tool?: Tool; plan?: Plan } = {},
    Canvas = FloorPlan,
  ) => {
    useApp.getState().loadPlan(options.plan ?? createInitialPlan());
    useApp.getState().setTool(options.tool ?? "wall");
    useApp.getState().setView(() => DEFAULT_VIEW);
    const svg = render(<Canvas />).container.querySelector(
      'svg[aria-label="Floor plan canvas"]',
    );
    if (!svg) throw new Error("no canvas rendered");
    canvas = svg as SVGSVGElement;
  };
  const setupEditor = (options?: Parameters<typeof setup>[0]) =>
    setup(options, App);
  const labelDraft = () =>
    canvas.querySelector('[data-layer="label-edit-preview"]');

  /** press / drag / lift / cancel a single contact by id, in client pixels. */
  const down = (
    id: number,
    x: number,
    y: number,
    init?: Parameters<typeof pointerEvent>[4],
  ) => fireEvent(canvas, pointerEvent("pointerdown", id, x, y, init));
  const move = (
    id: number,
    x: number,
    y: number,
    init?: { button?: number; buttons?: number; pointerType?: string },
  ) => fireEvent(canvas, pointerEvent("pointermove", id, x, y, init));
  const up = (id: number, x: number, y: number, pointerType?: string) =>
    fireEvent(canvas, pointerEvent("pointerup", id, x, y, { pointerType }));
  const cancel = (id: number, x: number, y: number) =>
    fireEvent(canvas, pointerEvent("pointercancel", id, x, y));
  it("normalizes imported partition junctions when the user places a door", () => {
    const plan = enclosedPlan();
    plan.walls.push(wall(200, 0, 200, 300, "partition"));
    setup({ tool: "door", plan: parsePlan(serializePlan(plan)) });
    const roomFills = () =>
      canvas.querySelectorAll('[data-layer="rooms"] polygon');
    expect(roomFills()).toHaveLength(1);

    down(1, 200, 80);
    up(1, 200, 80);
    down(1, 200, 180);
    up(1, 200, 180);

    expect(roomFills()).toHaveLength(2);
    expect(walls()).toHaveLength(7);
    expect(useApp.getState().plan.items).toMatchObject([
      {
        type: "door",
        wallAttach: { wallId: "partition", offset: 80, length: 100 },
      },
    ]);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    act(() => useApp.getState().undo());
    expect(roomFills()).toHaveLength(1);
    expect(walls()).toEqual(plan.walls);
    expect(useApp.getState().plan.items).toEqual([]);
  });

  it.each([
    "two clicks",
    "drag",
  ])("explains a blocked opening placement via %s", (gesture) => {
    const plan = openingConflictPlan();
    setupEditor({ tool: "window", plan });

    down(1, 120, 380);
    if (gesture === "drag") {
      move(1, 220, 380);
    } else {
      up(1, 120, 380);
      down(1, 220, 380);
    }
    up(1, 220, 380);

    const notice = screen.getByRole("alert");
    expect(notice.textContent).toContain("remove another door");
    expect(notice.textContent).toContain("Shorten");
    expect(useApp.getState().plan).toBe(plan);
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss opening edit error" }),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the outline closing action while an opening notice is visible", () => {
    const plan = openingConflictPlan();
    setupEditor({ tool: "window", plan });
    const tap = (x: number, y: number) => {
      down(1, x, y);
      up(1, x, y);
    };
    tap(120, 380);
    tap(220, 380);
    expect(screen.getByRole("alert").textContent).toContain(
      "remove another door",
    );

    fireEvent.click(openToolMenu("Structure", "Outline"));
    tap(100, 100);
    tap(300, 100);
    tap(300, 300);
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close outline" }));

    expect(useApp.getState().plan.outdoorOutlines?.[0]).toMatchObject({
      closed: true,
      points: [
        { x: 100, y: 100 },
        { x: 300, y: 100 },
        { x: 300, y: 300 },
      ],
    });
    expect(useApp.getState().plan.items).toEqual(plan.items);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it.each([
    "Enter",
    "blur",
    "click away",
    "select another opening",
  ])("explains a blocked opening width edit on %s and lets the user retry", (gesture) => {
    const plan = openingConflictPlan(true);
    setupEditor({ tool: "select", plan });
    act(() => useApp.getState().selectItem("window"));
    const width = screen.getByRole("spinbutton", {
      name: "Width",
    }) as HTMLInputElement;
    act(() => width.focus());
    fireEvent.change(width, { target: { value: "110" } });
    const propertiesRemainOpen = gesture === "Enter" || gesture === "blur";
    if (propertiesRemainOpen) {
      if (gesture === "Enter") fireEvent.keyDown(width, { key: "Enter" });
      else act(() => width.blur());
      expect(width.value).toBe("80");
    } else if (gesture === "click away") {
      down(1, 500, 300);
      up(1, 500, 300);
      expect(screen.queryByRole("spinbutton", { name: "Width" })).toBeNull();
    } else {
      down(1, 170, 80);
      up(1, 170, 80);
      const doorWidth = screen.getByRole("spinbutton", {
        name: "Width",
      }) as HTMLInputElement;
      expect(doorWidth.value).toBe("250");
      expect(doorWidth.hasAttribute("aria-describedby")).toBe(false);
    }

    const notice = screen.getByRole("alert");
    expect(notice.textContent).toContain("remove another door");
    expect(notice.textContent).toContain("Shorten");
    if (propertiesRemainOpen) {
      expect(
        screen.getByRole("group", { name: "Properties" }).contains(notice),
      ).toBe(true);
      expect(width.getAttribute("aria-describedby")).toBe(notice.id);
      expect(notice.id).not.toBe("");
    } else {
      expect(notice.closest("fieldset")).toBeNull();
    }
    expect(useApp.getState().plan).toBe(plan);
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    const enterWidth = (id: string, value: string) => {
      act(() => useApp.getState().selectItem(id));
      const field = screen.getByRole("spinbutton", { name: "Width" });
      fireEvent.change(field, { target: { value } });
      fireEvent.keyDown(field, { key: "Enter" });
    };
    enterWidth("wide-door", "120");
    expect(screen.queryByRole("alert")).toBeNull();
    enterWidth("window", "110");
    expect(
      useApp.getState().plan.items.map(({ wallAttach }) => wallAttach.length),
    ).toEqual([120, 110]);
    expect(loadPersistedHistory()?.past).toHaveLength(2);
  });

  const fixturePreview = () => canvas.querySelector("[data-fixture-preview]");

  it("keeps a wall and electrical unit at the drag origin while the target remains blocked", () => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [
        wall(100, 100, 100, 300, "moving"),
        wall(320, 100, 320, 300, "stop"),
      ],
      fixtures: [
        {
          id: "unit",
          type: "electrical",
          back: { x: 220, y: 145 },
          width: 60,
          depth: 60,
          angle: 0,
        },
      ],
    };
    setupEditor({ plan, tool: "select" });
    const state = useApp.getState;
    act(() => {
      state().selectWall("moving");
      state().selectFixture("unit", true);
    });
    down(1, 100, 200);
    move(1, 220, 200);
    expect(state().plan).toBe(plan);
    move(1, 200, 200);
    expect(state().plan).toBe(plan);
    up(1, 200, 200);
    expect(state().plan).toBe(plan);
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    down(1, 100, 200);
    move(1, 220, 200);
    move(1, 200, 200);
    move(1, 140, 200);
    expect(state().plan.walls[0].a.x).toBe(140);
    expect(state().plan.fixtures?.[0]).toMatchObject({
      back: { x: 260, y: 145 },
    });
    up(1, 140, 200);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(state().plan.walls).toEqual(plan.walls);
    expect(state().plan.fixtures).toEqual(plan.fixtures);
  });

  it("preserves Redo after a wall and electrical unit drag becomes blocked after a valid preview", () => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [
        wall(100, 100, 100, 300, "moving"),
        wall(320, 100, 320, 300, "stop"),
      ],
      fixtures: [
        {
          id: "unit",
          type: "electrical",
          back: { x: 220, y: 145 },
          width: 60,
          depth: 60,
          angle: 0,
        },
      ],
    };
    setupEditor({ plan, tool: "select" });
    const state = useApp.getState;
    act(() => {
      state().selectWall("moving");
      state().selectFixture("unit", true);
      state().translateSelection(20, 0);
      state().undo();
    });
    const original = state().plan;
    const future = loadPersistedHistory()?.future;
    expect(future).toHaveLength(1);

    down(1, 100, 200);
    move(1, 140, 200);
    expect(state().plan.walls[0].a.x).toBe(140);
    move(1, 220, 200);
    expect(state().plan).toBe(original);
    up(1, 220, 200);
    expect(state().plan).toBe(original);
    expect(loadPersistedHistory()?.past).toHaveLength(0);
    expect(loadPersistedHistory()?.future).toEqual(future);
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(state().plan.walls[0].a.x).toBe(120);
    expect(state().plan.fixtures?.[0]).toMatchObject({
      back: { x: 240, y: 145 },
    });
  });

  it("duplicates a cooktop toward the inside of its cabinet when the forward copy would be outside", () => {
    const plan: Plan = {
      ...createInitialPlan(),
      cabinets: [
        {
          id: "island",
          a: { x: 100, y: 210 },
          b: { x: 300, y: 210 },
          depth: 70,
          side: 1,
          upperCabinets: false,
        },
      ],
    };
    setupEditor({ plan, tool: "hob" });
    down(1, 265, 245);
    up(1, 265, 245);
    const state = useApp.getState;
    const original = state().plan.fixtures?.[0];
    expect(original).toMatchObject({ back: { x: 265, y: 219 } });
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    const [existing, copy] = state().plan.fixtures ?? [];
    expect(existing).toEqual(original);
    expect(copy).toMatchObject({
      type: "hob",
      back: { x: 185, y: 219 },
      width: 60,
      depth: 52,
      angle: 0,
    });
    expect(copy.id).not.toBe(original?.id);
    expect(state().selectedFixtures).toEqual(new Set([copy.id]));
    expect(state().plan.cabinets).toEqual(plan.cabinets);
    expect(loadPersistedHistory()?.past).toHaveLength(2);
  });

  it.each([
    { length: 125, positions: [195, 130] },
    { length: 119, positions: [189] },
  ])("duplicates a cooktop only where another fits in a $length cm run", ({
    length,
    positions,
  }) => {
    setupEditor({
      tool: "hob",
      plan: {
        ...createInitialPlan(),
        cabinets: [
          {
            id: "island",
            a: { x: 100, y: 210 },
            b: { x: 100 + length, y: 210 },
            depth: 60,
            side: 1,
            upperCabinets: false,
          },
        ],
      },
    });
    down(1, 100 + length - 10, 240);
    up(1, 100 + length - 10, 240);
    const duplicate = screen.getByRole("button", { name: "Duplicate" });
    fireEvent.click(duplicate);
    fireEvent.click(duplicate);
    expect(useApp.getState().plan.fixtures).toEqual(
      positions.map((x) =>
        expect.objectContaining({
          type: "hob",
          width: 60,
          depth: 52,
          back: { x, y: 214 },
        }),
      ),
    );
    expect(loadPersistedHistory()?.past).toHaveLength(positions.length);
  });

  it("tries the opposite direction when a preferred cooktop copy partially overlaps another cooktop", () => {
    setupEditor({
      tool: "select",
      plan: {
        ...createInitialPlan(),
        cabinets: [
          {
            id: "run",
            a: { x: 100, y: 210 },
            b: { x: 450, y: 210 },
            depth: 60,
            side: 1,
            upperCabinets: false,
          },
        ],
        fixtures: [
          {
            id: "source",
            type: "hob",
            width: 60,
            depth: 52,
            angle: 0,
            back: { x: 250, y: 214 },
          },
          {
            id: "other",
            type: "hob",
            width: 60,
            depth: 52,
            angle: Math.PI,
            back: { x: 360, y: 266 },
          },
        ],
      },
    });
    down(1, 250, 240);
    up(1, 250, 240);
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    expect(useApp.getState().plan.fixtures?.[2]).toMatchObject({
      type: "hob",
      back: { x: 170, y: 214 },
    });
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("uses the Door icon's stroke width for all Fixtures icons", () => {
    setupEditor();
    const door = openToolMenu("Openings", "Door");
    const stroke = door.querySelector("svg")?.getAttribute("stroke-width");
    expect(stroke).toBeTruthy();
    fireEvent.click(door);
    openToolMenu("Fixtures", "Sink");
    const objects = screen.getAllByRole("menuitemradio");
    expect(objects).toHaveLength(6);
    for (const object of objects) {
      expect(object.querySelector("svg")?.getAttribute("stroke-width")).toBe(
        stroke,
      );
    }
  });

  it.each([
    "mouse",
    "touch",
  ])("confines cooktop drags to fitting cabinet runs with %s", (pointerType) => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [wall(0, 100, 550, 100, "wall")],
      cabinets: [
        {
          id: "counter",
          a: { x: 100, y: 200 },
          b: { x: 300, y: 200 },
          depth: 80,
          side: 1,
          upperCabinets: false,
        },
        {
          id: "angled",
          a: { x: 360, y: 300 },
          b: { x: 520, y: 420 },
          depth: 70,
          side: 1,
          upperCabinets: false,
        },
        {
          id: "shallow",
          a: { x: 350, y: 105 },
          b: { x: 510, y: 105 },
          depth: 40,
          side: 1,
          upperCabinets: false,
        },
      ],
    };
    setupEditor({ plan, tool: "hob" });
    const state = useApp.getState;
    const fixture = () => state().plan.fixtures?.[0];
    const symbol = () => canvas.querySelector('[data-fixture="hob"]');
    const pointer = { pointerType };
    const steps = () => loadPersistedHistory()?.past.length;
    down(1, 190, 240, pointer);
    up(1, 190, 240, pointerType);
    const width = screen.getByRole("spinbutton", { name: "Width" });
    fireEvent.change(width, { target: { value: "76" } });
    fireEvent.keyDown(width, { key: "Enter" });
    const original = fixture();

    down(1, 190, 240, pointer);
    move(1, 110, 240, pointer);
    expect(fixturePreview()?.getAttribute("transform")).toBe(
      "translate(138 214) rotate(0)",
    );
    move(1, 90, 240, pointer);
    expect(fixturePreview()).toBeNull();
    expect(symbol()?.getAttribute("transform")).toBe(
      "translate(190 214) rotate(0)",
    );
    up(1, 90, 240, pointerType);
    expect(fixture()).toBe(original);
    expect(steps()).toBe(2);

    down(1, 190, 240, pointer);
    move(1, 110, 240, pointer);
    up(1, 110, 240, pointerType);
    const slid = fixture();
    expect(slid).toMatchObject({
      id: original?.id,
      back: { x: 138, y: 214 },
      width: 76,
      depth: 52,
    });

    down(1, 138, 240, pointer);
    move(1, 425, 380, pointer);
    const preview = fixturePreview()?.getAttribute("transform");
    expect(Number(preview?.match(/rotate\(([^)]+)/)?.[1])).toBeCloseTo(36.87);
    up(1, 425, 380, pointerType);
    expect(symbol()?.getAttribute("transform")).toBe(preview);
    const angled = fixture();
    if (!angled || !("back" in angled))
      throw new Error("Expected an independently stored cooktop");
    expect(angled).toMatchObject({ id: original?.id, width: 76, depth: 52 });
    expect(state().plan.cabinets).toEqual(plan.cabinets);

    const { center } = getFixtureGeometry(angled);
    for (const [x, y] of [
      [420, 133],
      [245, 128],
    ]) {
      down(1, center.x, center.y, pointer);
      move(1, x, y, pointer);
      expect(fixturePreview()).toBeNull();
      up(1, x, y, pointerType);
      expect(fixture()).toBe(angled);
    }
    expect(steps()).toBe(4);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(fixture()).toEqual(slid);
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(fixture()).toEqual(angled);
  });

  it.each([
    "mouse",
    "touch",
  ])("re-snaps an electrical unit from walls, open space, and cabinets with %s", (pointerType) => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [wall(0, 100, 550, 100, "host")],
      items: [
        {
          id: "door",
          type: "door",
          wallAttach: { wallId: "host", offset: 200, length: 90 },
          thickness: 10,
          props: { hingeEdge: "start", swingSide: "inside" },
        },
      ],
      cabinets: [
        {
          id: "angled",
          a: { x: 350, y: 210 },
          b: { x: 510, y: 330 },
          depth: 80,
          side: 1,
          upperCabinets: false,
        },
      ],
    };
    setupEditor({ plan, tool: "electrical" });
    const state = useApp.getState;
    const fixture = () => state().plan.fixtures?.[0];
    const symbol = () => canvas.querySelector('[data-fixture="electrical"]');
    const pointer = { pointerType };
    const savedSteps = () => loadPersistedHistory()?.past.length;
    const { getByRole } = screen;
    down(1, 120, 132, pointer);
    up(1, 120, 132, pointerType);
    for (const [name, value] of [
      ["Width", "70"],
      ["Depth", "54"],
    ]) {
      const field = getByRole("spinbutton", { name });
      fireEvent.change(field, { target: { value } });
      fireEvent.keyDown(field, { key: "Enter" });
    }
    const mounted = fixture();
    expect(mounted).toMatchObject({
      wallAttach: { wallId: "host", offset: 85, length: 70 },
      depth: 54,
    });

    down(1, 120, 132, pointer);
    move(1, 120, 300, pointer);
    expect(fixturePreview()?.getAttribute("transform")).toBe(
      "translate(120 273) rotate(0)",
    );
    expect(fixture()).toBe(mounted);
    cancel(1, 120, 300);
    expect(fixture()).toBe(mounted);
    expect(fixturePreview()).toBeNull();
    expect(savedSteps()).toBe(3);

    down(1, 120, 132, pointer);
    move(1, 120, 300, pointer);
    up(1, 120, 300, pointerType);
    const detached = fixture();
    expect(detached).toEqual({
      id: mounted?.id,
      type: "electrical",
      back: { x: 120, y: 273 },
      angle: 0,
      width: 70,
      depth: 54,
    });
    expect(savedSteps()).toBe(4);
    fireEvent.click(getByRole("button", { name: "Undo" }));
    expect(fixture()).toEqual(mounted);
    fireEvent.click(getByRole("button", { name: "Redo" }));
    expect(fixture()).toEqual(detached);

    down(1, 120, 300, pointer);
    move(1, 414, 300, pointer);
    const preview = fixturePreview()?.getAttribute("transform");
    expect(Number(preview?.match(/rotate\(([^)]+)/)?.[1])).toBeCloseTo(36.87);
    up(1, 414, 300, pointerType);
    expect(symbol()?.getAttribute("transform")).toBe(preview);
    const snapped = fixture();
    if (!snapped || !("back" in snapped))
      throw new Error("Expected an independent cabinet snap");
    expect(snapped).toMatchObject({ id: mounted?.id, width: 70, depth: 54 });
    expect(state().plan.cabinets).toEqual(plan.cabinets);

    const { center } = getFixtureGeometry(snapped);
    down(1, center.x, center.y, pointer);
    move(1, 245, 132, pointer);
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "blocked",
    );
    up(1, 245, 132, pointerType);
    expect(fixture()).toBe(snapped);
    expect(savedSteps()).toBe(5);

    down(1, center.x, center.y, pointer);
    move(1, 360, 132, pointer);
    expect(fixturePreview()?.getAttribute("transform")).toBe(
      "translate(360 105) rotate(0)",
    );
    up(1, 360, 132, pointerType);
    expect(fixture()).toEqual({
      id: mounted?.id,
      type: "electrical",
      depth: 54,
      side: 1,
      wallAttach: { wallId: "host", offset: 325, length: 70 },
    });
    expect(savedSteps()).toBe(6);
  });

  it("moves, duplicates and removes a toilet with its fixed footprint", () => {
    setupEditor({
      plan: {
        ...createInitialPlan(),
        walls: [wall(40, 100, 550, 100, "host")],
      },
    });
    const fixtures = () => useApp.getState().plan.fixtures;
    fireEvent.click(openToolMenu("Fixtures", "Toilet"));
    down(1, 145, 137);
    up(1, 145, 137);
    expect(fixtures()?.[0]).toMatchObject({
      type: "toilet",
      depth: 70,
      wallAttach: { offset: 85, length: 40 },
    });
    expect(
      screen.queryByRole("spinbutton", { name: /width|depth/i }),
    ).toBeNull();
    down(1, 145, 137);
    move(1, 185, 137);
    up(1, 185, 137);
    expect(fixtures()?.[0]).toMatchObject({
      wallAttach: { offset: 125, length: 40 },
      depth: 70,
    });

    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    expect(fixtures()).toHaveLength(2);
    expect(fixtures()?.[1]).toMatchObject({
      type: "toilet",
      wallAttach: { length: 40 },
      depth: 70,
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(fixtures()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(fixtures()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(fixtures()).toHaveLength(1);
  });

  it("toggles the shower enclosure while retaining its full selectable and editable footprint", () => {
    setupEditor({
      plan: {
        ...createInitialPlan(),
        walls: [wall(40, 100, 550, 100, "host")],
      },
    });
    const showerTool = openToolMenu("Fixtures", "Shower");
    const icon = showerTool.querySelector("svg");
    expect(
      Array.from(icon?.children ?? [], (shape) => shape.localName),
    ).toEqual(["path"]);
    fireEvent.click(showerTool);
    down(1, 185, 135);
    up(1, 185, 135);
    const state = useApp.getState;
    const button = (name: string) => screen.getByRole("button", { name });
    const enclosureSwitch = () =>
      screen.getByRole("switch", { name: "Enclosure" });
    const footprint = () =>
      canvas.querySelector('[data-fixture="shower"] [data-fixture-selection]');
    const slab = () =>
      canvas.querySelector(
        '[data-fixture="shower"] rect:not([data-fixture-selection])',
      );
    expect(enclosureSwitch()).toHaveProperty("checked", false);
    expect(slab()).toBeNull();
    expect(canvas.querySelector('[data-fixture="shower"] circle')).toBeNull();
    expect(footprint()?.getAttribute("height")).toBe("90");
    const open = state().plan.fixtures?.[0];

    down(1, 460, 255);
    up(1, 460, 255);
    expect(footprint()).toBeNull();
    down(1, 222, 186);
    up(1, 222, 186);
    expect(state().selectedFixtures).toEqual(new Set([open?.id]));

    fireEvent.click(enclosureSwitch());
    expect(enclosureSwitch()).toHaveProperty("checked", true);
    expect(slab()?.getAttribute("height")).toBe("90");
    expect(canvas.querySelector('[data-fixture="shower"] circle')).toBeNull();
    const enclosed = { ...open, enclosure: true };
    expect(state().plan.fixtures).toEqual([enclosed]);
    expect(loadPersistedHistory()?.past).toHaveLength(2);
    expect(loadPersistedHistory()?.present.fixtures).toEqual([enclosed]);
    fireEvent.click(button("Undo"));
    expect(slab()).toBeNull();
    fireEvent.click(button("Redo"));
    expect(slab()?.getAttribute("width")).toBe("90");
    const width = screen.getByRole("spinbutton", { name: "Width" });
    fireEvent.change(width, { target: { value: "105" } });
    fireEvent.keyDown(width, { key: "Enter" });
    expect(slab()?.getAttribute("width")).toBe("105");
    expect(footprint()?.getAttribute("width")).toBe("105");
    fireEvent.click(enclosureSwitch());
    expect(slab()).toBeNull();
    expect(footprint()?.getAttribute("width")).toBe("105");
  });

  it("snaps a transparent sink over upper cabinets, keeping both objects independently editable", () => {
    const plan = enclosedPlan();
    plan.cabinets = [
      {
        id: "counter",
        a: { x: 70, y: 5 },
        b: { x: 360, y: 5 },
        depth: 80,
        side: 1,
        upperCabinets: true,
      },
    ];
    setupEditor({ plan, tool: "sink" });
    const state = useApp.getState;
    const mouse = { pointerType: "mouse" };
    const hover = (x: number, y: number) =>
      move(1, x, y, { ...mouse, buttons: 0 });
    const fixture = () => state().plan.fixtures?.[0];
    hover(190, 43);
    expect(fixturePreview()?.getAttribute("transform")).toBe(
      "translate(190 15) rotate(0)",
    );
    expect(fixturePreview()?.getAttribute("fill")).toBe("none");
    hover(55, 30);
    expect(fixturePreview()?.getAttribute("transform")).toBe(
      "translate(55 5) rotate(0)",
    );
    hover(190, 43);
    down(1, 190, 43, mouse);
    move(1, 230, 43, mouse);
    const preview = fixturePreview()?.getAttribute("transform");
    up(1, 230, 43, "mouse");
    expect(fixture()).toMatchObject({
      type: "sink",
      width: 60,
      depth: 60,
      back: { x: 230, y: 15 },
    });
    const saved = fixture();
    const symbol = canvas.querySelector('[data-fixture="sink"]');
    expect(symbol?.getAttribute("transform")).toBe(preview);
    expect(symbol?.getAttribute("fill")).toBe("none");
    expect(
      canvas
        .querySelector("[data-cabinet-upper]")
        ?.getAttribute("stroke-dasharray"),
    ).toBe("6 4");
    expect(detectRooms(state().plan.walls)).toEqual(detectRooms(plan.walls));
    const history = loadPersistedHistory();
    expect(history?.past).toHaveLength(1);
    expect(history?.present.fixtures).toEqual([saved]);
    expect(parsePlan(serializePlan(history!.present)).fixtures).toEqual([
      saved,
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(fixture()).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(fixture()).toEqual(saved);

    down(1, 230, 45, mouse);
    up(1, 230, 45, "mouse");
    expect(state().selectedFixtures).toEqual(new Set([saved!.id]));
    down(1, 230, 74, mouse);
    move(1, 260, 74, mouse);
    up(1, 260, 74, "mouse");
    expect(state().selectedCabinets).toEqual(new Set(["counter"]));
    expect(state().plan.cabinets?.[0].a.x).toBe(100);
    const depth = screen.getByRole("spinbutton", { name: "Depth" });
    fireEvent.change(depth, { target: { value: "65" } });
    fireEvent.keyDown(depth, { key: "Enter" });
    expect(state().plan.cabinets?.[0].depth).toBe(65);
    fireEvent.keyDown(window, { key: "Delete" });
    expect(state().plan.cabinets).toEqual([]);
    expect(fixture()).toEqual(saved);
  });

  it("lets a touch user slide a cooktop across an island and cancel or commit the same preview", () => {
    setupEditor({
      plan: {
        ...createInitialPlan(),
        cabinets: [
          {
            id: "island",
            a: { x: 185, y: 220 },
            b: { x: 415, y: 220 },
            depth: 90,
            side: 1,
            upperCabinets: false,
          },
        ],
      },
    });
    fireEvent.click(openToolMenu("Fixtures", "Cooktop"));
    down(1, 100, 250);
    expect(fixturePreview()).toBeNull();
    move(1, 250, 245);
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "valid",
    );
    cancel(1, 250, 245);
    expect(fixturePreview()).toBeNull();
    expect(useApp.getState().plan.fixtures).toBeUndefined();
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    down(2, 250, 245);
    move(2, 407, 245);
    const preview = fixturePreview()?.getAttribute("transform");
    expect(preview).toBe("translate(385 239) rotate(0)");
    up(2, 407, 245);
    const hob = canvas.querySelector('[data-fixture="hob"]');
    expect(hob?.getAttribute("transform")).toBe(preview);
    expect(hob?.querySelectorAll("circle")).toHaveLength(4);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("snaps an electrical unit on an angled run and blocks enlargement into a painted junction", () => {
    const right = wall(300, 225, 300, 400, "return");
    setupEditor({
      tool: "electrical",
      plan: {
        ...createInitialPlan(),
        walls: [wall(300, 225, 530, 225, "cross"), right],
        cabinets: [
          {
            id: "angled",
            a: { x: 100, y: 120 },
            b: { x: 260, y: 240 },
            depth: 70,
            side: 1,
            upperCabinets: false,
          },
        ],
      },
    });
    const fixtures = () => useApp.getState().plan.fixtures;
    down(1, 210, 230);
    const transform = fixturePreview()?.getAttribute("transform");
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "valid",
    );
    expect(Number(transform?.match(/rotate\(([^)]+)/)?.[1])).toBeCloseTo(36.87);
    up(1, 210, 230);
    expect(
      canvas
        .querySelector('[data-fixture="electrical"]')
        ?.getAttribute("transform"),
    ).toBe(transform);
    const first = fixtures()?.[0];
    const width = screen.getByRole("spinbutton", { name: "Width" });
    fireEvent.change(width, { target: { value: "320" } });
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "blocked",
    );
    fireEvent.keyDown(width, { key: "Enter" });
    expect(fixtures()).toEqual([first]);
    expect(loadPersistedHistory()?.past).toHaveLength(1);

    down(1, 210, 230);
    move(1, 185, 265);
    up(1, 185, 265);
    expect(fixtures()?.[0]).toMatchObject({
      type: "electrical",
      width: 60,
      angle: expect.any(Number),
    });
    expect(fixtures()?.[0]).not.toEqual(first);
    expect(loadPersistedHistory()?.past).toHaveLength(2);
  });

  beforeEach(() => {
    // jsdom has no pointer capture; the canvas takes it on every pointerdown.
    for (const name of [
      "setPointerCapture",
      "releasePointerCapture",
    ] as const) {
      Object.defineProperty(Element.prototype, name, {
        value: () => {},
        configurable: true,
        writable: true,
      });
    }
    Object.defineProperty(Element.prototype, "hasPointerCapture", {
      value: () => true,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    cleanup();
    for (const name of [
      "setPointerCapture",
      "releasePointerCapture",
      "hasPointerCapture",
    ]) {
      Reflect.deleteProperty(Element.prototype, name);
    }
    localStorage.clear();
  });

  it.each([
    "drag",
    "click-click",
  ])("discards a door's stale offsets when its host splits during %s placement", (gesture) => {
    setup({
      tool: "door",
      plan: {
        ...createInitialPlan(),
        walls: [wall(40, 100, 440, 100, "host")],
      },
    });
    down(1, 280, 100);
    if (gesture === "drag") move(1, 380, 100, { buttons: 1 });
    else up(1, 280, 100);

    act(() => useApp.getState().addWall(wall(200, 100, 200, 200, "stem")));
    expect(walls()[0]).toMatchObject({ id: "host", b: { x: 200, y: 100 } });
    if (gesture === "drag") up(1, 380, 100);
    else {
      down(2, 380, 100);
      up(2, 380, 100);
    }
    expect(useApp.getState().plan.items).toEqual([]);

    // The next placement uses the new segment and the requested world span.
    down(3, 280, 100);
    if (gesture === "drag") {
      move(3, 380, 100, { buttons: 1 });
      up(3, 380, 100);
    } else up(3, 280, 100);
    expect(useApp.getState().plan.items).toMatchObject([
      {
        type: "door",
        wallAttach: { wallId: walls()[1].id, offset: 80, length: 100 },
      },
    ]);
  });

  it.each([
    "mouse",
    "touch",
  ])("places a snapped kitchen, free island, and angled wardrobe with %s", (pointerType) => {
    const plan = enclosedPlan();
    plan.walls.push(wall(80, 320, 280, 470, "wardrobe-wall"));
    plan.fixtures = [
      {
        id: "basin",
        type: "sink",
        wallAttach: { wallId: "w1", offset: 140, length: 60 },
        depth: 60,
        side: 1,
      },
    ];
    setupEditor({ plan });
    const tap = (x: number, y: number) => {
      down(1, x, y, { pointerType });
      up(1, x, y, pointerType);
    };
    const runs = () => useApp.getState().plan.cabinets;
    const history = () => loadPersistedHistory()?.past.length;
    const preview = () =>
      canvas.querySelector('[data-cabinet="preview"] polygon');
    const proposedFace = () => canvas.querySelector("[data-cabinet-face]");
    const options = { pointerType };

    fireEvent.click(openToolMenu("Fixtures", "Cabinets"));
    tap(100, 7);
    down(1, 299, 7, options);
    move(1, 403, 7, options);
    expect(proposedFace()?.getAttribute("points")).toBe("5,5 395,5");
    expect(preview()?.getAttribute("points")).toBe("100,5 395,5 395,65 100,65");
    expect(history()).toBe(0);
    up(1, 403, 7, pointerType);
    expect(runs()?.[0]).toMatchObject({
      a: { x: 100, y: 5 },
      b: { x: 395, y: 5 },
      depth: 60,
      upperCabinets: false,
    });
    expect(history()).toBe(1);

    down(1, 440, 100, options);
    move(1, 620, 100, options);
    expect(preview()?.getAttribute("points")).toBe(
      "440,100 620,100 620,160 440,160",
    );
    up(1, 620, 100, pointerType);
    expect(runs()).toHaveLength(2);

    down(1, 116, 355, options);
    move(1, 236, 445, options);
    expect(proposedFace()).toBeTruthy();
    up(1, 236, 445, pointerType);
    expect(runs()).toHaveLength(3);
    const wardrobe = runs()?.[2];
    expect(wardrobe?.a.x).toBeCloseTo(116.84);
    expect(wardrobe?.b.y).toBeCloseTo(443.88);

    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    tap(145, 400);
    const depth = screen.getByRole("spinbutton", { name: "Depth" });
    fireEvent.change(depth, { target: { value: "82.5" } });
    fireEvent.keyDown(depth, { key: "Enter" });
    expect(runs()?.[2]).toEqual({ ...wardrobe, depth: 82.5 });
    fireEvent.change(depth, { target: { value: "0" } });
    fireEvent.blur(depth);
    expect(runs()?.[2]?.depth).toBe(82.5);

    tap(260, 25);
    fireEvent.click(screen.getByRole("switch", { name: "Upper cabinets" }));
    expect(
      canvas.querySelector("[data-cabinet-upper]")?.getAttribute("points"),
    ).toBe("100,35 395,35");
    expect(canvas.querySelector('[data-layer="fixtures"]')).toBe(
      canvas.querySelector('[data-layer="cabinets"]')?.nextElementSibling,
    );

    const cabin = runs()?.[0];
    const currentCount = history();
    down(1, 265, 33, options);
    move(1, 262, 38, options);
    expect(proposedFace()).toBeTruthy();
    move(1, 315, 103, options);
    expect(proposedFace()).toBeNull();
    expect(preview()).toBeTruthy();
    expect(runs()?.[0]).toBe(cabin);
    expect(history()).toBe(currentCount);
    up(1, 315, 103, pointerType);
    expect(runs()?.[0]).toMatchObject({
      a: { x: 150, y: 75 },
      depth: 60,
      upperCabinets: true,
    });
    expect(history()).toBe((currentCount ?? 0) + 1);
    act(() => useApp.getState().undo());
    expect(runs()?.[0]).toEqual(cabin);
    act(() => useApp.getState().redo());
    expect(runs()?.[0]?.a).toEqual({ x: 150, y: 75 });

    expect(parsePlan(serializePlan(useApp.getState().plan)).cabinets).toEqual(
      runs(),
    );
    expect(loadPersistedHistory()?.present.cabinets).toEqual(runs());
    expect(buildExportSvg(useApp.getState().plan).markup).toContain(
      'points="150,105 445,105" stroke-dasharray="6 4"',
    );
    act(() => useApp.getState().setCanvasSize({ width: 800, height: 600 }));
    fireEvent.click(screen.getByRole("button", { name: "Fit plan in view" }));
    const { scale, panX, panY } = view();
    for (const run of runs() ?? []) {
      for (const { x, y } of getCabinetGeometry(run).corners) {
        expect(x * scale + panX).toBeGreaterThan(0);
        expect(x * scale + panX).toBeLessThan(800);
        expect(y * scale + panY).toBeGreaterThan(0);
        expect(y * scale + panY).toBeLessThan(600);
      }
    }
  });

  it("keeps a snapped cabinet in place when its neighboring wall moves or is removed", () => {
    setup({
      tool: "cabinets",
      plan: { ...createInitialPlan(), walls: [wall(0, 100, 400, 100, "wall")] },
    });
    down(1, 120, 106);
    move(1, 290, 106);
    up(1, 290, 106);
    const saved = useApp.getState().plan.cabinets;
    expect(saved?.[0].a.y).toBe(105);
    act(() => {
      const state = useApp.getState();
      state.setTool("select");
      state.selectWall("wall");
      state.translateSelection(0, -40);
    });
    expect(walls()[0].a.y).toBe(60);
    expect(useApp.getState().plan.cabinets).toBe(saved);
    act(() => useApp.getState().deleteSelected());
    expect(walls()).toEqual([]);
    expect(useApp.getState().plan.cabinets).toBe(saved);
  });

  it("places a short perpendicular cabinet freely when both clicks are near a wall face", () => {
    setup({
      tool: "cabinets",
      plan: { ...createInitialPlan(), walls: [wall(0, 100, 400, 100, "wall")] },
    });
    down(1, 200, 107, { pointerType: "mouse" });
    up(1, 200, 107, "mouse");
    move(1, 200, 115, { pointerType: "mouse", buttons: 0 });
    expect(
      canvas
        .querySelector('[data-cabinet="preview"] polygon')
        ?.getAttribute("points"),
    ).toBe("200,107 200,115 140,115 140,107");
    down(1, 200, 115, { pointerType: "mouse" });
    up(1, 200, 115, "mouse");

    expect(useApp.getState().plan.cabinets).toEqual([
      expect.objectContaining({ a: { x: 200, y: 107 }, b: { x: 200, y: 115 } }),
    ]);
  });

  it.each([
    "mouse",
    "touch",
  ])("starts a fresh cabinet after each two-point placement with %s", (pointerType) => {
    setup({ tool: "cabinets" });
    const tap = (x: number, y: number) => {
      down(1, x, y, { pointerType });
      up(1, x, y, pointerType);
    };
    const runs = () => useApp.getState().plan.cabinets;

    tap(100, 150);
    expect(
      canvas.querySelector("[data-cabinet-anchor]")?.getAttribute("cx"),
    ).toBe("100");
    tap(250, 150);
    expect(runs()).toHaveLength(1);
    expect(canvas.querySelector("[data-cabinet-anchor]")).toBeNull();

    tap(300, 240);
    expect(runs()).toHaveLength(1);
    expect(
      canvas.querySelector("[data-cabinet-anchor]")?.getAttribute("cx"),
    ).toBe("300");
    tap(460, 240);
    expect(runs()).toMatchObject([
      { a: { x: 100, y: 150 }, b: { x: 250, y: 150 } },
      { a: { x: 300, y: 240 }, b: { x: 460, y: 240 } },
    ]);
    expect(loadPersistedHistory()?.past).toHaveLength(2);
  });

  it("keeps the first cabinet point through a zoom between clicks", () => {
    setup({ tool: "cabinets" });
    render(<CanvasControls />);
    act(() => useApp.getState().setCanvasSize({ width: 800, height: 600 }));
    const pointer = { pointerType: "mouse" };
    down(1, 200, 200, pointer);
    up(1, 200, 200, "mouse");
    move(1, 350, 200, { ...pointer, buttons: 0 });
    expect(canvas.querySelector('[data-cabinet="preview"]')).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(canvas.querySelector('[data-cabinet="preview"]')).toBeNull();
    expect(
      canvas.querySelector("[data-cabinet-anchor]")?.getAttribute("cx"),
    ).toBe("200");
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    const { panX, panY, scale } = view();
    const x = 400 * scale + panX;
    const y = 200 * scale + panY;
    down(1, x, y, pointer);
    up(1, x, y, "mouse");
    expect(useApp.getState().plan.cabinets).toHaveLength(1);
    expect(useApp.getState().plan.cabinets?.[0].a).toEqual({ x: 200, y: 200 });
    expect(useApp.getState().plan.cabinets?.[0].b.x).toBeCloseTo(400);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it.each([
    true,
    false,
  ])("keeps only a completed cabinet point through a pinch (first tap complete: %s)", (firstTapComplete) => {
    setup({ tool: "cabinets" });
    if (firstTapComplete) {
      down(1, 200, 200);
      up(1, 200, 200);
    }

    down(1, 250, 300);
    down(2, 450, 300);
    move(1, 190, 300);
    up(2, 450, 300);
    up(1, 190, 300);
    const { panX, panY, scale } = view();
    expect(scale).toBeGreaterThan(1);
    const anchor = () => canvas.querySelector("[data-cabinet-anchor]");
    expect(anchor()?.getAttribute("cx")).toBe(
      firstTapComplete ? "200" : undefined,
    );
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    const x = 400 * scale + panX;
    const y = 200 * scale + panY;
    down(1, x, y);
    up(1, x, y);
    if (firstTapComplete) {
      expect(useApp.getState().plan.cabinets).toHaveLength(1);
      expect(useApp.getState().plan.cabinets?.[0].a).toEqual({
        x: 200,
        y: 200,
      });
      expect(useApp.getState().plan.cabinets?.[0].b.x).toBeCloseTo(400);
      expect(anchor()).toBeNull();
    } else {
      expect(useApp.getState().plan.cabinets).toBeUndefined();
      expect(Number(anchor()?.getAttribute("cx"))).toBeCloseTo(400);
    }
  });

  it("opens editable Properties for each placed cabinet while Cabinets stays active", () => {
    setupEditor({ tool: "cabinets" });
    const properties = () =>
      screen.queryByRole("region", { name: "Properties" });
    const length = () => screen.getByRole("spinbutton", { name: "Length" });
    const depth = () => screen.getByRole("spinbutton", { name: "Depth" });
    const upperCabinets = () =>
      screen.getByRole("switch", { name: "Upper cabinets" });
    const runs = () => useApp.getState().plan.cabinets;

    expect(properties()).toBeNull();
    down(1, 100, 150);
    up(1, 100, 150);
    expect(properties()).toBeNull();
    down(1, 250, 150);
    up(1, 250, 150);
    expect(properties()).toBeTruthy();
    expect(length()).toHaveProperty("value", "150");
    expect(depth()).toHaveProperty("value", "60");

    fireEvent.change(length(), { target: { value: "175.5" } });
    fireEvent.keyDown(length(), { key: "Enter" });
    fireEvent.change(depth(), { target: { value: "80" } });
    fireEvent.blur(depth());
    fireEvent.click(upperCabinets());
    const first = runs()?.[0];
    expect(first).toMatchObject({
      a: { x: 100, y: 150 },
      b: { x: 275.5, y: 150 },
      depth: 80,
      upperCabinets: true,
    });

    down(1, 350, 280);
    move(1, 470, 280);
    up(1, 470, 280);
    expect(runs()).toHaveLength(2);
    expect(runs()?.[0]).toBe(first);
    expect(length()).toHaveProperty("value", "120");
    expect(depth()).toHaveProperty("value", "60");
    expect(upperCabinets().getAttribute("aria-checked")).toBe("false");
    expect(
      screen
        .getByRole("button", { name: "Cabinets" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(loadPersistedHistory()?.past).toHaveLength(5);
  });

  it("keeps a handle resize flush to the wall until the end is pulled clear", () => {
    setup({
      tool: "cabinets",
      plan: { ...createInitialPlan(), walls: [wall(0, 100, 400, 100, "wall")] },
    });
    down(1, 100, 106);
    up(1, 100, 106);
    down(1, 260, 106);
    up(1, 260, 106);
    down(1, 260, 135);
    move(1, 470, 146);
    const preview = () =>
      canvas
        .querySelector('[data-cabinet="preview"] polygon')
        ?.getAttribute("points");
    expect(preview()).toBe("100,105 400,105 400,165 100,165");
    expect(canvas.querySelector("[data-cabinet-face]")).toBeTruthy();
    up(1, 470, 146);
    expect(useApp.getState().plan.cabinets?.[0]).toMatchObject({
      a: { x: 100, y: 105 },
      b: { x: 400, y: 105 },
      depth: 60,
    });

    down(1, 400, 135);
    move(1, 375, 175);
    expect(canvas.querySelector("[data-cabinet-face]")).toBeNull();
    expect(
      canvas.querySelector('[data-cabinet-handle="end"]')?.getAttribute("cy"),
    ).toBe("175");
    up(1, 375, 175);
    expect(useApp.getState().plan.cabinets?.[0].b.y).toBeGreaterThan(140);
    expect(loadPersistedHistory()?.past).toHaveLength(3);
  });

  it("enlarges and rotates a cabinet with its edge handles, then keeps the selection in Select", () => {
    setupEditor({ tool: "cabinets" });
    const runs = () => useApp.getState().plan.cabinets;

    down(1, 100, 150);
    up(1, 100, 150);
    down(1, 250, 150);
    up(1, 250, 150);
    expect(runs()).toHaveLength(1);
    const original = runs()?.[0];
    down(1, 250, 180);
    move(1, 330, 180);
    expect(runs()?.[0]).toBe(original);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    up(1, 330, 180);
    expect(runs()?.[0]).toMatchObject({
      a: { x: 100, y: 150 },
      b: { x: 330, y: 150 },
      depth: 60,
    });

    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    expect(screen.getByRole("spinbutton", { name: "Length" })).toHaveProperty(
      "value",
      "230",
    );
    down(1, 100, 180);
    move(1, 330, 90);
    cancel(1, 330, 90);
    expect(runs()?.[0].a).toEqual({ x: 100, y: 150 });
    expect(loadPersistedHistory()?.past).toHaveLength(2);

    down(1, 100, 180);
    move(1, 330, 90);
    up(1, 330, 90);
    expect(runs()?.[0]).toMatchObject({
      a: { x: 360, y: 90 },
      b: { x: 360, y: 180 },
      depth: 60,
      side: 1,
    });
    expect(loadPersistedHistory()?.past).toHaveLength(3);
    act(() => useApp.getState().undo());
    expect(runs()?.[0].a).toEqual({ x: 100, y: 150 });
  });

  it("discards cabinet drafts and moves on cancellation and keeps cabinet history atomic", () => {
    setupEditor({ tool: "cabinets" });
    const runs = () => useApp.getState().plan.cabinets;
    const history = () => loadPersistedHistory()?.past.length;

    down(1, 100, 100);
    move(1, 200, 100);
    cancel(1, 200, 100);
    expect(canvas.querySelector('[data-cabinet="preview"]')).toBeNull();
    expect(history()).toBe(0);
    down(1, 100, 100);
    up(1, 100, 100);
    fireEvent.keyDown(window, { key: "Escape" });
    down(1, 300, 140);
    move(1, 500, 140);
    up(1, 500, 140);
    expect(history()).toBe(1);
    expect(runs()?.[0]?.a).toEqual({ x: 300, y: 140 });

    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    down(1, 450, 160);
    move(1, 550, 170);
    cancel(1, 550, 170);
    expect(runs()?.[0]?.a).toEqual({ x: 300, y: 140 });
    expect(history()).toBe(1);
    const length = screen.getByRole("spinbutton", { name: "Length" });
    fireEvent.change(length, { target: { value: "175.25" } });
    fireEvent.blur(length);
    expect(runs()?.[0]?.b).toEqual({ x: 475.25, y: 140 });
    fireEvent.change(length, { target: { value: "190" } });
    fireEvent.keyDown(length, { key: "Escape" });
    fireEvent.blur(length);
    expect(history()).toBe(2);

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(runs()?.[0]?.a).toEqual({ x: 320, y: 140 });
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(runs()).toEqual([]);
    expect(history()).toBe(4);
    act(() => useApp.getState().undo());
    expect(runs()).toHaveLength(1);
  });

  it.each([
    "mouse",
    "touch",
  ])("moves a small zoomed-out cabinet from its body with %s", (pointerType) => {
    setup({
      tool: "select",
      plan: {
        ...createInitialPlan(),
        cabinets: [
          {
            id: "run",
            a: { x: 100, y: 100 },
            b: { x: 160, y: 100 },
            depth: 60,
            side: 1,
            upperCabinets: false,
          },
        ],
      },
    });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.2 })),
    );
    const pointer = { pointerType };
    down(1, 26, 26, pointer);
    up(1, 26, 26, pointerType);
    expect(canvas.querySelector('[data-cabinet-handle="end"]')).toBeTruthy();
    down(1, 26, 26, pointer);
    move(1, 42, 26, pointer);
    up(1, 42, 26, pointerType);
    expect(useApp.getState().plan.cabinets?.[0]).toMatchObject({
      a: { x: 180, y: 100 },
      b: { x: 240, y: 100 },
      depth: 60,
    });

    down(1, 48, 26, pointer);
    move(1, 56, 26, pointer);
    up(1, 56, 26, pointerType);
    expect(useApp.getState().plan.cabinets?.[0]).toMatchObject({
      a: { x: 180, y: 100 },
      b: { x: 280, y: 100 },
    });
  });

  it.each([
    "mouse",
    "touch",
  ])("moves a cabinet from its front and selects the overlapping sink from its center with %s", (pointerType) => {
    const sink = {
      id: "sink",
      type: "sink",
      side: 1,
      depth: 60,
      wallAttach: { wallId: "wall", offset: 140, length: 60 },
    } as const;
    setupEditor({
      tool: "cabinets",
      plan: {
        ...createInitialPlan(),
        walls: [wall(0, 100, 400, 100, "wall")],
        fixtures: [sink],
      },
    });
    const state = useApp.getState;
    const pointer = { pointerType };
    const tap = (x: number, y: number) => {
      down(1, x, y, pointer);
      up(1, x, y, pointerType);
    };

    tap(140, 105);
    tap(200, 105);
    const cabinet = state().plan.cabinets?.[0];
    expect(cabinet).toMatchObject({
      a: { x: 140, y: 105 },
      b: { x: 200, y: 105 },
      depth: 60,
    });
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    expect(state().selectedCabinets).toEqual(new Set([cabinet?.id]));

    down(1, 170, 158, pointer);
    move(1, 190, 158, pointer);
    up(1, 190, 158, pointerType);
    expect(state().plan.cabinets?.[0]).toEqual({
      ...cabinet,
      a: { x: 160, y: 105 },
      b: { x: 220, y: 105 },
    });
    expect(state().plan.fixtures).toEqual([sink]);
    expect(loadPersistedHistory()?.past).toHaveLength(2);

    tap(190, 135);
    expect(state().selectedFixtures).toEqual(new Set([sink.id]));
    expect(state().selectedCabinets.size).toBe(0);
    tap(190, 158);
    expect(state().selectedCabinets).toEqual(new Set([cabinet?.id]));
    expect(state().selectedFixtures.size).toBe(0);
    expect(loadPersistedHistory()?.past).toHaveLength(2);
  });

  it("moves a cabinet and a selected opening by the same constrained translation", () => {
    setup({
      tool: "select",
      plan: {
        ...createInitialPlan(),
        walls: [wall(0, 100, 300, 100, "wall")],
        items: [
          {
            id: "window",
            type: "window",
            thickness: 12,
            props: {},
            wallAttach: { wallId: "wall", offset: 200, length: 60 },
          },
        ],
        cabinets: [
          {
            id: "run",
            a: { x: 110, y: 160 },
            b: { x: 230, y: 160 },
            depth: 60,
            side: 1,
            upperCabinets: false,
          },
        ],
      },
    });
    down(1, 230, 100);
    up(1, 230, 100);
    down(1, 160, 190, { shiftKey: true });
    move(1, 240, 260);
    expect(useApp.getState().plan.cabinets?.[0].a).toEqual({ x: 150, y: 160 });
    expect(useApp.getState().plan.items[0].wallAttach.offset).toBe(240);
    up(1, 240, 260);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    act(() => useApp.getState().undo());
    expect(useApp.getState().plan.cabinets?.[0].a).toEqual({ x: 110, y: 160 });
    expect(useApp.getState().plan.items[0].wallAttach.offset).toBe(200);
  });

  it.each([
    "a",
    "b",
  ] as const)("moves a selected window with a cabinet and a wall joined to host endpoint %s", (junction) => {
    const host =
      junction === "a"
        ? wall(100, 200, 500, 200, "host")
        : wall(500, 200, 100, 200, "host");
    const offset = junction === "a" ? 20 : 320;
    const nextOffset = junction === "a" ? offset : offset - 40;
    setup({
      tool: "select",
      plan: {
        ...createInitialPlan(),
        walls: [host, wall(100, 200, 100, 420, "branch")],
        items: [
          {
            id: "window",
            type: "window",
            thickness: 12,
            props: {},
            wallAttach: { wallId: "host", offset, length: 60 },
          },
        ],
        cabinets: [
          {
            id: "run",
            a: { x: 150, y: 475 },
            b: { x: 310, y: 475 },
            depth: 60,
            side: 1,
            upperCabinets: false,
          },
        ],
      },
    });
    down(1, 150, 200);
    up(1, 150, 200);
    down(1, 100, 300, { shiftKey: true });
    up(1, 100, 300);
    down(1, 230, 500, { shiftKey: true });
    move(1, 270, 540);
    expect(useApp.getState().plan.walls[0]).toEqual(host);
    expect(useApp.getState().plan.cabinets?.[0].a.x).toBe(150);

    const expectMoved = () => {
      const { cabinets, items, walls } = useApp.getState().plan;
      expect(walls[0][junction]).toEqual({ x: 140, y: 200 });
      expect(walls[1].b).toEqual({ x: 140, y: 420 });
      expect(items[0].wallAttach.offset).toBe(nextOffset);
      expect(getPointOnWall(walls[0], items[0].wallAttach.offset + 30)).toEqual(
        { x: 190, y: 200 },
      );
      expect(cabinets?.[0].a).toEqual({ x: 190, y: 475 });
    };
    move(1, 270, 500);
    expectMoved();
    expect(loadPersistedHistory()?.past).toHaveLength(0);
    up(1, 270, 500);
    expectMoved();
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    act(() => useApp.getState().undo());
    expect(useApp.getState().plan.items[0].wallAttach.offset).toBe(offset);
  });

  it.each([
    { junctionX: 240, accepted: false }, // The split would delete the window.
    { junctionX: 215, accepted: false }, // The split would shift the window.
    { junctionX: 185, accepted: true }, // Only the window's host ID changes.
  ])("moves a cabinet and window only if a split at x=$junctionX preserves the window span", ({
    junctionX,
    accepted,
  }) => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [
        wall(100, 200, 500, 200, "host"),
        wall(100, 200, 100, 420, "branch"),
        wall(junctionX, 20, junctionX, 200, "touching"),
      ],
      items: [
        {
          id: "window",
          type: "window",
          thickness: 12,
          props: {},
          wallAttach: { wallId: "host", offset: 10, length: 80 },
        },
      ],
      cabinets: [
        {
          id: "run",
          a: { x: 150, y: 475 },
          b: { x: 310, y: 475 },
          depth: 60,
          side: 1,
          upperCabinets: false,
        },
      ],
    };
    setup({ tool: "select", plan });
    down(1, 150, 200);
    up(1, 150, 200);
    down(1, 100, 300, { shiftKey: true });
    up(1, 100, 300);
    down(1, 230, 500, { shiftKey: true });

    const expectPlacement = () => {
      const { plan: current, selectedItems } = useApp.getState();
      expect(selectedItems).toEqual(new Set(["window"]));
      expect(current.items).toHaveLength(1);
      expect(current.cabinets?.[0].a.x).toBe(accepted ? 230 : 150);
      if (!accepted) {
        expect(current).toEqual(plan);
        return;
      }
      const { wallId, offset, length } = current.items[0].wallAttach;
      const host = current.walls.find(({ id }) => id === wallId)!;
      expect(getPointOnWall(host, offset)).toEqual({ x: 190, y: 200 });
      expect(length).toBe(80);
    };
    move(1, 310, 500);
    expectPlacement();
    expect(loadPersistedHistory()?.past).toHaveLength(0);
    up(1, 310, 500);
    expectPlacement();
    expect(loadPersistedHistory()?.past).toHaveLength(accepted ? 1 : 0);
    if (accepted)
      expect(useApp.getState().plan.items[0].wallAttach.wallId).not.toBe(
        "host",
      );
  });

  it.each([
    "mouse",
    "touch",
  ])("chains stair placements and finishes a drag with %s", (pointerType) => {
    const plan = enclosedPlan();
    setupEditor({ plan });
    const properties = () =>
      screen.queryByRole("region", { name: "Properties" });
    const tap = (x: number, y: number) => {
      down(1, x, y, { pointerType });
      up(1, x, y, pointerType);
    };
    const roomText = canvas.querySelector('[data-layer="rooms"]')?.textContent;
    expect(roomText).toBeTruthy();

    fireEvent.click(openToolMenu("Structure", "Stairs"));
    const stairsTool = screen.getByRole("button", { name: "Stairs" });
    expect(properties()).toBeNull();
    tap(82, 118);
    expect(properties()).toBeNull();
    expect(canvas.querySelector("[data-stair-start]")?.getAttribute("cx")).toBe(
      "80",
    );
    if (pointerType === "mouse") {
      move(1, 279, 122, { pointerType, buttons: 0 });
      const draft = canvas.querySelector("[data-stair-draft]");
      expect(draft?.querySelector("polygon")?.getAttribute("points")).toBe(
        "80,70 276,70 276,170 80,170",
      );
      const treads = draft?.querySelector('[data-stair-part="treads"]');
      expect(treads?.querySelectorAll("polyline")).toHaveLength(6);
      expect(treads?.getAttribute("stroke-width")).toBe("1");
      expect(treads?.getAttribute("stroke-opacity")).toBeNull();
      expect(
        draft?.querySelector('[data-stair-part="direction"] circle'),
      ).toBeTruthy();
    }
    down(1, 279, 122, { pointerType });
    expect(stairs()).toBeUndefined();
    up(1, 279, 122, pointerType);
    expect(stairs()?.[0]).toMatchObject({
      a: straightStair.a,
      b: { x: 276, y: 120 },
      width: 100,
      treadCount: 7,
      upTo: "b",
    });
    expect(canvas.querySelector("[data-stair-draft]")).toBeNull();
    expect(stairsTool.getAttribute("aria-pressed")).toBe("true");
    expect(properties()).toBeTruthy();
    tap(380, 120);
    expect(stairs()).toHaveLength(1);
    expect(stairs()?.[0].after).toEqual([{ treadCount: 4 }]);
    expect(canvas.querySelector("[data-stair-start]")?.getAttribute("cx")).toBe(
      "388",
    );
    fireEvent.click(screen.getByRole("button", { name: "Finish stair" }));
    expect(properties()).toBeNull();

    down(1, 463, 100, { pointerType });
    move(1, 460, 220, { pointerType });
    expect(
      canvas.querySelectorAll(
        '[data-stair-draft] [data-stair-part="treads"] polyline',
      ),
    ).toHaveLength(3);
    move(1, 460, 243, { pointerType });
    expect(
      canvas.querySelectorAll(
        '[data-stair-draft] [data-stair-part="treads"] polyline',
      ),
    ).toHaveLength(4);
    expect(properties()).toBeNull();
    expect(
      canvas
        .querySelector("[data-stair-draft] polygon")
        ?.getAttribute("points"),
    ).toBe("510,100 510,240 410,240 410,100");
    expect(stairs()).toHaveLength(1);
    up(1, 460, 260, pointerType);
    expect(properties()).toBeNull();
    expect(stairs()).toHaveLength(2);
    expect(stairs()?.[1]).toMatchObject({
      a: { x: 460, y: 100 },
      b: { x: 460, y: 268 },
      treadCount: 6,
      upTo: "b",
    });
    expect(stairTreadDepth(stairs()![1])).toBe(28);
    expect(walls()).toEqual(plan.walls);
    expect(canvas.querySelector('[data-layer="rooms"]')?.textContent).toBe(
      roomText,
    );
    expect(loadPersistedHistory()?.past).toHaveLength(3);
    const saved = stairs();
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(stairs()).toHaveLength(1);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
    expect(stairs()).toEqual(saved);
  });

  it.each([
    { pointerType: "mouse", turn: 90, side: 1 },
    { pointerType: "touch", turn: 90, side: -1 },
    { pointerType: "mouse", turn: 180, side: -1 },
    { pointerType: "touch", turn: 180, side: 1 },
  ])("extends a saved stair through a $turn° landing on side $side using $pointerType", ({
    pointerType,
    turn,
    side,
  }) => {
    const saved: Staircase = {
      ...straightStair,
      a: { x: 80, y: 320 },
      b: { x: 360, y: 320 },
      treadCount: 10,
    };
    setupEditor({
      tool: "stairs",
      plan: { ...createInitialPlan(), stairs: [saved] },
    });
    const tap = (x: number, y: number) => {
      down(1, x, y, { pointerType });
      up(1, x, y, pointerType);
    };
    tap(360, 320);
    expect(
      screen.queryByRole("group", { name: "Continue staircase" }),
    ).toBeNull();
    const x = turn === 90 ? 400 : 40;
    const y = 320 + side * (turn === 90 ? 200 : 120);
    down(1, x, y, { pointerType });
    expect(
      canvas.querySelector('[data-stair-draft] [data-stair-part="joins"]')
        ?.children,
    ).toHaveLength(2);
    expect(stairs()).toEqual([saved]);
    up(1, x, y, pointerType);
    const stair = stairs()![0];
    const expectedCount = turn === 90 ? 6 : 11;
    expect(stairs()).toHaveLength(1);
    expect(stair).toMatchObject({
      ...saved,
      after: [{ treadCount: expectedCount, landing: { turn, side } }],
    });
    expect(stairTreadDepth(stair)).toBe(28);
    expect(getStairRun(stairTerminal(stair, "b"))).toBe(expectedCount * 28);
    if (turn === 180) expect(stairTerminal(stair, "b").b.x).toBe(52);
    expect(loadPersistedHistory()?.past).toHaveLength(1);

    const symbol = canvas.querySelector('[data-stair-id="flight"]')!;
    const marks = (node: Element, part: string) =>
      [...node.querySelectorAll(`[data-stair-part="${part}"] polyline`)].map(
        (element) => element.getAttribute("points"),
      );
    const plan = useApp.getState().plan;
    const exported = new DOMParser().parseFromString(
      buildExportSvg(plan).markup,
      "image/svg+xml",
    ).documentElement;
    for (const part of ["footprint", "treads", "joins", "direction"])
      expect(marks(symbol, part)).toEqual(marks(exported, part));
    const bounds = getPlanBounds(plan)!;
    for (const { x: px, y: py } of getStairFootprints(stair).flat()) {
      expect(px).toBeGreaterThanOrEqual(bounds.minX);
      expect(px).toBeLessThanOrEqual(bounds.maxX);
      expect(py).toBeGreaterThanOrEqual(bounds.minY);
      expect(py).toBeLessThanOrEqual(bounds.maxY);
    }
    expect(parsePlan(serializePlan(plan)).stairs).toEqual(plan.stairs);

    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    const hit =
      turn === 90 ? { x: 400, y: 320 } : { x: 420, y: 320 + side * 60 };
    tap(hit.x, hit.y);
    expect(symbol.getAttribute("data-stair-selected")).toBe("true");
    const shape = marks(symbol, "footprint");
    const before = marks(symbol, "direction");
    fireEvent.click(screen.getByRole("button", { name: "Reverse direction" }));
    expect(marks(symbol, "footprint")).toEqual(shape);
    expect(marks(symbol, "direction")).not.toEqual(before);
  });

  it.each([
    "mouse",
    "touch",
  ])("continues through two perpendicular clicks with %s", (pointerType) => {
    const saved: Staircase = {
      ...straightStair,
      a: { x: 80, y: 320 },
      b: { x: 360, y: 320 },
      treadCount: 10,
    };
    setupEditor({
      tool: "stairs",
      plan: { ...createInitialPlan(), stairs: [saved] },
    });
    const tap = (x: number, y: number) => {
      down(1, x, y, { pointerType });
      up(1, x, y, pointerType);
    };
    tap(360, 320);
    tap(360, 520);
    expect(stairs()?.[0]).toMatchObject({
      ...saved,
      after: [{ treadCount: 6, landing: { turn: 90, depth: 80 } }],
    });
    expect(
      screen.queryByRole("button", { name: "Confirm landing" }),
    ).toBeNull();
    if (pointerType === "mouse") {
      move(1, 600, 528, { pointerType, buttons: 0 });
      expect(
        canvas.querySelector('[data-stair-draft] [data-stair-part="joins"]')
          ?.children,
      ).toHaveLength(2);
      expect(
        canvas.querySelector(
          '[data-stair-id="flight"] [data-stair-part="joins"]',
        )?.children,
      ).toHaveLength(2);
    }
    tap(600, 528);
    expect(stairs()).toHaveLength(1);
    expect(stairs()?.[0].after).toHaveLength(2);
    expect(stairs()?.[0].after?.[1].landing).toMatchObject({
      turn: 90,
      depth: 80,
    });
    expect(loadPersistedHistory()?.past).toHaveLength(2);
  });

  it.each([
    "mouse",
    "touch",
  ])("fits one tread to a short straight continuation with %s", (pointerType) => {
    const stair = { ...straightStair, b: { x: 360, y: 120 }, treadCount: 10 };
    setup({
      tool: "stairs",
      plan: { ...createInitialPlan(), stairs: [stair] },
    });
    const tap = (x: number) => {
      down(1, x, 120, { pointerType });
      up(1, x, 120, pointerType);
    };
    tap(360);
    if (pointerType === "mouse") {
      move(1, 380, 120, { pointerType, buttons: 0 });
      const footprint = canvas.querySelector(
        '[data-stair-draft] [data-stair-part="footprint"]',
      );
      expect(
        footprint?.querySelector('polyline[points="388,80 388,160"]'),
      ).toBeTruthy();
      expect(stairs()).toEqual([stair]);
    }
    tap(380);
    expect(stairs()).toEqual([{ ...stair, after: [{ treadCount: 1 }] }]);
    expect(stairTerminal(stairs()![0], "b").b).toEqual({ x: 388, y: 120 });
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("shows the proposed shortening and restores the original flights for a regular turn", () => {
    const saved: Staircase = {
      ...straightStair,
      b: { x: 400, y: 120 },
    };
    setupEditor({
      tool: "stairs",
      plan: { ...createInitialPlan(), stairs: [saved] },
    });
    const tap = (x: number, y: number) => {
      down(1, x, y, { pointerType: "mouse" });
      up(1, x, y, "mouse");
    };
    const committed = (part: string) =>
      canvas.querySelector(
        `[data-stair-id="flight"] [data-stair-part="${part}"]`,
      )?.innerHTML;
    const draftPart = (part: string) =>
      canvas.querySelector(`[data-stair-draft] [data-stair-part="${part}"]`);
    tap(400, 120);
    tap(440, 320);
    const before = stairs()![0];
    const footprint = committed("footprint");
    const treads = committed("treads");
    expect(before.after).toHaveLength(1);
    expect(footprint).toBeTruthy();
    expect(treads).toBeTruthy();

    // This point would shorten the second flight to make room for the turn.
    move(1, 620, 300, { pointerType: "mouse", buttons: 0 });
    expect(screen.queryByRole("status")).toBeNull();
    expect(committed("footprint")).toBeUndefined();
    expect(committed("treads")).toBeUndefined();
    const firstDraft = draftPart("footprint")?.innerHTML;
    expect(firstDraft).toBeTruthy();
    expect(draftPart("treads")?.children).toHaveLength(10);
    expect(stairs()).toEqual([before]);
    expect(
      canvas.querySelectorAll('[data-stair-part="direction"] circle'),
    ).toHaveLength(1);

    move(1, 640, 340, { pointerType: "mouse", buttons: 0 });
    expect(draftPart("footprint")?.innerHTML).not.toBe(firstDraft);
    expect(committed("footprint")).toBe(footprint);
    expect(committed("treads")).toBe(treads);
    expect(stairs()).toEqual([before]);
    tap(640, 340);
    expect(stairs()?.[0].after).toHaveLength(2);
    expect(loadPersistedHistory()?.past).toHaveLength(2);
  });

  it("keeps a return landing sized to both flight widths throughout a drag", () => {
    const saved: Staircase = {
      ...straightStair,
      a: { x: 80, y: 320 },
      b: { x: 360, y: 320 },
      treadCount: 10,
    };
    setupEditor({
      tool: "stairs",
      plan: { ...createInitialPlan(), stairs: [saved] },
    });
    const fixedLanding = () => {
      const boundary = [
        ...canvas.querySelectorAll(
          '[data-stair-draft] [data-stair-part="footprint"] polyline',
        ),
      ].map((line) => line.getAttribute("points"));
      expect(boundary).toContain("440,280 440,440");
      expect(
        screen.getByRole<HTMLInputElement>("spinbutton", {
          name: "Landing depth",
        }).value,
      ).toBe("80");
      expect(
        screen.getByRole<HTMLInputElement>("spinbutton", {
          name: "Return offset",
        }).value,
      ).toBe("80");
    };
    down(1, 360, 320, { pointerType: "mouse" });
    move(1, 160, 440, { pointerType: "mouse" });
    fixedLanding();
    move(1, 40, 560, { pointerType: "mouse" });
    fixedLanding();
    up(1, 40, 560, "mouse");
    expect(stairs()?.[0]).toMatchObject({
      ...saved,
      after: [
        {
          treadCount: 11,
          landing: { turn: 180, side: 1, depth: 80, offset: 80 },
        },
      ],
    });
    expect(stairTerminal(stairs()![0], "b").b).toEqual({ x: 52, y: 400 });
    expect(canvas.querySelector("[data-stair-draft]")).toBeNull();
  });

  it("retains a Wall-style drawing point on undo and revalidates the old connection", () => {
    setupEditor({ tool: "stairs" });
    const tap = (x: number, y: number) => {
      down(1, x, y);
      up(1, x, y);
    };
    tap(80, 120);
    tap(320, 120);
    tap(440, 120);
    const original = stairs()![0];
    expect(original.after).toHaveLength(1);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(stairs()?.[0].after).toBeUndefined();
    expect(canvas.querySelector("[data-stair-start]")?.getAttribute("cx")).toBe(
      "444",
    );
    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
    expect(stairs()).toEqual([original]);
    expect(canvas.querySelector("[data-stair-start]")?.getAttribute("cx")).toBe(
      "444",
    );
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    tap(620, 120);
    expect(stairs()).toHaveLength(2);
    expect(stairs()?.[0].id).toBe(original.id);
    expect(stairs()?.[0].after).toBeUndefined();
    expect(stairs()?.[1].a).toEqual({ x: 444, y: 120 });
  });

  it("keeps an undersized or abandoned landing out of history and confirms shortening", () => {
    setupEditor({
      tool: "stairs",
      plan: { ...createInitialPlan(), stairs: [straightStair] },
    });
    const click = (name: string) =>
      fireEvent.click(screen.getByRole("button", { name }));
    const tap = (x: number, y: number) => {
      down(1, x, y);
      up(1, x, y);
    };
    const draftPart = (part: string) =>
      canvas.querySelector(`[data-stair-draft] [data-stair-part="${part}"]`);
    const savedPart = (part: string) =>
      canvas.querySelector(
        `[data-stair-id="flight"] [data-stair-part="${part}"]`,
      );
    tap(280, 120);
    tap(300, 180);
    expect(screen.queryByRole("status")).toBeNull();
    expect(stairs()).toEqual([straightStair]);
    tap(260, 320);
    expect(draftPart("treads")?.children).toHaveLength(9);
    expect(savedPart("treads")).toBeNull();
    expect(stairs()).toEqual([straightStair]);
    expect(loadPersistedHistory()?.past).toHaveLength(0);
    click("Cancel turn");
    expect(canvas.querySelector("[data-stair-draft]")).toBeNull();
    expect(savedPart("treads")?.children).toHaveLength(7);
    expect(stairs()).toEqual([straightStair]);
    tap(260, 320);
    move(1, 320, 320, { pointerType: "mouse", buttons: 0 });
    const confirmButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Confirm landing",
    });
    expect(confirmButton.disabled).toBe(true);
    fireEvent.pointerLeave(canvas);
    expect(confirmButton.disabled).toBe(false);
    const proposedFootprint = draftPart("footprint")?.innerHTML;
    const proposedTreads = draftPart("treads")?.innerHTML;
    expect(proposedFootprint).toBeTruthy();
    expect(proposedTreads).toBeTruthy();
    click("Confirm landing");
    expect(savedPart("footprint")?.innerHTML).toBe(proposedFootprint);
    expect(savedPart("treads")?.innerHTML).toBe(proposedTreads);
    expect(stairs()?.[0]).toMatchObject({
      id: straightStair.id,
      a: straightStair.a,
      b: { x: 205, y: 120 },
      treadCount: 5,
      after: [{ treadCount: 6, landing: { turn: 90, depth: 95 } }],
    });
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(canvas.querySelector("[data-stair-start]")).toBeNull();
    expect(stairs()).toHaveLength(1);
  });

  it("keeps the preview live and accepts another point while a shortening is pending", () => {
    setupEditor({
      tool: "stairs",
      plan: { ...createInitialPlan(), stairs: [straightStair] },
    });
    const tap = (x: number, y: number) => {
      down(1, x, y, { pointerType: "mouse" });
      up(1, x, y, "mouse");
    };
    const draftFootprint = () =>
      canvas.querySelector('[data-stair-draft] [data-stair-part="footprint"]')
        ?.innerHTML;
    tap(280, 120);
    tap(260, 320);
    const pending = draftFootprint();
    const confirmationPoint = () =>
      canvas.querySelector("[data-stair-confirm-point]");
    expect(pending).toBeTruthy();
    expect(confirmationPoint()).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Confirm landing" }),
    ).toBeTruthy();
    expect(stairs()).toEqual([straightStair]);

    move(1, 320, 320, { pointerType: "mouse", buttons: 0 });
    expect(draftFootprint()).not.toBe(pending);
    expect(confirmationPoint()).toBeNull();
    move(1, 260, 320, { pointerType: "mouse", buttons: 0 });
    expect(confirmationPoint()).toBeTruthy();
    tap(320, 320);
    expect(stairs()?.[0]).toMatchObject({
      ...straightStair,
      after: [{ treadCount: 6, landing: { turn: 90, depth: 80 } }],
    });
    expect(
      screen.queryByRole("button", { name: "Confirm landing" }),
    ).toBeNull();
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("confirms a shortening only after a second tap on its marked point", () => {
    setupEditor({
      tool: "stairs",
      plan: { ...createInitialPlan(), stairs: [straightStair] },
    });
    const tap = (x: number, y: number) => {
      down(1, x, y);
      up(1, x, y);
    };
    tap(280, 120);
    tap(260, 320);
    expect(stairs()).toEqual([straightStair]);
    expect(canvas.querySelector("[data-stair-confirm-point]")).toBeTruthy();
    tap(260, 320);
    expect(stairs()?.[0]).toMatchObject({
      b: { x: 205, y: 120 },
      treadCount: 5,
      after: [{ treadCount: 6, landing: { turn: 90 } }],
    });
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("accepts a new touch after blur even if the previous contact never lifted", () => {
    setup({ tool: "stairs" });
    down(1, 80, 120);
    up(1, 80, 120);
    down(2, 280, 120);
    move(2, 280, 140);
    fireEvent.blur(window);
    expect(canvas.querySelector("[data-stair-draft]")).toBeNull();
    down(3, 280, 120);
    cancel(2, 280, 140);
    up(3, 280, 120);
    expect(stairs()?.[0]).toMatchObject({
      a: { x: 80, y: 120 },
      b: { x: 276, y: 120 },
    });
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("previews adjusted return dimensions and moves a join through its handle", () => {
    const saved: Staircase = {
      ...straightStair,
      b: { x: 360, y: 120 },
      treadCount: 10,
    };
    setupEditor({
      tool: "stairs",
      plan: { ...createInitialPlan(), stairs: [saved] },
    });
    const click = (name: string) =>
      fireEvent.click(screen.getByRole("button", { name }));
    const changeProperty = (name: string, value: string) => {
      const input = screen.getByRole("spinbutton", { name });
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key: "Enter" });
    };
    const boundary = () =>
      [
        ...canvas.querySelectorAll(
          '[data-stair-draft] [data-stair-part="footprint"] polyline',
        ),
      ].map((line) => line.getAttribute("points"));
    down(1, 360, 120);
    up(1, 360, 120);
    const depthField = screen.getByRole("spinbutton", {
      name: "Landing depth",
    });
    const offsetField = screen.getByRole("spinbutton", {
      name: "Return offset",
    });
    move(1, 560, 120, { pointerType: "mouse", buttons: 0 });
    expect(screen.getByRole("spinbutton", { name: "Landing depth" })).toBe(
      depthField,
    );
    expect(screen.getByRole("spinbutton", { name: "Return offset" })).toBe(
      offsetField,
    );
    changeProperty("Landing depth", "140");
    changeProperty("Return offset", "160");
    move(1, 40, 240, { pointerType: "mouse", buttons: 0 });
    fireEvent.pointerLeave(canvas);
    expect(boundary()).toContain("500,80 500,320");
    expect(stairs()).toEqual([saved]);
    down(1, 40, 240);
    up(1, 40, 240);
    expect(stairs()?.[0].after?.[0].landing).toEqual({
      turn: 180,
      side: 1,
      depth: 140,
      offset: 160,
    });

    click("Select");
    down(1, 430, 200);
    up(1, 430, 200);
    const join = () =>
      stairHandleCenter(
        canvas.querySelector('rect[data-stair-handle="join"]')!,
      );
    expect(join()).toEqual({ x: 430, y: 280 });
    down(1, 430, 280);
    move(1, 430, 300);
    expect(join()).toEqual({ x: 430, y: 300 });
    expect(stairs()?.[0].after?.[0].landing).toMatchObject({ offset: 160 });
    up(1, 430, 300);
    expect(stairs()?.[0].after?.[0].landing).toMatchObject({ offset: 180 });
    expect(stairTerminal(stairs()![0], "b").a).toEqual({ x: 360, y: 300 });
    expect(loadPersistedHistory()?.past).toHaveLength(2);
  });

  it("applies a count edit while keeping all connected runs fixed", () => {
    const stair: Staircase = {
      ...straightStair,
      b: { x: 360, y: 120 },
      treadCount: 10,
      after: [
        {
          treadCount: 7,
          landing: { turn: 180, side: 1, depth: 120, offset: 120 },
        },
      ],
    };
    setupEditor({
      tool: "select",
      plan: { ...createInitialPlan(), stairs: [stair] },
    });
    down(1, 420, 180);
    up(1, 420, 180);
    const flight = screen.getByRole("combobox", { name: "Flight" });
    const depth = screen.getByText("Tread depth");
    const input = screen.getByRole<HTMLInputElement>("spinbutton", {
      name: "Flight tread count",
    });
    expect(
      depth.compareDocumentPosition(flight) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(input.value).toBe("10");
    fireEvent.change(flight, { target: { value: "b-0" } });
    const flightCount = screen.getByRole<HTMLInputElement>("spinbutton", {
      name: "Flight tread count",
    });
    expect(flightCount.value).toBe("7");
    fireEvent.change(flightCount, { target: { value: "1" } });
    fireEvent.change(flightCount, { target: { value: "14" } });
    expect(stairDepthReadout()).toBe("28 cm");
    expect(
      screen.queryByRole("spinbutton", { name: "Tread depth" }),
    ).toBeNull();
    expect(
      canvas
        .querySelector('[data-stair-handle="endpoint"][cy="120"]')
        ?.getAttribute("cx"),
    ).toBe("80");
    expect(
      canvas
        .querySelector('[data-stair-handle="endpoint"][cy="240"]')
        ?.getAttribute("cx"),
    ).toBe("164");
    expect(stairs()).toEqual([stair]);

    fireEvent.keyDown(flightCount, { key: "Enter" });
    const edited = stairs()![0];
    expect(stairDepthReadout()).toBe("14 cm");
    const { a, b } = stairTerminal(stair, "b");
    expect(stairTerminal(edited, "b")).toEqual({ a, b, treadCount: 14 });
    expect(stairTreadDepth(edited)).toBe(14);
    expect(getStairFootprints(edited)).toEqual(getStairFootprints(stair));
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(stairs()).toEqual([stair]);
  });

  it("rejects incompatible flight counts and applies a valid count without moving the runs", () => {
    const stair: Staircase = {
      ...straightStair,
      b: { x: 360, y: 120 },
      treadCount: 10,
      after: [{ treadCount: 5, landing: { turn: 90, side: 1, depth: 80 } }],
    };
    setupEditor({
      tool: "select",
      plan: { ...createInitialPlan(), stairs: [stair] },
    });
    down(1, 200, 120);
    up(1, 200, 120);
    const input = screen.getByRole<HTMLInputElement>("spinbutton", {
      name: "Flight tread count",
    });
    fireEvent.change(input, { target: { value: "8.5" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(input.value).toBe("10");
    expect(input.step).toBe("2");
    expect(input.max).toBe("1000");
    expect(screen.queryByRole("status")).toBeNull();
    expect(stairs()).toEqual([stair]);
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    fireEvent.change(input, { target: { value: "8" } });
    fireEvent.blur(input);
    expect(input.value).toBe("8");
    expect(screen.queryByRole("status")).toBeNull();
    expect(stairs()?.[0].after?.[0].treadCount).toBe(4);
    expect(getStairFootprints(stairs()![0])).toEqual(getStairFootprints(stair));
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it.each([
    "mouse",
    "touch",
  ])("selects the flight at either terminal handle with %s", (pointerType) => {
    const stair: Staircase = {
      ...straightStair,
      b: { x: 360, y: 120 },
      treadCount: 10,
      after: [{ treadCount: 5, landing: { turn: 90, side: 1, depth: 80 } }],
    };
    setupEditor({
      tool: "select",
      plan: { ...createInitialPlan(), stairs: [stair] },
    });
    down(1, 200, 120, { pointerType });
    up(1, 200, 120, pointerType);
    const picker = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Flight",
    });
    const highlight = () =>
      canvas
        .querySelector('[data-stair-part="active-flight"]')
        ?.getAttribute("points");
    const run = () =>
      screen.getByRole<HTMLInputElement>("spinbutton", { name: "Run length" })
        .value;
    expect(picker.value).toBe("original");

    down(1, 400, 300, { pointerType });
    expect(picker.value).toBe("b-0");
    expect(highlight()).toBe("440,160 440,300 360,300 360,160");
    expect(run()).toBe("140");
    move(1, 400, 328, { pointerType });
    expect(highlight()).toBe("440,160 440,328 360,328 360,160");
    up(1, 400, 328, pointerType);
    expect(run()).toBe("168");

    down(1, 80, 120, { pointerType });
    expect(picker.value).toBe("original");
    expect(highlight()).toBe("80,80 360,80 360,160 80,160");
    up(1, 80, 120, pointerType);
    expect(run()).toBe("280");
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("keeps the existing Flight 2 fit and steps its free end by one tread", () => {
    const stair: Staircase = {
      ...straightStair,
      b: { x: 360, y: 120 },
      treadCount: 10,
      after: [
        {
          treadCount: 7,
          landing: { turn: 180, side: 1, depth: 120, offset: 120 },
        },
      ],
    };
    setupEditor({
      tool: "select",
      plan: { ...createInitialPlan(), stairs: [stair] },
    });
    down(1, 420, 180);
    up(1, 420, 180);
    fireEvent.change(screen.getByRole("combobox", { name: "Flight" }), {
      target: { value: "b-0" },
    });
    const run = screen.getByRole<HTMLInputElement>("spinbutton", {
      name: "Run length",
    });
    fireEvent.change(run, { target: { value: "200" } });
    fireEvent.keyDown(run, { key: "Enter" });
    expect(run.value).toBe("196");
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    fireEvent.keyDown(run, { key: "ArrowUp" });
    expect(run.value).toBe("224");
    expect(stairs()).toEqual([stair]);
    fireEvent.keyDown(run, { key: "Enter" });

    expect(run.value).toBe("224");
    expect(stairs()?.[0]).toMatchObject({
      a: stair.a,
      b: stair.b,
      after: [{ ...stair.after![0], treadCount: 8 }],
    });
    expect(stairTerminal(stairs()![0], "b")).toMatchObject({
      a: { x: 360, y: 240 },
      b: { x: 136, y: 240 },
    });
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("applies the nearest feasible original run length at its free end", () => {
    const stair = loopingStair;
    setupEditor({
      tool: "select",
      plan: { ...createInitialPlan(), stairs: [stair] },
    });
    down(1, 500, 120);
    up(1, 500, 120);
    const input = screen.getByRole<HTMLInputElement>("spinbutton", {
      name: "Run length",
    });
    fireEvent.change(input, { target: { value: "364" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(input.value).toBe("336");
    expect(stairs()?.[0]).toEqual({
      ...stair,
      a: { x: 344, y: 120 },
      treadCount: 12,
    });
    expect(stairTerminal(stairs()![0], "b")).toEqual(stairTerminal(stair, "b"));
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("fits the nearest feasible intermediate length through the field and handle", () => {
    const stair = loopingStair;
    setupEditor({
      tool: "select",
      plan: { ...createInitialPlan(), stairs: [stair] },
    });
    down(1, 500, 120);
    up(1, 500, 120);
    fireEvent.change(screen.getByRole("combobox", { name: "Flight" }), {
      target: { value: "b-1" },
    });
    const input = screen.getByRole<HTMLInputElement>("spinbutton", {
      name: "Run length",
    });
    fireEvent.change(input, { target: { value: "252" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(input.value).toBe("280");
    const edited = stairs()![0];
    const branch = stairBranch(edited, "b");
    expect(branch[0]).toEqual(stairBranch(stair, "b")[0]);
    expect(branch[1].run).toMatchObject({
      a: { x: 680, y: 340 },
      b: { x: 400, y: 340 },
      treadCount: 10,
    });
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(stairs()).toEqual([stair]);

    const pointerType = "mouse";
    down(1, 344, 340, { pointerType });
    move(1, 428, 340, { pointerType });
    expect(
      canvas.querySelector(
        'circle[data-stair-handle="resize"][cx="400"][cy="340"]',
      ),
    ).toBeTruthy();
    expect(stairs()).toEqual([stair]);
    up(1, 428, 340, pointerType);
    expect(stairs()).toEqual([edited]);
    expect(input.value).toBe("280");
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("fits a whole-tread run when applying the edit", () => {
    const stair: Staircase = {
      ...straightStair,
      b: { x: 360, y: 120 },
      treadCount: 10,
      after: [
        {
          treadCount: 7,
          landing: { turn: 180, side: 1, depth: 120, offset: 120 },
        },
      ],
    };
    setupEditor({
      tool: "select",
      plan: { ...createInitialPlan(), stairs: [stair] },
    });
    down(1, 420, 180);
    up(1, 420, 180);
    const end = () =>
      canvas
        .querySelector('[data-stair-handle="endpoint"][cy="240"]')!
        .getAttribute("cx");
    expect(end()).toBe("164");
    fireEvent.change(screen.getByRole("combobox", { name: "Flight" }), {
      target: { value: "b-0" },
    });
    const run = screen.getByRole("spinbutton", { name: "Run length" });
    fireEvent.change(run, { target: { value: "320" } });
    expect(screen.queryByRole("status")).toBeNull();
    expect(end()).toBe("164");
    expect(stairs()).toEqual([stair]);
    fireEvent.keyDown(run, { key: "Escape" });
    fireEvent.blur(run);
    expect(stairs()).toEqual([stair]);
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    fireEvent.change(run, { target: { value: "320" } });
    fireEvent.blur(run);
    expect(end()).toBe("52");
    expect(getStairRun(stairTerminal(stairs()![0], "b"))).toBe(308);
    expect(stairDepthReadout()).toBe("28 cm");
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("shows all flight handles and highlights and resizes one middle flight in either direction", () => {
    const stair: Staircase = {
      ...straightStair,
      b: { x: 360, y: 120 },
      treadCount: 10,
      after: [
        { treadCount: 5, landing: { turn: 90, side: 1, depth: 80 } },
        { treadCount: 4, landing: { turn: 90, side: 1, depth: 80 } },
        { treadCount: 2 },
      ],
    };
    setupEditor({
      tool: "select",
      plan: { ...createInitialPlan(), stairs: [stair] },
    });
    down(1, 200, 120);
    up(1, 200, 120);
    const flight = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Flight",
    });
    const handles = () =>
      canvas.querySelectorAll('circle[data-stair-handle="resize"]');
    const grip = () => stairHandleCenter(handles()[0]);
    const highlighted = () =>
      canvas
        .querySelector('[data-stair-part="active-flight"]')
        ?.getAttribute("points");
    expect(handles()).toHaveLength(2);
    expect(grip()).toEqual({ x: 400, y: 300 });
    expect(highlighted()).toBe("80,80 360,80 360,160 80,160");
    fireEvent.change(flight, { target: { value: "b-0" } });
    expect(handles()).toHaveLength(2);
    expect(highlighted()).toBe("440,160 440,300 360,300 360,160");

    const input = () =>
      screen.getByRole<HTMLInputElement>("spinbutton", { name: "Run length" });
    fireEvent.change(input(), { target: { value: "166" } });
    expect(grip()).toEqual({ x: 400, y: 300 });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(input().value).toBe("168");
    expect(grip()).toEqual({ x: 400, y: 328 });
    const afterField = stairs()![0];
    expect(afterField.a).toEqual(stair.a);
    expect(afterField.b).toEqual(stair.b);
    expect(stairTerminal(afterField, "b").b).toEqual({ x: 192, y: 368 });

    fireEvent.change(flight, { target: { value: "original" } });
    const pointerType = "mouse";
    down(1, 400, 328, { pointerType });
    expect(flight.value).toBe("b-0");
    move(1, 420, 356, { pointerType });
    expect(grip()).toEqual({ x: 400, y: 356 });
    expect(stairs()).toEqual([afterField]);
    up(1, 420, 356, pointerType);
    expect(input().value).toBe("196");
    expect(loadPersistedHistory()?.past).toHaveLength(2);
    expect(stairTerminal(stairs()![0], "b").b).toEqual({ x: 192, y: 396 });
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(stairs()).toEqual([afterField]);
    expect(grip()).toEqual({ x: 400, y: 328 });
    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });

    fireEvent.click(screen.getByRole("button", { name: "Reverse direction" }));
    expect(grip()).toEqual({ x: 400, y: 160 });
    const beforeTouch = stairs()![0];
    down(1, 400, 160);
    move(1, 400, 132);
    expect(grip()).toEqual({ x: 400, y: 132 });
    up(1, 400, 132);
    expect(stairs()?.[0].a).toEqual({ x: 80, y: 92 });
    expect(stairs()?.[0].b).toEqual({ x: 360, y: 92 });
    expect(stairTerminal(stairs()![0], "b")).toEqual(
      stairTerminal(beforeTouch, "b"),
    );
    expect(stairDepthReadout()).toBe("28 cm");
    expect(input().value).toBe("224");
    expect(loadPersistedHistory()?.past).toHaveLength(4);
  });

  it("hides a stale stair preview after trackpad pan and uses the updated endpoint", () => {
    setup({ tool: "stairs" });
    const pointerType = "mouse";
    const preview = () =>
      canvas
        .querySelector("[data-stair-draft] polygon")
        ?.getAttribute("points");
    down(1, 80, 120, { pointerType });
    up(1, 80, 120, pointerType);
    move(1, 280, 120, { pointerType, buttons: 0 });
    expect(preview()).toBe("80,70 276,70 276,170 80,170");

    fireEvent.wheel(canvas, { deltaX: 100, clientX: 280, clientY: 120 });
    expect(view().panX).toBe(-100);
    expect(preview()).toBeUndefined();
    expect(canvas.querySelector("[data-stair-start]")).toBeTruthy();

    move(1, 280, 120, { pointerType, buttons: 0 });
    expect(preview()).toBe("80,70 388,70 388,170 80,170");
    down(1, 280, 120, { pointerType });
    up(1, 280, 120, pointerType);
    expect(stairs()?.[0]).toMatchObject({
      a: { x: 80, y: 120 },
      b: { x: 388, y: 120 },
    });
  });

  it.each([
    "mouse",
    "touch",
  ])("commits a one-grid-step stair drag at low zoom with %s", (pointerType) => {
    setup({ tool: "stairs" });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.2 })),
    );

    down(1, 16, 24, { pointerType });
    move(1, 20, 24, { pointerType });
    const preview = canvas.querySelector("[data-stair-draft] polygon");
    expect(preview?.getAttribute("points")).toBe("80,70 108,70 108,170 80,170");

    up(1, 20, 24, pointerType);
    expect(stairs()?.[0]).toMatchObject({
      a: { x: 80, y: 120 },
      b: { x: 108, y: 120 },
    });
    expect(canvas.querySelector("[data-stair-draft]")).toBeNull();
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it.each([
    { pointerType: "mouse", pressX: 89, withMove: false },
    { pointerType: "touch", pressX: 89, withMove: false },
    { pointerType: "touch", pressX: 86, withMove: true },
  ])("keeps a $pointerType tap across a snap boundary as the first endpoint (press at $pressX)", ({
    pointerType,
    pressX,
    withMove,
  }) => {
    setup({ tool: "stairs" });
    down(1, pressX, 120, { pointerType });
    if (withMove) {
      move(1, 90, 120, { pointerType });
      expect(canvas.querySelector("[data-stair-draft]")).toBeNull();
    }
    up(1, 90, 120, pointerType);
    expect(stairs()).toBeUndefined();
    expect(canvas.querySelector("[data-stair-start]")?.getAttribute("cx")).toBe(
      "80",
    );
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    down(1, 280, 120, { pointerType });
    up(1, 280, 120, pointerType);
    expect(stairs()?.[0]).toMatchObject({
      a: { x: 80, y: 120 },
      b: { x: 276, y: 120 },
    });
  });

  it("keeps the click chain active across small pointer movement at low zoom", () => {
    setup({ tool: "stairs" });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.2 })),
    );
    const pointerType = "mouse";
    down(1, 16, 24, { pointerType });
    up(1, 16, 24, pointerType);
    down(1, 56, 24, { pointerType });
    up(1, 56, 24, pointerType);
    move(1, 75, 24, { pointerType, buttons: 0 });
    expect(canvas.querySelector("[data-stair-draft]")).toBeTruthy();
    down(1, 75, 24, { pointerType });
    move(1, 78, 24, { pointerType });
    up(1, 78, 24, pointerType);
    expect(stairs()).toHaveLength(1);
    expect(stairs()?.[0].after).toHaveLength(1);
    move(1, 100, 24, { pointerType, buttons: 0 });
    expect(canvas.querySelector("[data-stair-draft]")).toBeTruthy();
  });

  it("ends a rejected drag and clears a lost mouse press without trailing a preview", () => {
    setupEditor({ tool: "stairs" });
    const pointerType = "mouse";
    down(1, 80, 120, { pointerType });
    up(1, 80, 120, pointerType);
    down(1, 280, 120, { pointerType });
    up(1, 280, 120, pointerType);
    // A drag that folds onto the incoming run cannot commit a straight continuation.
    down(1, 280, 120, { pointerType });
    move(1, 100, 120, { pointerType });
    up(1, 100, 120, pointerType);
    expect(screen.queryByRole("region", { name: "Properties" })).toBeNull();
    move(1, 440, 120, { pointerType, buttons: 0 });
    expect(canvas.querySelector("[data-stair-start]")).toBeNull();
    expect(canvas.querySelector("[data-stair-draft]")).toBeNull();

    down(1, 280, 120, { pointerType });
    move(1, 440, 120, { pointerType });
    expect(canvas.querySelector("[data-stair-draft]")).toBeTruthy();
    move(1, 460, 120, { pointerType, buttons: 0 });
    expect(canvas.querySelector("[data-stair-start]")).toBeNull();
    expect(canvas.querySelector("[data-stair-draft]")).toBeNull();
    expect(stairs()).toHaveLength(1);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("keeps a stationary stair press as the first endpoint when the viewport changes", () => {
    setup({ tool: "stairs" });
    down(1, 80, 120);
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, panX: -100 })),
    );
    up(1, 80, 120);
    expect(stairs()).toBeUndefined();
    expect(canvas.querySelector("[data-stair-start]")?.getAttribute("cx")).toBe(
      "80",
    );
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    down(1, 180, 120);
    up(1, 180, 120);
    expect(stairs()?.[0]).toMatchObject({
      a: { x: 80, y: 120 },
      b: { x: 276, y: 120 },
    });
  });

  it("starts a fresh wall after switching away from a wall chain", () => {
    setupEditor();
    const tap = (x: number) => {
      down(1, x, 220);
      up(1, x, 220);
    };
    tap(100);
    tap(260);
    move(1, 320, 220, { pointerType: "mouse", buttons: 0 });
    const draft = () => canvas.querySelector('line[stroke-dasharray="6 4"]');
    expect(draft()).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    expect(draft()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Wall" }));
    expect(draft()).toBeNull();
    tap(400);
    expect(walls()).toHaveLength(1);
    tap(560);
    expect(walls()).toHaveLength(2);
    expect(walls()[1]).toMatchObject({
      a: { x: 400, y: 220 },
      b: { x: 560, y: 220 },
    });
    expect(loadPersistedHistory()?.past).toHaveLength(2);
  });

  it.each([
    ["Door", "Window", "window"],
    ["Window", "Door", "door"],
  ])("discards a %s draft before drawing a %s", (first, next, type) => {
    setupEditor({
      plan: { ...createInitialPlan(), walls: [wall(0, 100, 500, 100, "host")] },
    });
    const tap = (x: number) => {
      down(1, x, 100);
      up(1, x, 100);
    };
    const draft = () => canvas.querySelector('rect[stroke-dasharray="6 4"]');
    fireEvent.click(openToolMenu("Openings", first));
    tap(80);
    expect(draft()).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    expect(draft()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: first }));
    tap(100);
    fireEvent.click(openToolMenu("Openings", next));
    expect(draft()).toBeNull();
    tap(200);
    expect(useApp.getState().plan.items).toHaveLength(0);
    tap(280);
    expect(useApp.getState().plan.items).toMatchObject([
      { type, wallAttach: { offset: 200, length: 80 } },
    ]);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it.each([
    ["wall", "Escape"],
    ["opening", "Escape"],
    ["wall", "tool switch"],
    ["opening", "tool switch"],
  ])("clears the %s selection and its shortcuts on %s", (selection, action) => {
    const plan = openingConflictPlan();
    setupEditor({ tool: "select", plan });
    const x = selection === "wall" ? 350 : 160;
    const y = selection === "wall" ? 380 : 80;
    down(1, x, y);
    up(1, x, y);
    const properties = () =>
      screen.queryByRole("region", { name: "Properties" });
    const highlight = () =>
      canvas.querySelector('[data-layer="selection"] > *');
    expect(properties()).toBeTruthy();
    expect(highlight()).toBeTruthy();

    if (action === "Escape") fireEvent.keyDown(window, { key: "Escape" });
    else fireEvent.click(openToolMenu("Openings", "Door"));
    expect(properties()).toBeNull();
    expect(highlight()).toBeNull();
    for (const key of ["h", "s", "[", "ArrowRight", "Delete"])
      fireEvent.keyDown(window, { key });
    expect(useApp.getState().plan).toEqual(plan);
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    expect(properties()).toBeNull();
    expect(highlight()).toBeNull();
  });

  it.each([
    "Escape",
    "tool switch",
  ])("rolls back a junction drag and clears its selection on %s", (action) => {
    const plan = cornerPlan();
    setupEditor({ tool: "select", plan });
    down(1, 400, 0);
    move(1, 440, 40);
    expect(useApp.getState().selectedConnectionPoint).toEqual({
      x: 440,
      y: 40,
    });
    expect(walls()).not.toEqual(plan.walls);

    if (action === "Escape") fireEvent.keyDown(window, { key: "Escape" });
    else fireEvent.click(screen.getByRole("button", { name: "Wall" }));
    up(1, 440, 40);
    expect(useApp.getState().selectedConnectionPoint).toBeNull();
    expect(useApp.getState().liveDragItems).toBeNull();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(walls()).toEqual(plan.walls);
    expect(loadPersistedHistory()?.past).toHaveLength(0);
  });

  it("keeps the active stair drawing point across a tool switch", () => {
    setupEditor();
    const click = (name: string) =>
      fireEvent.click(screen.getByRole("button", { name }));
    const tap = (x: number, y: number) => {
      down(1, x, y);
      up(1, x, y);
    };
    fireEvent.click(openToolMenu("Structure", "Stairs"));
    tap(100, 220);
    click("Select");
    expect(canvas.querySelector("[data-stair-start]")).toBeNull();
    click("Stairs");
    tap(260, 220);
    const drawn = stairs();
    expect(drawn).toHaveLength(1);
    expect(drawn?.[0]).toMatchObject({
      a: { x: 100, y: 220 },
      b: { x: 268, y: 220 },
    });
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("resumes a stair after switching tools and canceling a pan", () => {
    setupEditor();
    fireEvent.click(openToolMenu("Structure", "Stairs"));
    down(1, 100, 220);
    up(1, 100, 220);

    down(1, 600, 400, { button: 2, buttons: 2, pointerType: "mouse" });
    expect(useApp.getState().isPanning).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    fireEvent(
      canvas,
      pointerEvent("pointercancel", 1, 600, 400, {
        buttons: 0,
        pointerType: "mouse",
      }),
    );
    expect(useApp.getState().isPanning).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Stairs" }));
    down(1, 260, 220);
    up(1, 260, 220);
    expect(stairs()).toMatchObject([
      { a: { x: 100, y: 220 }, b: { x: 268, y: 220 } },
    ]);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("cancels stairs on Escape and interrupted touch drags", () => {
    setupEditor();
    const properties = () =>
      screen.queryByRole("region", { name: "Properties" });
    const tap = (x: number, y: number) => {
      down(1, x, y);
      up(1, x, y);
    };
    fireEvent.click(openToolMenu("Structure", "Stairs"));
    tap(80, 120);
    expect(properties()).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(properties()).toBeNull();
    tap(280, 120);
    expect(stairs()).toBeUndefined();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(properties()).toBeNull();
    down(1, 80, 120);
    move(1, 280, 120);
    expect(canvas.querySelector("[data-stair-draft]")).toBeTruthy();
    down(2, 300, 160);
    up(2, 300, 160);
    up(1, 280, 120);
    expect(canvas.querySelector("[data-stair-draft]")).toBeNull();
    expect(properties()).toBeNull();
    tap(100, 220);
    tap(105, 220);
    expect(stairs()).toBeUndefined();
    tap(220, 220);
    expect(stairs()?.[0]).toMatchObject({
      a: { x: 100, y: 220 },
      b: { x: 212, y: 220 },
    });
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it.each([
    false,
    true,
  ])("fits a tall plan to the full canvas with geometric padding (Properties open: %s)", (showProperties) => {
    const plan = {
      ...createInitialPlan(),
      walls: [wall(0, 0, 0, 900, "tall")],
    };
    setupEditor({ tool: "select", plan });
    act(() => {
      const state = useApp.getState();
      state.setCanvasSize({ width: 320, height: 600 });
      if (showProperties) state.selectWall("tall");
    });
    expect(Boolean(screen.queryByRole("region", { name: "Properties" }))).toBe(
      showProperties,
    );
    fireEvent.click(screen.getByRole("button", { name: "Fit plan in view" }));

    const { scale, panY } = view();
    const { minY, maxY } = getPlanBounds(plan)!;
    expect(minY * scale + panY).toBeCloseTo(30);
    expect(maxY * scale + panY).toBeCloseTo(570);
  });

  it("fits a distant stair's full rotated footprint in the viewport", () => {
    const stair = {
      ...straightStair,
      a: { x: 1400, y: -300 },
      b: { x: 1720, y: 180 },
      width: 400,
    };
    setup({ plan: { ...enclosedPlan(), stairs: [stair] } });
    render(<CanvasControls />);
    act(() => useApp.getState().setCanvasSize({ width: 800, height: 600 }));
    fireEvent.click(screen.getByRole("button", { name: "Fit plan in view" }));
    const { scale, panX, panY } = view();
    for (const { x, y } of getStairFootprint(stair)) {
      expect(x * scale + panX).toBeGreaterThan(0);
      expect(y * scale + panY).toBeGreaterThan(0);
      expect(x * scale + panX).toBeLessThan(800);
      expect(y * scale + panY).toBeLessThan(600);
    }
  });

  it("selects, moves, rotates, resizes and reverses a stair through the editor", () => {
    setup({
      tool: "select",
      plan: { ...createInitialPlan(), stairs: [straightStair] },
    });
    render(<PropertiesPanel />);
    expect(screen.queryByRole("region", { name: "Properties" })).toBeNull();
    const symbol = () => canvas.querySelector('[data-stair-id="flight"]')!;
    const footprint = () =>
      symbol().querySelector("polygon")?.getAttribute("points");
    down(1, 160, 142);
    up(1, 160, 142);
    expect(screen.getByRole("region", { name: "Properties" })).toBeTruthy();
    expect(symbol().getAttribute("data-stair-selected")).toBe("true");
    expect(
      canvas.querySelectorAll('[data-layer="stair-endpoint-handles"] circle'),
    ).toHaveLength(2);

    down(1, 160, 142);
    move(1, 200, 202);
    expect(footprint()).toBe("120,140 320,140 320,220 120,220");
    expect(loadPersistedHistory()?.present.stairs).toEqual([straightStair]);
    up(1, 200, 202);
    expect(stairs()?.[0]).toMatchObject({
      a: { x: 120, y: 180 },
      b: { x: 320, y: 180 },
    });
    expect(loadPersistedHistory()?.past).toHaveLength(1);

    down(1, 320, 180);
    up(1, 320, 180);
    move(1, 120, 420, { pointerType: "mouse", buttons: 0 });
    expect(stairs()?.[0].b).toEqual({ x: 320, y: 180 });
    expect(canvas.querySelector("[data-stair-draft]")).toBeNull();
    expect(loadPersistedHistory()?.past).toHaveLength(1);

    down(1, 320, 180);
    move(1, 120, 420);
    expect(footprint()).toBe("160,180 160,430 80,430 80,180");
    expect(stairs()?.[0].b).toEqual({ x: 320, y: 180 });
    up(1, 120, 420);
    expect(stairs()?.[0].b).toEqual({ x: 120, y: 430 });

    expect(stairTreadDepth(stairs()![0])).toBe(25);

    down(1, 120, 430);
    move(1, 120, 180);
    up(1, 120, 180);
    expect(stairs()?.[0].b).toEqual({ x: 120, y: 430 });
    expect(loadPersistedHistory()?.past).toHaveLength(2);

    const changeProperty = (name: string, value: string) => {
      const input = screen.getByRole("spinbutton", { name });
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key: "Enter" });
    };
    changeProperty("Flight width", "120");
    changeProperty("Run length", "300");
    changeProperty("Flight tread count", "6");
    changeProperty("Flight tread count", "6.5");
    expect(
      symbol().querySelectorAll('[data-stair-part="treads"] polyline'),
    ).toHaveLength(5);
    const arrowTail = () =>
      symbol()
        .querySelector('[data-stair-part="direction"] circle')
        ?.getAttribute("cy");
    expect(arrowTail()).toBe("200");
    const beforeReverse = footprint();
    const reverse = screen.getByRole("button", { name: "Reverse direction" });
    expect(reverse.textContent).toBe("");
    expect(reverse.getAttribute("title")).toBe("Reverse direction");
    fireEvent.click(reverse);
    expect(footprint()).toBe(beforeReverse);
    expect(arrowTail()).toBe("460");
    expect(stairs()?.[0]).toEqual({
      ...straightStair,
      a: { x: 120, y: 180 },
      b: { x: 120, y: 480 },
      width: 120,
      treadCount: 6,
      upTo: "a",
    });
    expect(loadPersistedHistory()?.past).toHaveLength(6);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(arrowTail()).toBe("200");
    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
    expect(arrowTail()).toBe("460");
    down(1, 470, 200);
    up(1, 470, 200);
    expect(screen.queryByRole("region", { name: "Properties" })).toBeNull();
  });

  it("updates the depth and treads after applying a straight flight's count", () => {
    setupEditor({
      tool: "select",
      plan: { ...createInitialPlan(), stairs: [straightStair] },
    });
    down(1, 180, 120);
    up(1, 180, 120);
    const input = screen.getByRole("spinbutton", {
      name: "Flight tread count",
    });
    expect(stairDepthReadout()).toBe("25 cm");
    fireEvent.change(input, { target: { value: "10" } });
    expect(stairDepthReadout()).toBe("25 cm");
    expect(
      canvas.querySelectorAll('[data-stair-part="treads"] polyline'),
    ).toHaveLength(7);
    expect(stairs()?.[0].treadCount).toBe(8);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(stairDepthReadout()).toBe("25 cm");
    expect(
      canvas.querySelectorAll('[data-stair-part="treads"] polyline'),
    ).toHaveLength(7);
    fireEvent.change(input, { target: { value: "10" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(stairDepthReadout()).toBe("20 cm");
    expect(
      canvas.querySelectorAll('[data-stair-part="treads"] polyline'),
    ).toHaveLength(9);
    expect(stairs()?.[0]).toEqual({ ...straightStair, treadCount: 10 });
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("clamps a typed landing depth to the stair width and accepts a larger depth", () => {
    const stair: Staircase = {
      ...straightStair,
      after: [
        {
          treadCount: 6,
          landing: { turn: 180, side: 1, depth: 100, offset: 120 },
        },
      ],
    };
    setupEditor({
      tool: "select",
      plan: { ...createInitialPlan(), stairs: [stair] },
    });
    down(1, 320, 180);
    up(1, 320, 180);
    fireEvent.change(screen.getByRole("combobox", { name: "Flight" }), {
      target: { value: "b-0" },
    });
    const field = screen.getByRole<HTMLInputElement>("spinbutton", {
      name: "Landing depth",
    });
    fireEvent.change(field, { target: { value: "60" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(stairs()?.[0].after?.[0].landing).toMatchObject({ depth: 80 });
    expect(field.value).toBe("80");
    expect(loadPersistedHistory()?.past).toHaveLength(1);

    fireEvent.change(field, { target: { value: "140" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(stairs()?.[0].after?.[0].landing).toMatchObject({ depth: 140 });
    expect(loadPersistedHistory()?.past).toHaveLength(2);
  });

  it("keeps an off-grid square landing on drag release", () => {
    const stair: Staircase = {
      ...straightStair,
      width: 90,
      after: [{ treadCount: 6, landing: { turn: 90, side: 1, depth: 105 } }],
    };
    setupEditor({
      tool: "select",
      plan: { ...createInitialPlan(), stairs: [stair] },
    });
    down(1, 320, 120);
    up(1, 320, 120);

    const join = () =>
      stairHandleCenter(
        canvas.querySelector('rect[data-stair-handle="join"]')!,
      );
    expect(join()).toEqual({ x: 340, y: 120 });
    down(1, 340, 120);
    move(1, 320, 120);
    expect(join()).toEqual({ x: 325, y: 120 });
    move(1, 300, 120);
    expect(join()).toEqual({ x: 325, y: 120 });
    up(1, 300, 120);
    expect(join()).toEqual({ x: 325, y: 120 });
    expect(stairs()?.[0].after?.[0].landing).toMatchObject({ depth: 90 });
    expect(screen.queryByRole("status")).toBeNull();
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("resizes a diagonal stair to one tread in Properties", () => {
    const stair = { ...straightStair, b: { x: 200, y: 280 } };
    setup({
      tool: "select",
      plan: { ...createInitialPlan(), stairs: [stair] },
    });
    render(<PropertiesPanel />);
    down(1, 140, 200);
    up(1, 140, 200);

    const input = screen.getByRole("spinbutton", {
      name: "Run length",
    }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "1" } });
    fireEvent.keyDown(input, { key: "Enter" });

    const resized = stairs()![0];
    expect(getStairRun(resized)).toBeCloseTo(25, 12);
    expect(resized.a).toEqual(stair.a);
    expect(resized.treadCount).toBe(1);
    expect(input.value).toBe("25");
    expect(loadPersistedHistory()?.present.stairs).toEqual([resized]);
  });

  it("combines stairs with walls and outlines in marquee, additive drag, nudge and deletion", () => {
    const connected: Staircase = {
      ...straightStair,
      after: [{ treadCount: 6, landing: { turn: 90, side: -1, depth: 80 } }],
    };
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [wall(60, 300, 320, 300, "wall")],
      stairs: [connected],
      outdoorOutlines: [
        {
          id: "path",
          points: [
            { x: 100, y: 200 },
            { x: 260, y: 200 },
          ],
          closed: false,
        },
      ],
    };
    setup({ tool: "select", plan });
    render(<PropertiesPanel />);
    down(1, 160, 140);
    up(1, 160, 140);
    down(1, 180, 300, { shiftKey: true });
    up(1, 180, 300);
    expect(useApp.getState().selectedWalls).toEqual(new Set(["wall"]));
    expect(useApp.getState().selectedStairs).toEqual(new Set(["flight"]));
    expect(
      screen.queryByRole("spinbutton", { name: "Flight width" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reverse direction" }),
    ).toBeNull();
    // Marquee crosses only the edge of the footprint, away from the centerline.
    down(1, 40, 350);
    move(1, 180, 145);
    up(1, 180, 145);
    expect(useApp.getState().selectedStairs).toEqual(new Set(["flight"]));
    expect(useApp.getState().selectedOutlines).toEqual(new Set(["path"]));
    expect(useApp.getState().selectedWalls).toEqual(new Set(["wall"]));
    expect(
      canvas.querySelector('[data-layer="stair-endpoint-handles"]'),
    ).toBeNull();
    down(1, 160, 140);
    move(1, 200, 160);
    up(1, 200, 160);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    const moved = useApp.getState().plan;
    expect(moved.stairs?.[0]).toEqual({
      ...connected,
      a: { x: 140, y: 140 },
      b: { x: 340, y: 140 },
    });
    expect(moved.walls[0].a).toEqual({ x: 120, y: 320 });
    expect(moved.outdoorOutlines?.[0].points[0]).toEqual({ x: 160, y: 220 });
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(stairs()).toEqual([]);
    expect(walls()).toEqual([]);
    expect(useApp.getState().plan.outdoorOutlines).toEqual([]);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(stairs()).toEqual(moved.stairs);
    expect(walls()).toEqual(moved.walls);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
    expect(stairs()).toEqual([]);
  });

  it.each([
    "mouse",
    "touch",
  ])("creates and edits outlines with %s beside a house", (pointerType) => {
    const plan = enclosedPlan();
    setupEditor({ plan });
    const button = (name: string) => screen.getByRole("button", { name });
    const tap = (x: number, y: number) => {
      down(1, x, y, { pointerType });
      up(1, x, y, pointerType);
    };
    const outlines = () => useApp.getState().plan.outdoorOutlines;
    const renderedLinework = () =>
      canvas.querySelector('[data-layer="outlines"]')!;
    const roomText = canvas.querySelector('[data-layer="rooms"]')?.textContent;
    expect(roomText).toBeTruthy();

    fireEvent.click(openToolMenu("Structure", "Outline"));
    tap(137, 304);
    tap(140, 460);
    tap(280, 460);
    tap(283, 304);
    expect(outlines()).toBeUndefined();
    if (pointerType === "touch") fireEvent.click(button("Outline"));
    else fireEvent.keyDown(window, { key: "Escape" });
    expect(button("Outline").getAttribute("aria-pressed")).toBe("true");
    const open = outlines()?.[0];
    expect(open).toMatchObject({
      closed: false,
      points: [
        { x: 140, y: 300 },
        { x: 140, y: 460 },
        { x: 280, y: 460 },
        { x: 280, y: 300 },
      ],
    });
    expect(
      renderedLinework().querySelector("polyline")?.getAttribute("points"),
    ).toBe("140,300 140,460 280,460 280,300");
    expect(canvas.querySelector('[data-layer="rooms"]')?.textContent).toBe(
      roomText,
    );
    expect(walls()).toBe(plan.walls);

    tap(520, 360);
    tap(1100, 360);
    tap(1100, 680);
    move(1, 522, 359, { pointerType, buttons: 0 });
    if (pointerType === "mouse") {
      const guide = canvas.querySelector('[data-layer="outline-draft"] line');
      expect(guide?.getAttribute("stroke-dasharray")).toBe("6 4");
      expect(guide?.getAttribute("x2")).toBe("520");
      expect(guide?.getAttribute("y2")).toBe("360");
    }
    tap(522, 359);
    expect(button("Outline").getAttribute("aria-pressed")).toBe("true");
    const closed = outlines()?.[1];
    expect(closed).toMatchObject({ closed: true });
    expect(
      renderedLinework().querySelector("polygon")?.getAttribute("points"),
    ).toBe("520,360 1100,360 1100,680");
    fireEvent.click(button("Undo"));
    expect(outlines()).toEqual([open]);
    fireEvent.click(button("Redo"));
    expect(outlines()).toEqual([open, closed]);

    fireEvent.click(button("Select"));
    tap(210, 460);
    expect(
      canvas.querySelectorAll('[data-layer="outline-point-handles"] circle'),
    ).toHaveLength(4);

    down(1, 140, 460, { pointerType });
    move(1, 160, 500, { pointerType });
    expect(
      renderedLinework().querySelector("polyline")?.getAttribute("points"),
    ).toBe("140,300 160,500 280,460 280,300");
    cancel(1, 160, 500);
    expect(outlines()?.[0]).toEqual(open);
    expect(
      renderedLinework().querySelector("polyline")?.getAttribute("points"),
    ).toBe("140,300 140,460 280,460 280,300");

    down(1, 140, 460, { pointerType });
    move(1, 160, 500, { pointerType });
    up(1, 160, 500, pointerType);
    const edited = outlines()?.[0];
    expect(edited?.points[1]).toEqual({ x: 160, y: 500 });
    fireEvent.click(button("Undo"));
    expect(outlines()?.[0]).toEqual(open);
    fireEvent.click(button("Redo"));
    expect(outlines()?.[0]).toEqual(edited);

    const finished = useApp.getState().plan;
    expect(loadPersistedHistory()?.present.outdoorOutlines).toEqual(outlines());
    expect(parsePlan(serializePlan(finished)).outdoorOutlines).toEqual(
      outlines(),
    );
    expect(detectRooms(finished.walls)).toEqual(detectRooms(plan.walls));
    expect(getPlanBounds(finished)).toEqual({
      minX: -5,
      minY: -5,
      maxX: 1101.5,
      maxY: 681.5,
    });

    tap(210, 483);
    fireEvent.click(button("Remove"));
    expect(outlines()).toEqual([closed]);

    act(() => useApp.getState().setCanvasSize({ width: 800, height: 600 }));
    fireEvent.click(button("Fit plan in view"));
    const { scale, panX, panY } = view();
    expect(panX + 1101.5 * scale).toBeLessThan(800);
    expect(panY + 681.5 * scale).toBeLessThan(600);
  });

  it.each([
    "mouse",
    "touch",
  ])("distinguishes closing from nearby placement at low zoom with %s", (pointerType) => {
    setup({ tool: "outline" });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.2 })),
    );
    const tap = (x: number, y: number) => {
      down(1, x, y, { pointerType });
      up(1, x, y, pointerType);
    };

    tap(20, 20);
    tap(60, 20);
    tap(60, 60);
    const start = canvas.querySelector(
      '[data-layer="outline-draft"] [data-layer="outline-point-handles"] circle',
    );
    expect(start?.getAttribute("fill")).toBe("var(--sp-accent)");
    const startRadius =
      Number(start?.getAttribute("r")) +
      Number(start?.getAttribute("stroke-width")) / 2;
    expect(startRadius * view().scale).toBeCloseTo(2);

    tap(23, 20);
    if (pointerType === "mouse") {
      move(1, 20, 28, { pointerType, buttons: 0 });
      const guide = canvas.querySelector('[data-layer="outline-draft"] line');
      expect(guide?.getAttribute("y2")).toBe("140");
    }
    tap(20, 28);
    expect(useApp.getState().plan.outdoorOutlines).toBeUndefined();
    expect(
      canvas
        .querySelector('[data-layer="outline-draft"] polyline')
        ?.getAttribute("points"),
    ).toBe("100,100 300,100 300,300 120,100 100,140");

    tap(21, 21);
    expect(
      canvas
        .querySelector('[data-layer="outlines"] polygon')
        ?.getAttribute("points"),
    ).toBe("100,100 300,100 300,300 120,100 100,140");
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("offers a touch action to close a valid outline at low zoom", () => {
    setupEditor({ tool: "outline" });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.2 })),
    );
    const tap = (x: number, y: number) => {
      down(1, x, y);
      up(1, x, y);
    };
    const close = { name: "Close outline" };

    tap(20, 20);
    tap(60, 20);
    expect(screen.queryByRole("button", close)).toBeNull();
    tap(60, 60);
    fireEvent.click(screen.getByRole("button", close));

    expect(useApp.getState().plan.outdoorOutlines).toMatchObject([
      {
        closed: true,
        points: [
          { x: 100, y: 100 },
          { x: 300, y: 100 },
          { x: 300, y: 300 },
        ],
      },
    ]);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    expect(screen.queryByRole("button", close)).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Outline" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("reveals a covered outline in place when the wall moves away", () => {
    const plan = enclosedPlan();
    plan.walls[2] = { ...plan.walls[2], thickness: 30 };
    setup({ tool: "outline", plan });
    const tap = (x: number, y: number) => {
      down(1, x, y);
      up(1, x, y);
    };
    const finish = () => fireEvent.keyDown(window, { key: "Escape" });

    tap(137, 318);
    tap(283, 318);
    finish();
    tap(137, 304);
    tap(283, 304);
    finish();
    const [beside, covered] = useApp.getState().plan.outdoorOutlines!;
    expect(beside.points).toEqual([
      { x: 140, y: 320 },
      { x: 280, y: 320 },
    ]);
    expect(covered.points).toEqual([
      { x: 140, y: 300 },
      { x: 280, y: 300 },
    ]);
    const wallsLayer = canvas.querySelector('[data-layer="walls"]');
    expect(wallsLayer?.previousElementSibling?.getAttribute("data-layer")).toBe(
      "outlines",
    );
    const exportMarkup = buildExportSvg(useApp.getState().plan).markup;
    expect(exportMarkup.indexOf('data-layer="outlines"')).toBeLessThan(
      exportMarkup.indexOf('data-layer="walls"'),
    );
    expect(walls()).toEqual(plan.walls);

    act(() => useApp.getState().setTool("select"));
    tap(210, 320);
    expect(useApp.getState().selectedOutlines).toEqual(new Set([beside.id]));
    down(1, 140, 320);
    move(1, 159, 338);
    up(1, 159, 338);
    expect(useApp.getState().plan.outdoorOutlines?.[0].points[0]).toEqual({
      x: 160,
      y: 340,
    });

    tap(210, 300);
    expect(useApp.getState().selectedOutlines.size).toBe(0);
    expect(useApp.getState().selectedWalls).toEqual(
      new Set([plan.walls[2].id]),
    );

    down(1, 210, 300);
    move(1, 210, 380);
    up(1, 210, 380);
    const movedWall = walls().find(({ id }) => id === plan.walls[2].id);
    expect(movedWall?.a.y).toBe(380);
    expect(movedWall?.b.y).toBe(380);
    expect(useApp.getState().plan.outdoorOutlines?.[1]).toEqual(covered);
    expect(loadPersistedHistory()?.present.outdoorOutlines?.[1]).toEqual(
      covered,
    );

    tap(210, 300);
    expect(useApp.getState().selectedOutlines).toEqual(new Set([covered.id]));
    expect(useApp.getState().selectedWalls.size).toBe(0);
  });

  it.each([
    "wall",
    "opening",
  ])("drags an outline highlighted over a %s in the shared selection layer", (cover) => {
    const outline = {
      id: "terrace",
      closed: false,
      points: [
        { x: 140, y: 100 },
        { x: 280, y: 100 },
        { x: 280, y: 240 },
      ],
    };
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [{ ...wall(0, 100, 440, 100, "wall"), thickness: 30 }],
      items:
        cover === "opening"
          ? [
              {
                id: "window",
                type: "window",
                thickness: 24,
                wallAttach: { wallId: "wall", offset: 175, length: 70 },
                props: {},
              },
            ]
          : [],
      outdoorOutlines: [outline],
    };
    setup({ tool: "select", plan });
    const tap = (x: number, y: number) => {
      down(1, x, y);
      up(1, x, y);
    };
    const highlight = () =>
      canvas.querySelector(
        '[data-layer="selection"] [data-selected-outline-id="terrace"]',
      );
    expect(highlight()).toBeNull();

    tap(280, 180);
    const layers = [...canvas.querySelectorAll("svg > g > [data-layer]")];
    const selectionIndex = layers.indexOf(
      canvas.querySelector('[data-layer="selection"]')!,
    );
    for (const layer of ["walls", "items"]) {
      expect(selectionIndex).toBeGreaterThan(
        layers.indexOf(canvas.querySelector(`[data-layer="${layer}"]`)!),
      );
    }
    expect(highlight()?.getAttribute("points")).toBe("140,100 280,100 280,240");
    expect(highlight()?.getAttribute("stroke")).toBe("var(--sp-accent)");

    tap(350, 110);
    expect(useApp.getState().selectedWalls).toEqual(new Set(["wall"]));
    expect(highlight()).toBeNull();

    tap(280, 180);
    down(1, 210, 100);
    move(1, 250, 140);
    expect(highlight()?.getAttribute("points")).toBe("180,140 320,140 320,280");
    up(1, 250, 140);

    expect(useApp.getState().selectedOutlines).toEqual(new Set([outline.id]));
    expect(useApp.getState().plan.outdoorOutlines?.[0].points).toEqual([
      { x: 180, y: 140 },
      { x: 320, y: 140 },
      { x: 320, y: 280 },
    ]);
    expect(walls()).toEqual(plan.walls);
    expect(useApp.getState().plan.items).toEqual(plan.items);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("picks the highlighted stroke where it overlaps another outline", () => {
    const selected = {
      id: "terrace",
      closed: false,
      points: [
        { x: 100, y: 100 },
        { x: 300, y: 100 },
        { x: 300, y: 320 },
      ],
    };
    const later = {
      id: "path",
      closed: false,
      points: [
        { x: 150, y: 100 },
        { x: 260, y: 100 },
      ],
    };
    setup({
      tool: "select",
      plan: { ...createInitialPlan(), outdoorOutlines: [selected, later] },
    });
    down(1, 300, 200);
    up(1, 300, 200);
    expect(useApp.getState().selectedOutlines).toEqual(new Set([selected.id]));

    down(1, 200, 100);
    move(1, 240, 160);
    up(1, 240, 160);

    expect(useApp.getState().plan.outdoorOutlines).toEqual([
      {
        ...selected,
        points: [
          { x: 140, y: 160 },
          { x: 340, y: 160 },
          { x: 340, y: 380 },
        ],
      },
      later,
    ]);
  });

  it.each([
    { offset: 5, movesOutline: false },
    { offset: 8, movesOutline: true },
  ])("drags the painted target $offset cm from a wall junction", ({
    offset,
    movesOutline,
  }) => {
    const outline = {
      id: "terrace",
      closed: false,
      points: [
        { x: 60, y: 100 },
        { x: 300, y: 100 },
        { x: 300, y: 240 },
      ],
    };
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [
        { ...wall(100, 100, 440, 100, "horizontal"), thickness: 30 },
        { ...wall(100, 100, 100, 440, "vertical"), thickness: 30 },
      ],
      outdoorOutlines: [outline],
    };
    setup({ tool: "select", plan });
    down(1, 300, 180, { pointerType: "mouse" });
    up(1, 300, 180, "mouse");
    expect(useApp.getState().selectedOutlines).toEqual(new Set([outline.id]));

    down(1, 100 + offset, 100, { pointerType: "mouse" });
    move(1, 140 + offset, 140, { pointerType: "mouse" });
    up(1, 140 + offset, 140, "mouse");

    if (movesOutline) {
      expect(walls()).toEqual(plan.walls);
      expect(useApp.getState().plan.outdoorOutlines?.[0].points).toEqual([
        { x: 100, y: 140 },
        { x: 340, y: 140 },
        { x: 340, y: 280 },
      ]);
    } else {
      expect(walls().map(({ a }) => a)).toEqual([
        { x: 140, y: 140 },
        { x: 140, y: 140 },
      ]);
      expect(useApp.getState().plan.outdoorOutlines).toEqual([outline]);
    }
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("selects the exposed part of an outline within touch reach at low zoom", () => {
    const outline = {
      id: "path",
      closed: false,
      points: [
        { x: 100, y: 100 },
        { x: 200, y: 200 },
      ],
    };
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [{ ...wall(0, 100, 440, 100, "wall"), thickness: 30 }],
      outdoorOutlines: [outline],
    };
    setup({ tool: "select", plan });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.2 })),
    );

    down(1, 20, 25);
    up(1, 20, 25);

    expect(useApp.getState().selectedOutlines).toEqual(new Set([outline.id]));
    expect(useApp.getState().selectedWalls.size).toBe(0);
    expect(loadPersistedHistory()?.past ?? []).toHaveLength(0);
  });

  it("touch-drags the exposed stroke along a wall face at low zoom", () => {
    const outline = {
      id: "path",
      closed: false,
      points: [
        { x: 140, y: 120 },
        { x: 300, y: 120 },
      ],
    };
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [{ ...wall(0, 100, 440, 100, "wall"), thickness: 40 }],
      outdoorOutlines: [outline],
    };
    setup({ tool: "select", plan });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.2 })),
    );

    down(1, 44, 25);
    move(1, 44, 33);
    up(1, 44, 33);

    expect(walls()).toEqual(plan.walls);
    expect(useApp.getState().selectedOutlines).toEqual(new Set([outline.id]));
    expect(useApp.getState().plan.outdoorOutlines?.[0].points).toEqual([
      { x: 140, y: 160 },
      { x: 300, y: 160 },
    ]);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("touch-drags a partly exposed round outline end at low zoom", () => {
    const outline = {
      id: "path",
      closed: false,
      points: [
        { x: 140, y: 120 },
        { x: 300, y: 120 },
      ],
    };
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [{ ...wall(0, 100, 440, 100, "wall"), thickness: 42 }],
      outdoorOutlines: [outline],
    };
    setup({ tool: "select", plan });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.2 })),
    );

    down(1, 62, 25);
    move(1, 62, 33);
    up(1, 62, 33);

    expect(walls()).toEqual(plan.walls);
    expect(useApp.getState().selectedOutlines).toEqual(new Set([outline.id]));
    expect(useApp.getState().plan.outdoorOutlines?.[0].points).toEqual([
      { x: 140, y: 160 },
      { x: 300, y: 160 },
    ]);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it.each([
    { pointerType: "mouse", closed: false },
    { pointerType: "touch", closed: true },
  ])("moves a whole outline with $pointerType and records one history entry", ({
    pointerType,
    closed,
  }) => {
    const outline = {
      id: "terrace",
      closed,
      points: [
        { x: 100.5, y: 100.5 },
        { x: 300.5, y: 100.5 },
        { x: 300.5, y: 260.5 },
      ],
    };
    const plan = {
      ...createInitialPlan(),
      walls: [wall(0, 100, 440, 100, "wall")],
      outdoorOutlines: [outline],
    };
    setup({ tool: "select", plan });
    render(<CanvasControls />);
    const line = () => canvas.querySelector('[data-outline-id="terrace"]');
    const button = (name: string) => screen.getByRole("button", { name });
    // Touch grabs the polygon's closing edge. Mouse uses the exposed vertical edge.
    const x = closed ? 200 : 300;
    const y = 180;
    down(1, x, y, { pointerType });
    up(1, x, y, pointerType);
    expect(useApp.getState().selectedOutlines).toEqual(new Set([outline.id]));
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    down(1, x, y, { pointerType });
    move(1, x + 15, y + 23, { pointerType });
    expect(line()?.getAttribute("points")).toBe(
      "120.5,120.5 320.5,120.5 320.5,280.5",
    );
    expect(loadPersistedHistory()?.present.outdoorOutlines).toEqual([outline]);
    expect(loadPersistedHistory()?.past).toHaveLength(0);
    move(1, x + 33, y + 43, { pointerType });
    const translated = {
      ...outline,
      points: [
        { x: 140.5, y: 140.5 },
        { x: 340.5, y: 140.5 },
        { x: 340.5, y: 300.5 },
      ],
    };
    expect(line()?.getAttribute("points")).toBe(
      "140.5,140.5 340.5,140.5 340.5,300.5",
    );
    expect(
      canvas
        .querySelector('[data-layer="outline-point-handles"] circle')
        ?.getAttribute("cx"),
    ).toBe("140.5");
    up(1, x + 33, y + 43, pointerType);
    expect(useApp.getState().plan.outdoorOutlines).toEqual([translated]);
    expect(walls()).toEqual(plan.walls);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    expect(loadPersistedHistory()?.present.outdoorOutlines).toEqual([
      translated,
    ]);

    fireEvent.click(button("Undo"));
    expect(useApp.getState().plan.outdoorOutlines).toEqual([outline]);
    fireEvent.click(button("Redo"));
    expect(useApp.getState().plan.outdoorOutlines).toEqual([translated]);
  });

  it("selects and translates from the same press and honors Alt for unsnapped displacement", () => {
    const outline = {
      id: "path",
      closed: false,
      points: [
        { x: 100, y: 100 },
        { x: 300, y: 100 },
      ],
    };
    setup({
      tool: "select",
      plan: { ...createInitialPlan(), outdoorOutlines: [outline] },
    });
    down(1, 200, 100, { pointerType: "mouse" });
    move(1, 207, 102, { pointerType: "mouse" });
    up(1, 207, 102, "mouse");
    expect(useApp.getState().plan.outdoorOutlines).toEqual([outline]);
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(useApp.getState().selectedOutlines.size).toBe(0);
    down(1, 200, 100, { pointerType: "mouse", altKey: true });
    move(1, 207, 102, { pointerType: "mouse" });
    up(1, 207, 102, "mouse");
    expect(useApp.getState().selectedOutlines).toEqual(new Set([outline.id]));
    expect(useApp.getState().plan.outdoorOutlines?.[0].points).toEqual([
      { x: 107, y: 102 },
      { x: 307, y: 102 },
    ]);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it.each([
    "Escape",
    "pointercancel",
    "pinch",
    "Fit",
  ])("abandons outline translation on %s without committing", (reason) => {
    const outline = {
      id: "path",
      closed: false,
      points: [
        { x: 100, y: 100 },
        { x: 500, y: 100 },
      ],
    };
    setup({
      tool: "select",
      plan: { ...createInitialPlan(), outdoorOutlines: [outline] },
    });
    const points = () =>
      canvas.querySelector('[data-outline-id="path"]')?.getAttribute("points");
    down(1, 300, 100);
    move(1, 340, 140);
    expect(points()).toBe("140,140 540,140");

    if (reason === "Escape") {
      fireEvent.keyDown(window, { key: "Escape" });
    } else if (reason === "pointercancel") {
      cancel(1, 340, 140);
    } else if (reason === "pinch") {
      down(2, 700, 500);
      move(2, 740, 540);
      up(2, 740, 540);
      expect(view()).not.toEqual(DEFAULT_VIEW);
    } else {
      render(<CanvasControls />);
      act(() => useApp.getState().setCanvasSize({ width: 800, height: 600 }));
      fireEvent.click(screen.getByRole("button", { name: "Fit plan in view" }));
      expect(view()).not.toEqual(DEFAULT_VIEW);
    }
    expect(points()).toBe("100,100 500,100");
    if (reason !== "pointercancel") up(1, 340, 140);
    expect(useApp.getState().plan.outdoorOutlines).toEqual([outline]);
    expect(loadPersistedHistory()?.past).toHaveLength(0);
  });

  it.each([
    { key: "h", doorSelected: false },
    { key: "s", doorSelected: false },
    { key: "h", doorSelected: true },
    { key: "s", doorSelected: true },
  ])("ignores $key during an outline drag (door selected: $doorSelected)", ({
    key,
    doorSelected,
  }) => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [wall(0, 100, 600, 100, "wall")],
      items: [
        {
          id: "door",
          type: "door",
          thickness: 12,
          wallAttach: { wallId: "wall", offset: 120, length: 80 },
          props: { hingeEdge: "start", swingSide: "outside" },
        },
      ],
      outdoorOutlines: [
        {
          id: "path",
          closed: false,
          points: [
            { x: 100, y: 300 },
            { x: 500, y: 300 },
          ],
        },
      ],
    };
    setup({ tool: "select", plan });
    if (doorSelected) {
      down(1, 160, 100);
      up(1, 160, 100);
    }
    down(1, 300, 300, { pointerType: "mouse", shiftKey: doorSelected });
    move(1, 340, 340, { pointerType: "mouse" });
    const live = useApp.getState();
    expect(live.selectedItems.has("door")).toBe(doorSelected);
    expect(live.plan.outdoorOutlines?.[0].points[0]).toEqual({
      x: 140,
      y: 340,
    });

    fireEvent.keyDown(window, { key });
    expect(useApp.getState().plan.items).toEqual(plan.items);
    fireEvent.keyDown(window, { key: "Escape" });
    up(1, 340, 340, "mouse");
    expect(useApp.getState().plan.outdoorOutlines).toEqual(
      plan.outdoorOutlines,
    );
    const persisted = loadPersistedHistory();
    expect(persisted?.present.outdoorOutlines).toEqual(plan.outdoorOutlines);
    expect(persisted?.present.items).toEqual(plan.items);
    expect(persisted?.past).toHaveLength(0);
  });

  it("fits the original outline bounds after canceling a translated preview", () => {
    const outline = {
      id: "path",
      closed: false,
      points: [
        { x: 100, y: 100 },
        { x: 500, y: 100 },
      ],
    };
    setup({
      tool: "select",
      plan: { ...createInitialPlan(), outdoorOutlines: [outline] },
    });
    render(<CanvasControls />);
    act(() => useApp.getState().setCanvasSize({ width: 400, height: 300 }));
    const clickFit = () =>
      fireEvent.click(screen.getByRole("button", { name: "Fit plan in view" }));
    clickFit();
    const expected = view();
    act(() => useApp.getState().setView(() => DEFAULT_VIEW));

    down(1, 300, 100);
    move(1, 600, 100);
    expect(useApp.getState().plan.outdoorOutlines?.[0].points[0].x).toBe(400);
    clickFit();
    up(1, 600, 100);

    expect(useApp.getState().plan.outdoorOutlines).toEqual([outline]);
    expect(view()).toEqual(expected);
    expect(loadPersistedHistory()?.past).toHaveLength(0);
  });

  it.each([
    "segment",
    "vertex",
  ])("cancels a %s drag when Fit leaves the viewport unchanged", (target) => {
    const outline = {
      id: "path",
      closed: false,
      points: [
        { x: 100, y: 140 },
        { x: 200, y: 140 },
      ],
    };
    setup({
      tool: "select",
      plan: { ...enclosedPlan(), outdoorOutlines: [outline] },
    });
    render(<CanvasControls />);
    act(() => useApp.getState().setCanvasSize({ width: 800, height: 600 }));
    const clickFit = () =>
      fireEvent.click(screen.getByRole("button", { name: "Fit plan in view" }));
    clickFit();
    const expected = view();
    const segmentX = Math.round(expected.panX + 150 * expected.scale);
    const startY = Math.round(expected.panY + 140 * expected.scale);
    down(1, segmentX, startY);
    up(1, segmentX, startY);
    const startX =
      target === "segment"
        ? segmentX
        : Math.round(expected.panX + 100 * expected.scale);
    const renderedPoints = () =>
      canvas.querySelector('[data-outline-id="path"]')?.getAttribute("points");
    const originalPoints = renderedPoints();
    expect(originalPoints).toBe("100,140 200,140");
    down(1, startX, startY);
    move(1, startX + 80, startY + 80);
    expect(renderedPoints()).not.toBe(originalPoints);

    clickFit();
    expect(view()).toEqual(expected);
    expect(renderedPoints()).toBe(originalPoints);
    up(1, startX + 80, startY + 80);
    expect(useApp.getState().plan.outdoorOutlines).toEqual([outline]);
    expect(loadPersistedHistory()?.past).toHaveLength(0);
  });

  it.each([
    100, 40,
  ])("translates a selected %d cm segment at low zoom and keeps its handles editable", (length) => {
    const outline = {
      id: "path",
      closed: false,
      points: [
        { x: 100, y: 100 },
        { x: 100 + length, y: 100 },
      ],
    };
    setup({
      tool: "select",
      plan: { ...createInitialPlan(), outdoorOutlines: [outline] },
    });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.2 })),
    );
    const midpointX = 20 + length / 10;
    down(1, midpointX, 20);
    up(1, midpointX, 20);
    expect(useApp.getState().selectedOutlines.has(outline.id)).toBe(true);

    down(1, midpointX, 20);
    move(1, midpointX + 8, 32);
    up(1, midpointX + 8, 32);
    const points = () => useApp.getState().plan.outdoorOutlines?.[0].points;
    expect(points()).toEqual([
      { x: 140, y: 160 },
      { x: 140 + length, y: 160 },
    ]);

    down(1, 28, 32);
    move(1, 28, 44);
    up(1, 28, 44);
    expect(points()).toEqual([
      { x: 140, y: 220 },
      { x: 140 + length, y: 160 },
    ]);
  });

  it.each([
    {
      target: "stroke beside another vertex",
      vertexY: 140,
      x: 30,
      y: 20,
      vertex: null,
    },
    {
      target: "handle painted over the stroke",
      vertexY: 120,
      x: 30,
      y: 20,
      vertex: 3,
    },
    {
      target: "touch padding clear of the stroke",
      vertexY: 140,
      x: 80,
      y: 30,
      vertex: 2,
    },
  ])("touch-drags the $target of a folded outline at low zoom", ({
    vertexY,
    x,
    y,
    vertex,
  }) => {
    const outline = {
      id: "folded",
      closed: false,
      points: [
        { x: 100, y: 100 },
        { x: 200, y: 100 },
        { x: 400, y: 200 },
        { x: 140, y: vertexY },
        { x: 140, y: 300 },
      ],
    };
    setup({
      tool: "select",
      plan: { ...createInitialPlan(), outdoorOutlines: [outline] },
    });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.2 })),
    );
    down(1, 30, 20);
    up(1, 30, 20);
    expect(useApp.getState().selectedOutlines.has(outline.id)).toBe(true);

    down(1, x, y);
    move(1, x + 8, y + 12);
    up(1, x + 8, y + 12);

    expect(useApp.getState().plan.outdoorOutlines?.[0].points).toEqual(
      outline.points.map((point, index) =>
        vertex === null || index === vertex
          ? { x: point.x + 40, y: point.y + 60 }
          : point,
      ),
    );
  });

  it.each([
    { target: "stroke near a padded handle", x: 28, y: 30, vertex: false },
    {
      target: "painted handle over another stroke",
      x: 24,
      y: 20,
      vertex: true,
    },
  ])("touch-drags the $target when another outline is selected", ({
    x,
    y,
    vertex,
  }) => {
    const horizontal = {
      id: "horizontal",
      closed: false,
      points: [
        { x: 100, y: 100 },
        { x: 400, y: 100 },
      ],
    };
    const vertical = {
      id: "vertical",
      closed: false,
      points: vertex
        ? [
            { x: 120, y: 60 },
            { x: 120, y: 280 },
          ]
        : [
            { x: 140, y: 120 },
            { x: 140, y: 300 },
          ],
    };
    setup({
      tool: "select",
      plan: { ...createInitialPlan(), outdoorOutlines: [horizontal, vertical] },
    });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.2 })),
    );
    down(1, 50, 20);
    up(1, 50, 20);
    expect(useApp.getState().selectedOutlines).toEqual(
      new Set([horizontal.id]),
    );

    down(1, x, y);
    move(1, x + 8, y + 12);
    up(1, x + 8, y + 12);

    expect(useApp.getState().plan.outdoorOutlines).toEqual(
      vertex
        ? [
            {
              ...horizontal,
              points: [{ x: 140, y: 160 }, horizontal.points[1]],
            },
            vertical,
          ]
        : [
            horizontal,
            {
              ...vertical,
              points: [
                { x: 180, y: 180 },
                { x: 180, y: 360 },
              ],
            },
          ],
    );
    expect(useApp.getState().selectedOutlines).toEqual(
      new Set([vertex ? horizontal.id : vertical.id]),
    );
  });

  it.each([
    140, 103,
  ])("touch-drags the nearer stroke with a later outline at y=%d", (laterY) => {
    const first = {
      id: "first",
      closed: false,
      points: [
        { x: 100, y: 100 },
        { x: 400, y: 100 },
      ],
    };
    const later = {
      id: "later",
      closed: false,
      points: [
        { x: 100, y: laterY },
        { x: 400, y: laterY },
      ],
    };
    setup({
      tool: "select",
      plan: { ...createInitialPlan(), outdoorOutlines: [first, later] },
    });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.2 })),
    );

    down(1, 50, 20);
    move(1, 58, 32);
    up(1, 58, 32);

    expect(useApp.getState().plan.outdoorOutlines).toEqual([
      {
        ...first,
        points: [
          { x: 140, y: 160 },
          { x: 440, y: 160 },
        ],
      },
      later,
    ]);
    expect(useApp.getState().selectedOutlines).toEqual(new Set([first.id]));
  });

  it("nudges a selected outline with the same arrow steps as walls", () => {
    const outline = {
      id: "terrace",
      closed: false,
      points: [
        { x: 120, y: 200 },
        { x: 280, y: 200 },
        { x: 280, y: 320 },
      ],
    };
    setup({
      tool: "select",
      plan: { ...createInitialPlan(), outdoorOutlines: [outline] },
    });
    down(1, 200, 200);
    up(1, 200, 200);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
    expect(useApp.getState().plan.outdoorOutlines?.[0].points).toEqual([
      { x: 139, y: 400 },
      { x: 299, y: 400 },
      { x: 299, y: 520 },
    ]);
    expect(loadPersistedHistory()?.past).toHaveLength(3);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(useApp.getState().plan.outdoorOutlines?.[0].points[0]).toEqual({
      x: 140,
      y: 400,
    });
    expect(useApp.getState().selectedOutlines.has(outline.id)).toBe(true);
  });

  it("marquees a room's walls and nearby outlines and moves them as one selection", () => {
    const plan = enclosedPlan();
    plan.walls = plan.walls.map((w) =>
      wall(w.a.x + 80, w.a.y + 80, w.b.x + 80, w.b.y + 80, w.id),
    );
    const outlines = [
      {
        id: "terrace",
        closed: false,
        points: [
          { x: 140, y: 380 },
          { x: 140, y: 520 },
          { x: 260, y: 520 },
        ],
      },
      {
        id: "path",
        closed: true,
        points: [
          { x: 520, y: 400 },
          { x: 640, y: 400 },
          { x: 640, y: 540 },
        ],
      },
      {
        id: "outside",
        closed: false,
        points: [
          { x: 800, y: 400 },
          { x: 900, y: 400 },
        ],
      },
    ];
    plan.outdoorOutlines = outlines;
    setup({ tool: "select", plan });
    render(<CanvasControls />);
    render(<PropertiesPanel />);
    const selected = () => useApp.getState();
    const expectTranslation = (dx: number, dy: number) => {
      expect(walls()).toEqual(
        plan.walls.map((w) =>
          wall(w.a.x + dx, w.a.y + dy, w.b.x + dx, w.b.y + dy, w.id),
        ),
      );
      expect(selected().plan.outdoorOutlines).toEqual(
        outlines.map((outline) =>
          outline.id === "outside"
            ? outline
            : {
                ...outline,
                points: outline.points.map(({ x, y }) => ({
                  x: x + dx,
                  y: y + dy,
                })),
              },
        ),
      );
    };
    down(1, 30, 30, { pointerType: "mouse" });
    move(1, 700, 600, { pointerType: "mouse" });
    up(1, 700, 600, "mouse");
    expect(selected().selectedWalls).toEqual(
      new Set(plan.walls.map(({ id }) => id)),
    );
    expect(selected().selectedOutlines).toEqual(new Set(["terrace", "path"]));
    expect(
      canvas.querySelectorAll(
        '[data-layer="selection"] [data-selected-outline-id]',
      ),
    ).toHaveLength(2);
    expect(
      canvas.querySelector('[data-layer="outline-point-handles"]'),
    ).toBeNull();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expectTranslation(20, 0);
    down(1, 270, 80);
    move(1, 311, 105);
    up(1, 311, 105);
    expectTranslation(60, 20);
    down(1, 260, 540, { pointerType: "mouse" });
    move(1, 282, 579, { pointerType: "mouse" });
    up(1, 282, 579, "mouse");
    expectTranslation(80, 60);
    expect(loadPersistedHistory()?.past).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expectTranslation(60, 20);
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expectTranslation(80, 60);

    down(1, 320, 140);
    move(1, 340, 160);
    expectTranslation(100, 80);
    act(() => useApp.getState().setCanvasSize({ width: 800, height: 600 }));
    fireEvent.click(screen.getByRole("button", { name: "Fit plan in view" }));
    up(1, 340, 160);
    expectTranslation(80, 60);
    expect(loadPersistedHistory()?.past).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(selected().plan.walls).toEqual([]);
    expect(selected().plan.outdoorOutlines).toEqual([outlines[2]]);
  });

  it.each([
    true,
    false,
  ])("preserves additive wall and outline selection (wall first: %s)", (wallFirst) => {
    const plan = {
      ...createInitialPlan(),
      walls: [wall(60, 80, 400, 80, "wall")],
      outdoorOutlines: [
        {
          id: "path",
          closed: false,
          points: [
            { x: 100, y: 200 },
            { x: 300, y: 200 },
          ],
        },
      ],
    };
    setup({ tool: "select", plan });
    const first = wallFirst ? 80 : 200;
    const second = wallFirst ? 200 : 80;
    down(1, 200, first, { pointerType: "mouse" });
    up(1, 200, first, "mouse");
    down(1, 200, second, { pointerType: "mouse", shiftKey: true });
    up(1, 200, second, "mouse");
    expect(useApp.getState().selectedWalls).toEqual(new Set(["wall"]));
    expect(useApp.getState().selectedOutlines).toEqual(new Set(["path"]));
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(walls()[0].a.y).toBe(60);
    expect(useApp.getState().plan.outdoorOutlines?.[0].points[0].y).toBe(180);
  });

  it("moves an outline with a selected fixture along its wall, skipping blocked travel", () => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [wall(0, 100, 800, 100, "wall")],
      fixtures: [
        {
          id: "sink",
          type: "sink",
          wallAttach: { wallId: "wall", offset: 280, length: 60 },
          side: 1,
          depth: 60,
        },
      ],
      outdoorOutlines: [
        {
          id: "path",
          closed: false,
          points: [
            { x: 100, y: 240 },
            { x: 400, y: 240 },
          ],
        },
      ],
    };
    setup({ tool: "select", plan });
    down(1, 200, 240, { pointerType: "mouse" });
    up(1, 200, 240, "mouse");
    down(1, 310, 135, { pointerType: "mouse", shiftKey: true });
    move(1, 310, 195, { pointerType: "mouse" });
    up(1, 310, 195, "mouse");
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    down(1, 310, 135, { pointerType: "mouse" });
    move(1, 369, 175, { pointerType: "mouse" });
    up(1, 369, 175, "mouse");
    expect(
      useApp.getState().plan.fixtures?.filter(isWallFixture)[0].wallAttach
        .offset,
    ).toBe(340);
    expect(useApp.getState().plan.outdoorOutlines?.[0].points).toEqual([
      { x: 160, y: 240 },
      { x: 460, y: 240 },
    ]);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("moves the nearest outline vertex when the touch handles overlap at low zoom", () => {
    const outline = {
      id: "terrace",
      closed: false,
      points: [
        { x: 80, y: 100 },
        { x: 120, y: 100 },
        { x: 440, y: 100 },
      ],
    };
    const plan = {
      ...createInitialPlan(),
      outdoorOutlines: [
        outline,
        {
          id: "path",
          closed: false,
          points: [outline.points[1], { x: 120, y: 40 }],
        },
      ],
    };
    setup({ tool: "select", plan });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.25 })),
    );
    down(1, 60, 25);
    up(1, 60, 25);
    down(1, 30, 25);
    move(1, 30, 45);
    up(1, 30, 45);
    expect(
      useApp.getState().plan.outdoorOutlines?.map(({ points }) => points),
    ).toEqual([
      [outline.points[0], { x: 120, y: 180 }, outline.points[2]],
      plan.outdoorOutlines[1].points,
    ]);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it.each([
    { name: "Fit plan in view", withPreview: false },
    { name: "Fit plan in view", withPreview: true },
    { name: "Zoom in", withPreview: true },
  ])("abandons an outline vertex drag on $name (preview: $withPreview)", ({
    name,
    withPreview,
  }) => {
    const outline = {
      id: "path",
      closed: false,
      points: [
        { x: 100, y: 100 },
        { x: 500, y: 100 },
      ],
    };
    setup({
      tool: "select",
      plan: { ...createInitialPlan(), outdoorOutlines: [outline] },
    });
    render(<CanvasControls />);
    act(() => useApp.getState().setCanvasSize({ width: 800, height: 600 }));
    const points = () =>
      canvas
        .querySelector('[data-layer="outlines"] polyline')
        ?.getAttribute("points");
    down(1, 300, 100);
    up(1, 300, 100);
    down(1, 100, 100);
    if (withPreview) {
      move(1, 140, 140);
      expect(points()).toBe("140,140 500,100");
    }

    fireEvent.click(screen.getByRole("button", { name }));
    expect(view()).not.toEqual(DEFAULT_VIEW);
    expect(points()).toBe("100,100 500,100");
    up(1, withPreview ? 140 : 100, withPreview ? 140 : 100);
    expect(useApp.getState().plan.outdoorOutlines).toEqual([outline]);
    expect(useApp.getState().selectedOutlines).toEqual(new Set([outline.id]));
    expect(loadPersistedHistory()?.past).toHaveLength(0);
  });

  it("keeps placed draft points through a pinch and discards an incomplete outline on Escape", () => {
    setup({ tool: "outline" });
    down(1, 100, 100);
    up(1, 100, 100);
    down(1, 200, 200);
    down(2, 400, 200);
    move(1, 150, 200);
    up(2, 400, 200);
    up(1, 150, 200);
    expect(useApp.getState().outlineDraft).toEqual([{ x: 100, y: 100 }]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useApp.getState().outlineDraft).toHaveLength(0);
    expect(useApp.getState().plan.outdoorOutlines).toBeUndefined();
    expect(loadPersistedHistory()?.past).toHaveLength(0);
  });

  it("can cancel a wall drag after another contact switches the toolbar's units", () => {
    setup({ tool: "select", plan: cornerPlan() });
    render(<MeasurementSystemSwitch />);
    const original = walls();
    down(1, 200, 0);
    move(1, 240, 40);
    const preview = walls();
    expect(preview).not.toEqual(original);
    const imperial = screen.getByRole("button", { name: "Imperial" });
    fireEvent(imperial, pointerEvent("pointerdown", 2, 0, 0));
    fireEvent(imperial, pointerEvent("pointerup", 2, 0, 0));
    fireEvent.click(imperial);
    expect(walls()).toEqual(preview);
    cancel(1, 240, 40);
    expect(walls()).toEqual(original);
    expect(useApp.getState().plan.meta.measurementSystem).toBe("imperial");
    act(() => useApp.getState().undo());
    expect(walls()).toEqual(original);
    expect(useApp.getState().plan.meta.measurementSystem).toBe("metric");
  });

  it("uses the toolbar to label three areas of one room and the terrace independently", () => {
    setupEditor({ plan: enclosedPlan() });
    const rooms = detectRooms(walls());
    expect(rooms.map((room) => room.area)).toEqual([120000]);
    const labels = () => useApp.getState().plan.labels;
    const input = () => screen.getByRole("textbox", { name: "Label text" });
    const labelGraphics = () => [
      ...canvas.querySelectorAll('[data-layer="plan-labels"] text'),
    ];
    const selectTool = (name: string) =>
      fireEvent.click(screen.getByRole("button", { name }));
    // The test uses client positions, so the result also checks the inverse view transform.
    act(() =>
      useApp.getState().setView(() => ({ scale: 2, panX: 20, panY: 40 })),
    );
    const tap = (x: number, y: number, pointerType = "touch") => {
      down(1, x, y, { pointerType });
      up(1, x, y);
    };

    selectTool("Label");
    for (const [text, x, y] of [
      ["Kitchen", 100, 80],
      ["Dining", 220, 240],
      ["Living", 70, 180],
      ["Terrace & 茶室 <🌿>", 555.5, 330],
    ] as const) {
      tap(x * 2 + 20, y * 2 + 40);
      expect(document.activeElement).toBe(input());
      fireEvent.change(input(), { target: { value: text } });
      fireEvent.keyDown(input(), { key: "Enter" });
      expect(labels()?.at(-1)).toMatchObject({ text, position: { x, y } });
    }
    const original = labels();
    expect(
      original?.map(({ position }) => findRoomAt(rooms, position)?.area),
    ).toEqual([120000, 120000, 120000, undefined]);
    expect(labelGraphics().map((label) => label.textContent)).toEqual(
      original?.map((label) => label.text),
    );

    selectTool("Select");
    down(1, 1131, 700, { pointerType: "mouse" });
    move(1, 1171, 720);
    expect(
      labelGraphics().at(-1)?.parentElement?.getAttribute("transform"),
    ).toBe("translate(575.5 340)");
    expect(loadPersistedHistory()?.present.labels).toEqual(original);
    up(1, 1181, 730);
    expect(labels()?.at(-1)?.position).toEqual({ x: 580.5, y: 345 });
    selectTool("Undo");
    expect(labels()).toEqual(original);
    selectTool("Redo");
    expect(labels()?.at(-1)?.position).toEqual({ x: 580.5, y: 345 });

    tap(1181, 730);
    expect(screen.queryByRole("textbox", { name: "Label text" })).toBeNull();
    tap(1181, 730);
    expect(input()).toBe(document.activeElement);
    expect(labelGraphics()).toHaveLength(3);
    for (const key of ["Backspace", "ArrowLeft", "[", "h", "s"]) {
      expect(fireEvent.keyDown(input(), { key })).toBe(true);
    }
    expect(fireEvent.keyDown(input(), { key: "z", ctrlKey: true })).toBe(true);
    expect(labels()?.at(-1)?.text).toBe("Terrace & 茶室 <🌿>");
    fireEvent.change(input(), { target: { value: "Terrace & Patio <🌿>" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    const edited = labels();
    expect(edited?.at(-1)?.text).toBe("Terrace & Patio <🌿>");
    expect(loadPersistedHistory()?.present.labels).toEqual(edited);
    expect(parsePlan(serializePlan(useApp.getState().plan)).labels).toEqual(
      edited,
    );

    tap(1181, 730);
    fireEvent.change(input(), { target: { value: "" } });
    tap(1300, 800);
    expect(labelGraphics()).toHaveLength(3);
    selectTool("Undo");
    expect(labels()).toEqual(edited);
    tap(220, 200);
    fireEvent.keyDown(window, { key: "Delete" });
    expect(labelGraphics().map((label) => label.textContent)).toEqual([
      "Dining",
      "Living",
      "Terrace & Patio <🌿>",
    ]);
    expect(detectRooms(walls())).toEqual(rooms);
  });

  it("starts with an empty caret at the placement point and commits inline text on click-away", () => {
    setup({ tool: "label", plan: enclosedPlan() });
    act(() =>
      useApp.getState().setView(() => ({ ...DEFAULT_VIEW, scale: 0.25 })),
    );
    const graphic = () =>
      canvas.querySelector('[data-layer="plan-labels"] text');
    const draftGraphic = () => labelDraft()?.querySelector("text");
    const place = (x = 150) => {
      down(1, x, 100);
      up(1, x, 100);
      return screen.getByRole<HTMLInputElement>("textbox", {
        name: "Label text",
      });
    };
    const field = place();
    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 0]);
    expect(field.style.left).toBe("150px");
    expect(Number.parseFloat(field.style.top)).toBeCloseTo(93.525);
    expect(field.style.fontSize).toBe("7px");
    expect(field.style.fontWeight).toBe("600");
    expect(graphic()).toBeNull();
    fireEvent.change(field, { target: { value: "Terrace" } });
    expect(field.value).toBe("Terrace");
    expect(draftGraphic()?.textContent).toBe("Terrace");
    expect(draftGraphic()?.getAttribute("text-anchor")).toBe("start");
    expect(draftGraphic()?.parentElement?.getAttribute("transform")).toBe(
      "translate(600 400)",
    );
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    expect(useApp.getState().plan.labels).toBeUndefined();

    fireEvent.keyDown(field, { key: "Escape" });
    expect(graphic()).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Label text" })).toBeNull();
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    const placed = place();
    fireEvent.change(placed, { target: { value: "T" } });
    const draftPosition =
      draftGraphic()?.parentElement?.getAttribute("transform");
    fireEvent.change(placed, { target: { value: "Terrace  & 茶室" } });
    const draft = draftGraphic()?.outerHTML;
    expect(draftGraphic()?.parentElement?.getAttribute("transform")).toBe(
      draftPosition,
    );
    const draftView = view();
    fireEvent.keyDown(placed, { key: "Enter" });
    expect(graphic()?.outerHTML).toBe(draft);
    expect(graphic()?.parentElement?.getAttribute("transform")).toBe(
      draftPosition,
    );
    expect(view()).toEqual(draftView);
    act(() => useApp.getState().undo());

    fireEvent.change(place(), { target: { value: "Terrace" } });
    const next = place(250);
    expect(next.value).toBe("");
    expect(document.activeElement).toBe(next);
    expect(graphic()?.textContent).toBe("Terrace");
    expect(useApp.getState().plan.labels?.[0]).toMatchObject({
      position: { x: 600, y: 400 },
      text: "Terrace",
    });
    fireEvent.blur(next);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    expect(Number(graphic()?.getAttribute("font-size")) * view().scale).toBe(7);
    const anchor = graphic()?.parentElement?.getAttribute("transform");
    act(() =>
      useApp.getState().setView(() => ({ scale: 2, panX: 20, panY: 40 })),
    );
    expect(graphic()?.getAttribute("font-size")).toBe("28");
    expect(graphic()?.getAttribute("font-weight")).toBe("600");
    expect(graphic()?.parentElement?.getAttribute("transform")).toBe(anchor);
    expect(anchor).toBe("translate(600 400)");
  });

  it("pans an edge draft into view and keeps its world anchor on Enter", () => {
    setup({ tool: "label" });
    const store = useApp.getState();
    const canvasSize = { width: 400, height: 260 };
    const initial = { scale: 1.25, panX: 20, panY: 10 };
    act(() => {
      store.setCanvasSize(canvasSize);
      store.setView(() => initial);
    });
    down(1, 395, 255);
    up(1, 395, 255);
    const position = { x: 300, y: 196 };
    const field = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Label text",
    });
    expect(view().panX).toBeLessThan(initial.panX);
    expect(view().panY).toBeLessThan(initial.panY);
    expect(useApp.getState().labelEditor?.position).toEqual(position);

    const text = "Desk";
    fireEvent.change(field, { target: { value: text } });
    const { x, y, w, h } = planLabelRect({ position, text });
    const editingView = view();
    expect(editingView.scale).toBe(initial.scale);
    expect(x * editingView.scale + editingView.panX).toBeGreaterThan(0);
    expect((x + w) * editingView.scale + editingView.panX).toBeLessThan(
      canvasSize.width,
    );
    expect(y * editingView.scale + editingView.panY).toBeGreaterThan(0);
    expect((y + h) * editingView.scale + editingView.panY).toBeLessThan(
      canvasSize.height,
    );
    expect(useApp.getState().plan.labels).toBeUndefined();

    fireEvent.keyDown(field, { key: "Enter" });
    expect(view()).toEqual(editingView);
    expect(useApp.getState().plan.labels?.[0]).toMatchObject({
      position,
      text,
    });
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("draws and follows the caret using the rendered glyph positions at the canvas edge", () => {
    setup({ tool: "label" });
    act(() => useApp.getState().setCanvasSize({ width: 300, height: 200 }));
    down(1, 50, 100);
    up(1, 50, 100);
    expect(view()).toEqual(DEFAULT_VIEW);

    const field = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Label text",
    });
    const draftLayer = labelDraft()!;
    const svgText = draftLayer.querySelector("text")!;
    // jsdom has no SVG text layout. Make the actual glyph advance differ from
    // the fallback width so both the caret and the pan must use the SVG value.
    const glyphWidth = 46;
    Object.defineProperties(svgText, {
      getNumberOfChars: { value: () => svgText.textContent?.length ?? 0 },
      getStartPositionOfChar: {
        value: (index: number) => ({ x: index * glyphWidth }),
      },
      getEndPositionOfChar: {
        value: (index: number) => ({ x: (index + 1) * glyphWidth }),
      },
    });
    const caretX = () =>
      Number(draftLayer.querySelector("line")?.getAttribute("x1"));
    const text = "A label longer than the canvas";
    fireEvent.change(field, { target: { value: text } });
    const endView = view();
    expect(caretX()).toBe(text.length * glyphWidth);
    expect(50 + endView.panX + caretX()).toBeCloseTo(284);
    expect(endView.scale).toBe(1);
    expect(endView.panY).toBe(0);

    field.setSelectionRange(0, 0);
    fireEvent.keyUp(field, { key: "Home" });
    expect(caretX()).toBe(0);
    expect(50 + view().panX + caretX()).toBeCloseTo(16);

    field.setSelectionRange(text.length, text.length);
    fireEvent.keyUp(field, { key: "End" });
    expect(caretX()).toBe(text.length * glyphWidth);
    expect(view()).toEqual(endView);
  });

  it("reveals and saves a label placed near the top edge of the canvas", () => {
    setupEditor({ tool: "label" });
    act(() => useApp.getState().setCanvasSize({ width: 300, height: 200 }));

    down(1, 100, 5);
    up(1, 100, 5);
    const field = screen.getByRole("textbox", { name: "Label text" });
    fireEvent.change(field, { target: { value: "Roof" } });

    const caret = labelDraft()!.querySelector("line")!;
    expect(
      5 + Number(caret.getAttribute("y1")) + view().panY,
    ).toBeGreaterThanOrEqual(0);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(useApp.getState().plan.labels?.[0]).toMatchObject({
      position: { x: 100, y: 5 },
      text: "Roof",
    });
  });

  it.each([
    { y: 5, height: 420 },
    { y: 415, height: 420 },
    { y: 195, height: 200 },
  ])("reveals the full caret within the canvas at 600% (y=$y, height=$height)", ({
    y,
    height,
  }) => {
    setupEditor({ tool: "label" });
    const state = useApp.getState();
    act(() => {
      state.setCanvasSize({ width: 390, height });
      state.setView(() => ({ ...DEFAULT_VIEW, scale: 6 }));
    });

    down(1, 100, y);
    up(1, 100, y);
    fireEvent.change(screen.getByRole("textbox", { name: "Label text" }), {
      target: { value: "I" },
    });

    const caret = labelDraft()!.querySelector("line")!;
    const { scale, panY } = view();
    expect(scale).toBe(6);
    expect(
      y + Number(caret.getAttribute("y1")) * scale + panY,
    ).toBeGreaterThanOrEqual(0);
    expect(
      y + Number(caret.getAttribute("y2")) * scale + panY,
    ).toBeLessThanOrEqual(height);
  });

  it("saves the current label and exits entry when switching to Select", () => {
    setupEditor({ tool: "label" });
    down(1, 400, 200);
    up(1, 400, 200);
    fireEvent.change(screen.getByRole("textbox", { name: "Label text" }), {
      target: { value: "Terrace" },
    });
    const select = screen.getByRole("button", { name: "Select" });
    fireEvent(select, pointerEvent("pointerdown", 1, 10, 10));
    fireEvent.click(select);
    expect(screen.queryByRole("textbox", { name: "Label text" })).toBeNull();
    expect(useApp.getState().tool).toBe("select");
    expect(useApp.getState().plan.labels?.[0]).toMatchObject({
      position: { x: 400, y: 200 },
      text: "Terrace",
    });
  });

  it("keeps a label at its saved start point while editing", () => {
    const label = { id: "l1", position: { x: 500, y: 300 }, text: "Terrace" };
    setup({
      tool: "select",
      plan: { ...createInitialPlan(), labels: [label] },
    });
    for (let i = 0; i < 2; i++) {
      down(1, 500, 300);
      up(1, 500, 300);
    }
    const field = screen.getByRole("textbox", { name: "Label text" });
    const draft = labelDraft()!.querySelector("text")!;
    expect(draft.parentElement?.getAttribute("transform")).toBe(
      "translate(500 300)",
    );
    fireEvent.change(field, { target: { value: "Longer label" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(useApp.getState().plan.labels).toEqual([
      { ...label, text: "Longer label" },
    ]);
  });

  it.each([
    { modifier: "ctrlKey", release: { x: 460, y: 220 } },
    { modifier: "metaKey", release: { x: 400, y: 200 } },
  ] as const)("preserves Redo after $modifier+Z interrupts a label drag", ({
    modifier,
    release,
  }) => {
    setup({ tool: "label" });
    down(1, 400, 200);
    up(1, 400, 200);
    const field = screen.getByRole("textbox", { name: "Label text" });
    fireEvent.change(field, { target: { value: "Terrace" } });
    fireEvent.keyDown(field, { key: "Enter" });
    const original = useApp.getState().plan.labels;
    expect(original).toHaveLength(1);

    act(() => useApp.getState().setTool("select"));
    down(1, 400, 200, { pointerType: "mouse" });
    move(1, 440, 220);
    expect(useApp.getState().plan.labels?.[0].position).toEqual({
      x: 440,
      y: 220,
    });

    fireEvent.keyDown(window, { key: "z", [modifier]: true });
    expect(useApp.getState().plan.labels ?? []).toHaveLength(0);
    up(1, release.x, release.y);
    expect(useApp.getState().selectedLabels.size).toBe(0);

    fireEvent.keyDown(window, { key: "z", shiftKey: true, [modifier]: true });
    expect(useApp.getState().plan.labels).toEqual(original);
  });

  it("discards an endpoint drag when Redo reapplies a plan change", () => {
    setup({ tool: "select", plan: cornerPlan() });
    render(<CanvasControls />);
    const original = walls();
    const added = wall(0, 350, 400, 350, "w3");
    act(() => useApp.getState().addWall(added));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    act(() => useApp.getState().selectWall("w1"));

    down(1, 0, 0, { pointerType: "mouse" });
    move(1, 40, 40);
    expect(walls()[0].a).toEqual({ x: 40, y: 40 });

    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    move(1, 60, 60);
    up(1, 60, 60);
    expect(walls()).toEqual([...original, added]);

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(walls()).toEqual(original);
  });

  it("marquee-selects labels by their text bounds alongside walls and moves selected labels together", () => {
    const labels = [
      {
        id: "terrace",
        text: "Terrace",
        position: { x: 100, y: 90 },
      },
      {
        id: "garden",
        text: "Garden",
        position: { x: 175, y: 160 },
      },
      {
        id: "outside",
        text: "Outside",
        position: { x: 175, y: 250 },
      },
    ] as const;
    const plan = {
      ...createInitialPlan(),
      walls: [wall(0, 0, 400, 0, "w1")],
      labels: [...labels],
    };
    setup({ plan, tool: "select" });
    const selectRegion = (top: number) => {
      down(1, 170, top);
      move(1, 190, 200);
      up(1, 190, 200);
    };
    const state = useApp.getState;
    selectRegion(-25);
    expect(state().selectedWalls).toEqual(new Set(["w1"]));
    expect(state().selectedLabels).toEqual(new Set(["terrace", "garden"]));
    expect(
      canvas.querySelectorAll('[data-layer="plan-labels"] rect'),
    ).toHaveLength(2);
    fireEvent.keyDown(window, { key: "Delete" });
    expect(state().plan.walls).toEqual([]);
    expect(state().plan.labels).toEqual([labels[2]]);
    act(() => state().undo());
    expect(state().plan.walls).toEqual(plan.walls);
    expect(state().plan.labels).toEqual(labels);

    selectRegion(30);
    down(1, 101, 90);
    move(1, 121, 120);
    expect(loadPersistedHistory()?.present.labels).toEqual(labels);
    up(1, 121, 120);
    expect(state().plan.labels?.map(({ position }) => position)).toEqual([
      { x: 120, y: 120 },
      { x: 195, y: 190 },
      labels[2].position,
    ]);
    expect(state().plan.walls).toEqual(plan.walls);
    act(() => state().undo());
    expect(state().plan.labels).toEqual(labels);
  });

  it.each([
    "wall",
    "label",
  ] as const)("moves a marquee selection together when dragging its %s", (grab) => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [wall(0, 0, 400, 0, "w1")],
      items: [
        {
          id: "window",
          type: "window",
          wallAttach: { wallId: "w1", offset: 90, length: 80 },
          thickness: 10,
          props: {},
        },
      ],
      labels: [
        { id: "inside", text: "Kitchen", position: { x: 100, y: 90 } },
        { id: "outside", text: "Terrace", position: { x: 600, y: 150 } },
      ],
    };
    setup({ plan, tool: "select" });
    const state = useApp.getState;
    down(1, 55, -25);
    move(1, 250, 130);
    up(1, 250, 130);
    expect(state().selectedWalls).toEqual(new Set(["w1"]));
    expect(state().selectedItems).toEqual(new Set(["window"]));
    expect(state().selectedLabels).toEqual(new Set(["inside"]));

    const [x, y] = grab === "wall" ? [220, 0] : [100, 90];
    const movedWalls = [wall(40, 40, 440, 40, "w1")];
    const movedLabels = [
      { ...plan.labels![0], position: { x: 140, y: 130 } },
      plan.labels![1],
    ];
    down(1, x, y);
    move(1, x + 37, y + 43);
    expect(walls()).toEqual(movedWalls);
    expect(state().plan.labels).toEqual(movedLabels);
    expect(state().plan.items).toEqual(plan.items);
    expect(loadPersistedHistory()?.past).toHaveLength(0);
    cancel(1, x + 37, y + 43);
    expect(walls()).toEqual(plan.walls);
    expect(state().plan.labels).toEqual(plan.labels);
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    down(1, x, y);
    move(1, x + 37, y + 43);
    up(1, x + 37, y + 43);
    expect(walls()).toEqual(movedWalls);
    expect(state().plan.labels).toEqual(movedLabels);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    act(() => state().undo());
    expect(walls()).toEqual(plan.walls);
    expect(state().plan.labels).toEqual(plan.labels);
    act(() => state().redo());
    expect(walls()).toEqual(movedWalls);
    expect(state().plan.labels).toEqual(movedLabels);
  });

  it("nudges selected walls and labels together with the arrow keys", () => {
    const labels = [
      { id: "l1", text: "Kitchen", position: { x: 100, y: 90 } },
      { id: "l2", text: "Dining", position: { x: 175, y: 160 } },
      { id: "l3", text: "Terrace", position: { x: 600, y: 150 } },
    ];
    const original = {
      ...createInitialPlan(),
      walls: [wall(0, 0, 400, 0, "w1")],
      labels,
    };
    setup({ plan: original, tool: "select" });
    const state = useApp.getState;
    act(() => {
      state().selectLabels(["l1", "l2"]);
      state().selectWall("w1", true);
    });

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(walls()).toEqual([wall(20, 0, 420, 0, "w1")]);
    expect(state().plan.labels?.map(({ position }) => position)).toEqual([
      { x: 120, y: 90 },
      { x: 195, y: 160 },
      labels[2].position,
    ]);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    act(() => state().undo());
    expect(state().plan).toEqual(original);

    act(() => state().selectLabels(["l1", "l2"]));
    fireEvent.keyDown(window, { key: "ArrowUp", altKey: true });
    expect(walls()).toEqual(original.walls);
    expect(state().plan.labels?.map(({ position }) => position)).toEqual([
      { x: 100, y: 89 },
      { x: 175, y: 159 },
      labels[2].position,
    ]);
  });

  it("adjusts thickness with bracket keys only for wall-only selections", () => {
    const original: Plan = {
      ...cornerPlan(),
      items: [
        {
          id: "window",
          type: "window",
          wallAttach: { wallId: "w1", offset: 90, length: 80 },
          thickness: 10,
          props: {},
        },
      ],
      labels: [{ id: "l1", text: "Kitchen", position: { x: 100, y: 90 } }],
    };
    setup({ plan: original, tool: "select" });
    const state = useApp.getState;

    act(() => {
      state().selectWall("w1");
      state().selectLabels(["l1"], true);
    });
    fireEvent.keyDown(window, { key: "]" });
    expect(state().plan).toEqual(original);

    act(() => {
      state().selectWall("w1");
      state().selectItem("window", true);
    });
    fireEvent.keyDown(window, { key: "[" });
    expect(state().plan).toEqual(original);
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    act(() => {
      state().selectWall("w1");
      state().selectWall("w2", true);
    });
    fireEvent.keyDown(window, { key: "]" });
    expect(walls().map(({ thickness }) => thickness)).toEqual([11, 11]);
    fireEvent.keyDown(window, { key: "[" });
    expect(walls().map(({ thickness }) => thickness)).toEqual([10, 10]);
  });

  it("abandons a placement or label drag when touch becomes a pinch", () => {
    const label = {
      id: "terrace",
      text: "Terrace",
      position: { x: 500, y: 350 },
    };
    setup({ plan: { ...enclosedPlan(), labels: [label] }, tool: "label" });
    down(1, 500, 350);
    down(2, 550, 350);
    up(2, 550, 350);
    up(1, 500, 350);
    expect(screen.queryByRole("textbox", { name: "Label text" })).toBeNull();

    act(() => useApp.getState().setTool("select"));
    down(1, 500, 350);
    move(1, 540, 370);
    down(2, 550, 350);
    up(2, 550, 350);
    up(1, 540, 370);
    expect(useApp.getState().plan.labels).toEqual([label]);
    expect(
      canvas
        .querySelector('[data-layer="plan-labels"] > g')
        ?.getAttribute("transform"),
    ).toBe("translate(500 350)");
    expect(loadPersistedHistory()?.past).toHaveLength(0);
  });

  it("keeps the basin flush when resizing and preserves its attachment in storage", () => {
    const original = enclosedPlan();
    original.items.push({
      id: "window",
      type: "window",
      wallAttach: { wallId: "w1", offset: 90, length: 80 },
      thickness: 10,
      props: {},
    });
    setupEditor({ plan: original });
    const button = (name: string) => screen.getByRole("button", { name });
    const fixture = () =>
      useApp.getState().plan.fixtures?.filter(isWallFixture)[0];
    const selection = () => canvas.querySelector("[data-fixture-selection]");

    const sink = openSinkMenu();
    const icon = sink.querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(
      Array.from(icon?.children ?? [], (shape) => shape.localName),
    ).toEqual(["rect", "circle", "path"]);
    expect(icon?.querySelector("rect")?.hasAttribute("rx")).toBe(true);
    fireEvent.click(sink);
    down(1, 500, 160, { pointerType: "mouse" });
    up(1, 500, 160, "mouse");
    expect(fixture()).toBeUndefined();
    expect(fixturePreview()).toBeNull();
    expect(
      screen.queryByText("Point closer to a wall face to place the sink."),
    ).toBeNull();
    expect(button("Sink").getAttribute("aria-pressed")).toBe("true");
    const backEdge = "translate(405 160) rotate(270)";
    move(1, 465, 160, { pointerType: "mouse", buttons: 0 });
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "valid",
    );
    expect(fixturePreview()?.getAttribute("transform")).toBe(backEdge);
    expect(
      fixturePreview()?.querySelector("rect")?.getAttribute("height"),
    ).toBe("60");
    expect(fixture()).toBeUndefined();
    down(1, 465, 160, { pointerType: "mouse" });
    up(1, 465, 160, "mouse");
    expect(fixture()).toMatchObject({
      type: "sink",
      wallAttach: { wallId: "w2", offset: 130, length: 60 },
      side: -1,
      depth: 60,
    });
    expect(selection()?.parentElement?.getAttribute("transform")).toBe(
      backEdge,
    );
    expect(screen.queryByRole("button", { name: /rotate/i })).toBeNull();

    const width = screen.getByRole("spinbutton", { name: "Width" });
    fireEvent.change(width, { target: { value: "90.25" } });
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "valid",
    );
    expect(fixturePreview()?.querySelector("rect")?.getAttribute("width")).toBe(
      "90.25",
    );
    expect(canvas.querySelector('[data-fixture="sink"]')).toBeNull();
    expect(fixture()?.wallAttach.length).toBe(60);
    fireEvent.keyDown(width, { key: "Enter" });
    expect(fixturePreview()).toBeNull();
    expect(selection()?.getAttribute("width")).toBe("90.25");
    expect((width as HTMLInputElement).value).toBe("90.25");
    const depth = screen.getByRole("spinbutton", { name: "Depth" });
    fireEvent.change(depth, { target: { value: "75.5" } });
    fireEvent.keyDown(depth, { key: "Enter" });
    expect(selection()?.getAttribute("height")).toBe("75.5");
    expect(selection()?.getAttribute("y")).toBe("0");
    expect(selection()?.parentElement?.getAttribute("transform")).toBe(
      backEdge,
    );
    expect(loadPersistedHistory()?.past).toHaveLength(3);

    fireEvent.click(button("Undo"));
    expect(fixture()).toMatchObject({
      wallAttach: { offset: 114.875, length: 90.25 },
      depth: 60,
    });
    expect(loadPersistedHistory()?.present.fixtures).toEqual([fixture()]);
    fireEvent.click(button("Redo"));
    const restored = loadPersistedHistory()?.present;
    expect(restored?.fixtures?.[0]).toMatchObject({
      wallAttach: { wallId: "w2", offset: 114.875, length: 90.25 },
      side: -1,
      depth: 75.5,
    });
    expect(parsePlan(serializePlan(restored!)).fixtures).toEqual([fixture()]);
    expect(restored?.walls).toEqual(original.walls);
    expect(restored?.items).toEqual(original.items);
    expect(detectRooms(restored!.walls)).toEqual(detectRooms(original.walls));

    act(() => useApp.getState().loadPlan(restored!));
    expect(
      canvas.querySelector('[data-fixture="sink"]')?.getAttribute("transform"),
    ).toBe(backEdge);
    act(() => useApp.getState().setCanvasSize({ width: 800, height: 600 }));
    fireEvent.click(button("Fit plan in view"));
    const { scale, panX, panY } = view();
    const { maxX, minY, maxY } = getFixtureBounds(
      fixture()!,
      original.walls[1],
    );
    expect(maxX * scale + panX).toBeLessThan(800);
    expect(minY * scale + panY).toBeGreaterThan(0);
    expect(maxY * scale + panY).toBeLessThan(600);
  });

  it("previews a touch slide and places at the same footprint on release", () => {
    setup({
      tool: "sink",
      plan: {
        ...createInitialPlan(),
        walls: [wall(20, 120, 480, 120, "host")],
      },
    });
    const state = useApp.getState;
    down(1, 130, 300);
    expect(fixturePreview()).toBeNull();
    up(1, 130, 300);
    expect(
      screen.queryByText("Point closer to a wall face to place the sink."),
    ).toBeNull();
    expect(state().tool).toBe("sink");
    down(1, 130, 300);
    move(1, 180, 185);
    const preview = fixturePreview();
    expect(preview?.getAttribute("data-fixture-preview")).toBe("valid");
    expect(preview?.getAttribute("transform")).toBe(
      "translate(180 125) rotate(0)",
    );
    expect(state().plan.fixtures).toBeUndefined();
    up(1, 180, 185);
    expect(
      canvas.querySelector('[data-fixture="sink"]')?.getAttribute("transform"),
    ).toBe(preview?.getAttribute("transform"));
    expect(state().tool).toBe("select");
    expect(
      screen.queryByText("Point closer to a wall face to place the sink."),
    ).toBeNull();
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("rejects sink placement on both faces of a doorway and preserves a valid width", () => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [wall(20, 160, 480, 160, "host")],
      items: [
        {
          id: "door",
          type: "door",
          thickness: 18,
          wallAttach: { wallId: "host", offset: 170, length: 70 },
          props: { hingeEdge: "start", swingSide: "inside" },
        },
      ],
    };
    setup({ tool: "sink", plan });
    render(<PropertiesPanel />);
    const state = useApp.getState;
    move(1, 220, 180, { pointerType: "mouse", buttons: 0 });
    expect(screen.queryByText("The sink overlaps a doorway.")).toBeNull();
    for (const y of [180, 140]) {
      down(1, 220, y);
      expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
        "blocked",
      );
      expect(screen.queryByText("The sink overlaps a doorway.")).toBeNull();
      up(1, 220, y);
      expect(screen.queryByText("The sink overlaps a doorway.")).toBeNull();
      expect(state().plan).toBe(plan);
      expect(state().tool).toBe("sink");
    }
    expect(loadPersistedHistory()?.past).toHaveLength(0);
    down(1, 290, 180);
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "valid",
    );
    up(1, 290, 180);
    const mountedPlan = state().plan;
    expect(
      mountedPlan.fixtures?.filter(isWallFixture)[0]?.wallAttach.offset,
    ).toBe(240);
    const width = screen.getByRole<HTMLInputElement>("spinbutton", {
      name: "Width",
    });
    fireEvent.change(width, { target: { value: "75.25" } });
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "blocked",
    );
    expect(screen.queryByText(/Move it clear of the doorway/)).toBeNull();
    fireEvent.keyDown(width, { key: "Enter" });
    expect(width.value).toBe("60");
    expect(fixturePreview()).toBeNull();
    expect(screen.queryByText(/Move it clear of the doorway/)).toBeNull();
    expect(state().plan).toBe(mountedPlan);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("rejects placement, movement, and a depth edit that intersect an adjoining acute wall", () => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [
        wall(40, 100, 440, 100, "host"),
        wall(40, 100, 440, 200, "angled"),
      ],
    };
    setup({ tool: "sink", plan });
    render(<PropertiesPanel />);
    const state = useApp.getState;
    down(1, 210, 110);
    expect(fixturePreview()?.getAttribute("transform")).toBe(
      "translate(210 105) rotate(0)",
    );
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "blocked",
    );
    expect(
      screen.queryByText("The sink overlaps a wall or corner."),
    ).toBeNull();
    up(1, 210, 110);
    expect(state().plan).toBe(plan);
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    down(1, 365, 115);
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "valid",
    );
    up(1, 365, 115);
    const mountedPlan = state().plan;
    expect(mountedPlan.fixtures?.[0]).toMatchObject({
      wallAttach: { wallId: "host", offset: 295, length: 60 },
      depth: 60,
    });
    const depth = screen.getByRole<HTMLInputElement>("spinbutton", {
      name: "Depth",
    });
    fireEvent.change(depth, { target: { value: "90" } });
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "blocked",
    );
    expect(
      fixturePreview()?.querySelector("rect")?.getAttribute("height"),
    ).toBe("90");
    expect(canvas.querySelector('[data-fixture="sink"]')).toBeNull();
    expect(screen.queryByText(/Move it away from the corner/)).toBeNull();
    expect(state().plan).toBe(mountedPlan);
    fireEvent.keyDown(depth, { key: "Enter" });
    expect(depth.value).toBe("60");
    expect(fixturePreview()).toBeNull();
    expect(screen.queryByText(/Move it away from the corner/)).toBeNull();
    fireEvent.change(depth, { target: { value: "45" } });
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "valid",
    );
    fireEvent.keyDown(depth, { key: "Escape" });
    expect(depth.value).toBe("60");
    expect(fixturePreview()).toBeNull();
    expect(screen.queryByText(/Move it away from the corner/)).toBeNull();
    expect(state().plan).toBe(mountedPlan);

    const renderedSink = () => canvas.querySelector('[data-fixture="sink"]');
    const originalTransform = renderedSink()?.getAttribute("transform");
    expect(originalTransform).toBe("translate(365 105) rotate(0)");
    down(1, 365, 120);
    move(1, 390, 120);
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "valid",
    );
    expect(renderedSink()).toBeNull();
    move(1, 210, 115);
    expect(fixturePreview()?.getAttribute("data-fixture-preview")).toBe(
      "blocked",
    );
    expect(renderedSink()).toBeNull();
    expect(
      screen.queryByText("The sink overlaps a wall or corner."),
    ).toBeNull();
    up(1, 210, 115);
    expect(fixturePreview()).toBeNull();
    expect(renderedSink()?.getAttribute("transform")).toBe(originalTransform);
    expect(state().plan).toBe(mountedPlan);
    expect(
      screen.queryByText("The sink overlaps a wall or corner."),
    ).toBeNull();
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it.each([
    "mouse",
    "touch",
  ])("moves a marquee selection of sinks together by %s", (pointerType) => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [wall(0, 160, 600, 160, "host")],
      items: [
        {
          id: "door",
          type: "door",
          thickness: 18,
          wallAttach: { wallId: "host", offset: 370, length: 60 },
          props: { hingeEdge: "start", swingSide: "inside" },
        },
      ],
      fixtures: [100, 260].map((offset, index) => ({
        id: `sink-${index}`,
        type: "sink",
        depth: 60,
        side: 1,
        wallAttach: { wallId: "host", length: 60, offset },
      })),
    };
    setup({ tool: "select", plan });
    const state = useApp.getState;
    const input = { pointerType };
    down(1, 60, 178, input);
    move(1, 340, 245, input);
    up(1, 340, 245, pointerType);
    const selection = new Set(["sink-0", "sink-1"]);
    expect(state().selectedFixtures).toEqual(selection);

    down(1, 130, 195, input);
    expect(state().selectedFixtures).toEqual(selection);
    move(1, 175, 195, input);
    expect(
      Array.from(
        canvas.querySelectorAll('[data-fixture-preview="valid"]'),
        (node) => node.getAttribute("transform"),
      ),
    ).toEqual(["translate(175 165) rotate(0)", "translate(335 165) rotate(0)"]);
    expect(canvas.querySelectorAll('[data-fixture="sink"]')).toHaveLength(0);
    expect(state().plan).toBe(plan);
    up(1, 175, 195, pointerType);
    const moved = state().plan;
    expect(
      moved.fixtures
        ?.filter(isWallFixture)
        .map((fixture) => fixture.wallAttach.offset),
    ).toEqual([145, 305]);
    expect(state().selectedFixtures).toEqual(selection);
    expect(loadPersistedHistory()?.past).toHaveLength(1);

    down(1, 175, 195, input);
    move(1, 220, 195, input);
    expect(
      canvas.querySelectorAll('[data-fixture-preview="blocked"]'),
    ).toHaveLength(2);
    expect(screen.queryByText("The sink overlaps a doorway.")).toBeNull();
    up(1, 220, 195, pointerType);
    expect(state().plan).toBe(moved);
    expect(state().selectedFixtures).toEqual(selection);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    act(() => state().undo());
    expect(state().plan.fixtures).toEqual(plan.fixtures);
    expect(state().selectedFixtures).toEqual(selection);
  });

  it.each([
    { withOpening: false },
    { withOpening: true },
  ])("nudges a pair of sinks as a single edit (opening selected: $withOpening)", ({
    withOpening,
  }) => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [wall(0, 160, 600, 160, "host")],
      items: [
        {
          id: "door",
          type: "door",
          thickness: 18,
          wallAttach: { wallId: "host", offset: 320, length: 60 },
          props: { hingeEdge: "start", swingSide: "inside" },
        },
      ],
      fixtures: [100, 260].map((offset, index) => ({
        id: `sink-${index}`,
        type: "sink",
        depth: 60,
        side: 1,
        wallAttach: { wallId: "host", length: 60, offset },
      })),
    };
    setup({ tool: "select", plan });
    const state = useApp.getState;
    down(1, 60, 178);
    move(1, 340, 245);
    up(1, 340, 245);
    const selected = new Set(["sink-0", "sink-1"]);
    const selectedItems = new Set(withOpening ? ["door"] : []);
    if (withOpening) {
      down(1, 350, 160, { pointerType: "mouse", shiftKey: true });
      up(1, 350, 160, "mouse");
    }
    expect(state().selectedFixtures).toEqual(selected);
    expect(state().selectedItems).toEqual(selectedItems);

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(state().plan).toBe(plan);
    expect(state().selectedFixtures).toEqual(selected);
    expect(state().selectedItems).toEqual(selectedItems);
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(
      state()
        .plan.fixtures?.filter(isWallFixture)
        .map(({ wallAttach }) => wallAttach.offset),
    ).toEqual([80, 240]);
    expect(state().plan.items).toEqual(plan.items);
    expect(state().selectedFixtures).toEqual(selected);
    expect(state().selectedItems).toEqual(selectedItems);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    act(() => state().undo());
    expect(state().plan.fixtures).toEqual(plan.fixtures);
  });

  it("slides sinks on separate parallel walls without reattaching either sink", () => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [wall(0, 100, 500, 100, "upper"), wall(500, 250, 0, 250, "lower")],
      fixtures: [
        {
          id: "upper-sink",
          type: "sink",
          side: 1,
          depth: 60,
          wallAttach: { wallId: "upper", offset: 80, length: 60 },
        },
        {
          id: "lower-sink",
          type: "sink",
          side: 1,
          depth: 60,
          wallAttach: { wallId: "lower", offset: 90, length: 60 },
        },
      ],
    };
    setup({ tool: "select", plan });
    const state = useApp.getState;
    down(1, 45, 122);
    move(1, 450, 230);
    up(1, 450, 230);
    expect(state().selectedFixtures).toEqual(
      new Set(["upper-sink", "lower-sink"]),
    );

    down(1, 110, 133);
    // The pointer is near the lower face, but each selected sink keeps its own wall.
    move(1, 160, 246);
    expect(
      Array.from(
        canvas.querySelectorAll('[data-fixture-preview="valid"]'),
        (node) => node.getAttribute("transform"),
      ),
    ).toEqual([
      "translate(160 105) rotate(0)",
      "translate(430 245) rotate(180)",
    ]);
    up(1, 160, 246);
    const moved = state().plan;
    expect(
      moved.fixtures?.filter(isWallFixture).map(({ wallAttach }) => wallAttach),
    ).toEqual([
      { wallId: "upper", offset: 130, length: 60 },
      { wallId: "lower", offset: 40, length: 60 },
    ]);
    expect(loadPersistedHistory()?.past).toHaveLength(1);

    down(1, 160, 133);
    move(1, 230, 246);
    expect(
      canvas.querySelectorAll('[data-fixture-preview="blocked"]'),
    ).toHaveLength(2);
    expect(
      screen.queryByText("The sink extends beyond the wall face."),
    ).toBeNull();
    up(1, 230, 246);
    expect(state().plan).toBe(moved);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
  });

  it("keeps sinks on perpendicular walls in place with their selection outlines", () => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [
        wall(0, 100, 500, 100, "horizontal"),
        wall(420, 160, 420, 400, "vertical"),
      ],
      fixtures: [
        {
          id: "first",
          type: "sink",
          side: 1,
          depth: 60,
          wallAttach: { wallId: "horizontal", offset: 80, length: 60 },
        },
        {
          id: "second",
          type: "sink",
          side: 1,
          depth: 60,
          wallAttach: { wallId: "vertical", offset: 50, length: 60 },
        },
      ],
    };
    setup({ tool: "select", plan });
    const state = useApp.getState;
    act(() => {
      state().selectFixture("first");
      state().selectFixture("second", true);
    });
    const reason =
      "The selected sinks are on walls at different angles. Move them separately.";
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.queryByText(reason)).toBeNull();
    expect(state().plan).toBe(plan);

    down(1, 110, 133);
    move(1, 160, 133);
    expect(screen.queryByText(reason)).toBeNull();
    expect(fixturePreview()).toBeNull();
    expect(canvas.querySelectorAll("[data-fixture-selection]")).toHaveLength(2);
    up(1, 160, 133);
    expect(state().plan).toBe(plan);
    expect(loadPersistedHistory()?.past).toHaveLength(0);
  });

  it.each([
    { grab: "label", pointerType: "mouse", x: 205, y: 250 },
    { grab: "sink", pointerType: "touch", x: 150, y: 155 },
  ])("keeps labels and sinks together when dragging the $grab", ({
    pointerType,
    x,
    y,
  }) => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [wall(0, 120, 480, 120, "host")],
      labels: [
        { id: "kitchen", text: "Kitchen", position: { x: 200, y: 255 } },
      ],
      fixtures: [120, 320].map((offset, index) => ({
        id: `sink-${index}`,
        type: "sink",
        side: 1,
        depth: 60,
        wallAttach: { wallId: "host", offset, length: 60 },
      })),
    };
    setup({ tool: "select", plan });
    const state = useApp.getState;
    const input = { pointerType };
    const previewSinks = (validity: string) =>
      Array.from(
        canvas.querySelectorAll(`[data-fixture-preview="${validity}"]`),
        (node) => node.getAttribute("transform"),
      );
    down(1, 60, 150, input);
    move(1, 420, 280, input);
    up(1, 420, 280, pointerType);
    expect(state().selectedFixtures).toEqual(new Set(["sink-0", "sink-1"]));
    expect(state().selectedLabels).toEqual(new Set(["kitchen"]));

    fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
    expect(state().plan).toBe(plan);
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    down(1, x, y, input);
    move(1, x + 150, y + 10, input);
    expect(previewSinks("blocked")).toEqual([
      "translate(300 125) rotate(0)",
      "translate(500 125) rotate(0)",
    ]);
    const blockedLabel = canvas.querySelector('[data-label-preview="blocked"]');
    expect(blockedLabel?.getAttribute("transform")).toBe("translate(350 255)");
    expect(blockedLabel?.querySelector("rect")?.getAttribute("stroke")).toBe(
      "var(--sp-preview-blocked)",
    );
    expect(
      screen.queryByText("The sink extends beyond the wall face."),
    ).toBeNull();
    up(1, x + 150, y + 10, pointerType);
    expect(state().plan).toBe(plan);
    expect(loadPersistedHistory()?.past).toHaveLength(0);
    expect(canvas.querySelector("[data-label-preview]")).toBeNull();
    expect(
      canvas
        .querySelector('[data-layer="plan-labels"] > g')
        ?.getAttribute("transform"),
    ).toBe("translate(200 255)");

    down(1, x, y, input);
    move(1, x + 65, y + 55, input);
    expect(previewSinks("valid")).toEqual([
      "translate(215 125) rotate(0)",
      "translate(415 125) rotate(0)",
    ]);
    expect(
      canvas
        .querySelector('[data-label-preview="valid"]')
        ?.getAttribute("transform"),
    ).toBe("translate(265 255)");
    expect(state().plan).toBe(plan);
    move(1, x + 600, y + 240, input);
    expect(previewSinks("valid")).toEqual([
      "translate(250 125) rotate(0)",
      "translate(450 125) rotate(0)",
    ]);
    expect(previewSinks("blocked")).toEqual([]);
    expect(
      canvas
        .querySelector('[data-label-preview="valid"]')
        ?.getAttribute("transform"),
    ).toBe("translate(300 255)");
    expect(state().plan).toBe(plan);
    up(1, x + 600, y + 240, pointerType);
    expect(state().plan.labels?.[0].position).toEqual({ x: 300, y: 255 });
    expect(
      state()
        .plan.fixtures?.filter(isWallFixture)
        .map(({ wallAttach }) => wallAttach.offset),
    ).toEqual([220, 420]);
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    act(() => state().undo());
    expect(state().plan.labels).toEqual(plan.labels);
    expect(state().plan.fixtures).toEqual(plan.fixtures);
  });

  it.each([
    { grab: "label", pointerType: "mouse", x: 205, y: 250 },
    { grab: "sink", pointerType: "touch", x: 150, y: 155 },
  ])("reattaches sinks and their label together when dragging the $grab", ({
    pointerType,
    x,
    y,
  }) => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [
        wall(0, 120, 500, 120, "source"),
        wall(650, 40, 650, 430, "target"),
      ],
      labels: [
        { id: "kitchen", text: "Kitchen", position: { x: 200, y: 255 } },
      ],
      fixtures: [120, 300].map((offset, index) => ({
        id: `sink-${index}`,
        type: "sink",
        side: 1,
        depth: 60,
        wallAttach: { wallId: "source", offset, length: 60 },
      })),
    };
    setup({ tool: "select", plan });
    const state = useApp.getState;
    const input = { pointerType };
    down(1, 60, 148, input);
    move(1, 400, 280, input);
    up(1, 400, 280, pointerType);
    expect(state().selectedFixtures).toEqual(new Set(["sink-0", "sink-1"]));
    expect(state().selectedLabels).toEqual(new Set(["kitchen"]));

    down(1, x, y, input);
    move(1, x + 475, y + 130, input);
    expect(
      canvas.querySelectorAll('[data-fixture-preview="blocked"]'),
    ).toHaveLength(2);
    expect(
      canvas
        .querySelector('[data-label-preview="blocked"]')
        ?.getAttribute("transform"),
    ).toBe("translate(515 335)");
    up(1, x + 475, y + 130, pointerType);
    expect(state().plan).toBe(plan);
    expect(loadPersistedHistory()?.past).toHaveLength(0);

    down(1, x, y, input);
    move(1, x + 475, y - 30, input);
    expect(
      Array.from(
        canvas.querySelectorAll('[data-fixture-preview="valid"]'),
        (node) => node.getAttribute("transform"),
      ),
    ).toEqual([
      "translate(645 125) rotate(90)",
      "translate(645 305) rotate(90)",
    ]);
    expect(
      canvas
        .querySelector('[data-label-preview="valid"]')
        ?.getAttribute("transform"),
    ).toBe("translate(515 175)");
    expect(state().plan).toBe(plan);
    up(1, x + 475, y - 30, pointerType);
    expect(
      state()
        .plan.fixtures?.filter(isWallFixture)
        .map(({ wallAttach }) => wallAttach),
    ).toEqual([
      { wallId: "target", offset: 55, length: 60 },
      { wallId: "target", offset: 235, length: 60 },
    ]);
    expect(state().plan.labels?.[0].position).toEqual({ x: 515, y: 175 });
    expect(loadPersistedHistory()?.past).toHaveLength(1);
    act(() => state().undo());
    expect(state().plan.fixtures).toEqual(plan.fixtures);
    expect(state().plan.labels).toEqual(plan.labels);
  });

  it("keeps a typed width when the canvas press also starts a sink drag", () => {
    setup({
      tool: "sink",
      plan: {
        ...createInitialPlan(),
        walls: [wall(0, 100, 500, 100, "host")],
      },
    });
    render(<PropertiesPanel />);
    down(1, 120, 120);
    up(1, 120, 120);
    const width = screen.getByRole("spinbutton", { name: "Width" });
    act(() => width.focus());
    fireEvent.change(width, { target: { value: "85.5" } });
    down(1, 120, 120, { pointerType: "mouse" });
    expect(
      useApp.getState().plan.fixtures?.filter(isWallFixture)[0].wallAttach
        .length,
    ).toBe(85.5);
    move(1, 180, 120, { pointerType: "mouse" });
    expect(fixturePreview()?.querySelector("rect")?.getAttribute("width")).toBe(
      "85.5",
    );
    up(1, 180, 120, "mouse");
    expect(
      useApp.getState().plan.fixtures?.filter(isWallFixture)[0].wallAttach,
    ).toEqual({
      wallId: "host",
      offset: 137.25,
      length: 85.5,
    });
    expect(loadPersistedHistory()?.past).toHaveLength(3);
  });

  it("places two basins back to back on an angled divider", () => {
    setupEditor({
      plan: {
        ...createInitialPlan(),
        walls: [{ ...wall(100, 100, 500, 500, "divider"), thickness: 20 }],
      },
    });
    fireEvent.click(openSinkMenu());
    down(1, 285, 315);
    up(1, 285, 315);
    fireEvent.click(screen.getByRole("button", { name: "Sink" }));
    down(1, 315, 285);
    up(1, 315, 285);

    const [first, second] = useApp
      .getState()
      .plan.fixtures!.filter(isWallFixture);
    expect(first.wallAttach).toEqual(second.wallAttach);
    expect([first.side, second.side]).toEqual([1, -1]);
    const basins = canvas.querySelectorAll('[data-fixture="sink"]');
    expect(basins[0]?.getAttribute("transform")).toMatch(/rotate\(45\)$/);
    expect(basins[1]?.getAttribute("transform")).toMatch(/rotate\(225\)$/);

    // Touch padding must not select the basin on the other side.
    down(1, 292, 308);
    up(1, 292, 308);
    expect(useApp.getState().selectedFixtures).toEqual(new Set([first.id]));
  });

  it("duplicates a sink in a clear span when both default offsets hit doorways", () => {
    const plan: Plan = {
      ...createInitialPlan(),
      walls: [wall(0, 160, 600, 160, "host")],
      items: [120, 350].map((offset, index) => ({
        id: `door-${index}`,
        type: "door",
        thickness: 18,
        wallAttach: { wallId: "host", offset, length: 80 },
        props: { hingeEdge: "start", swingSide: "inside" },
      })),
    };
    setup({ plan, tool: "sink" });
    render(<PropertiesPanel />);
    down(1, 280, 195, { pointerType: "mouse" });
    up(1, 280, 195, "mouse");
    const state = useApp.getState;
    const original = state().plan.fixtures?.filter(isWallFixture)[0];
    expect(original?.wallAttach.offset).toBe(250);
    expect(loadPersistedHistory()?.past).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));

    expect(canvas.querySelectorAll('[data-fixture="sink"]')).toHaveLength(2);
    const copy = state().plan.fixtures!.filter(isWallFixture)[1];
    expect(copy.id).not.toBe(original?.id);
    expect(copy).toMatchObject({
      wallAttach: { wallId: "host", offset: 430, length: 60 },
      side: original?.side,
      depth: original?.depth,
    });
    expect(state().selectedFixtures).toEqual(new Set([copy.id]));
    expect(state().plan.items).toEqual(plan.items);
    expect(loadPersistedHistory()?.past).toHaveLength(2);
    act(() => state().undo());
    expect(state().plan.fixtures).toEqual([original]);
  });

  it("slides a duplicate along its host and transfers it to another face by touch", () => {
    setupEditor({
      plan: {
        ...createInitialPlan(),
        meta: { ...createInitialPlan().meta, measurementSystem: "imperial" },
        walls: [
          wall(0, 160, 500, 160, "upper"),
          wall(0, 400, 500, 400, "lower"),
        ],
      },
    });
    const button = (name: string) => screen.getByRole("button", { name });
    const fixtures = () =>
      useApp.getState().plan.fixtures?.filter(isWallFixture);
    fireEvent.click(openSinkMenu());
    down(1, 200, 180);
    down(2, 300, 180);
    up(2, 300, 180);
    up(1, 200, 180);
    expect(fixtures()).toBeUndefined();
    down(1, 200, 180);
    up(1, 200, 180);
    const original = fixtures()?.[0];

    fireEvent.click(button("Duplicate"));
    const copy = fixtures()?.[1];
    expect(copy?.id).not.toBe(original?.id);
    expect(copy?.wallAttach).toEqual({
      wallId: "upper",
      offset: 250,
      length: 60,
    });
    const depthFeet = screen.getByRole("spinbutton", { name: "Depth feet" });
    const depthInches = screen.getByRole("spinbutton", {
      name: "Depth inches",
    });
    fireEvent.change(depthFeet, { target: { value: "2" } });
    fireEvent.change(depthInches, { target: { value: "0" } });
    fireEvent.keyDown(depthInches, { key: "Enter" });
    expect(fixtures()?.[1].depth).toBeCloseTo(60.96);

    down(1, 280, 190);
    move(1, 320, 380);
    expect(fixturePreview()?.getAttribute("transform")).toBe(
      "translate(320 395) rotate(180)",
    );
    expect(fixtures()?.[1].wallAttach.wallId).toBe("upper");
    cancel(1, 320, 380);
    expect(fixtures()?.[1].wallAttach).toEqual(copy?.wallAttach);
    expect(loadPersistedHistory()?.past).toHaveLength(3);

    down(1, 280, 190);
    move(1, 300, 280);
    up(1, 320, 280);
    expect(fixtures()?.[1]).toMatchObject({
      wallAttach: { wallId: "upper", offset: 290 },
      side: 1,
    });
    down(1, 320, 190);
    move(1, 320, 275);
    up(1, 320, 380);
    expect(fixtures()?.[1]).toMatchObject({
      wallAttach: { wallId: "lower", offset: 290 },
      side: -1,
    });
    expect(fixtures()?.[0]).toEqual(original);
    expect(loadPersistedHistory()?.past).toHaveLength(5);
    fireEvent.click(button("Undo"));
    expect(fixtures()?.[1]).toMatchObject({
      wallAttach: { wallId: "upper", offset: 290 },
      side: 1,
    });
    fireEvent.click(button("Remove"));
    expect(fixtures()).toEqual([original]);
    fireEvent.click(button("Undo"));
    expect(fixtures()).toHaveLength(2);
  });

  it("fits a distant outdoor label and returns to that zoom with wheel and pinch", () => {
    const plan = {
      ...enclosedPlan(),
      labels: [
        {
          id: "terrace",
          text: "Outdoor Terrace",
          position: { x: 9500, y: -400 },
        },
      ],
    };
    setup({ plan });
    render(<CanvasControls />);
    act(() => useApp.getState().setCanvasSize({ width: 800, height: 600 }));
    fireEvent.click(screen.getByRole("button", { name: "Fit plan in view" }));
    const { scale, panX, panY } = view();
    const bounds = getPlanBounds(plan)!;
    expect(scale).toBeLessThan(MIN_SCALE);
    expect(bounds.minX * scale + panX).toBeGreaterThan(0);
    expect(bounds.minY * scale + panY).toBeGreaterThan(0);
    expect(bounds.maxX * scale + panX).toBeLessThan(800);
    expect(bounds.maxY * scale + panY).toBeLessThan(600);

    fireEvent.wheel(canvas, {
      deltaY: -250,
      clientX: 400,
      clientY: 300,
      metaKey: true,
    });
    expect(view().scale).toBeGreaterThan(scale);
    fireEvent.wheel(canvas, {
      deltaY: 250,
      clientX: 400,
      clientY: 300,
      metaKey: true,
    });
    expect(view().scale).toBeCloseTo(scale, 8);
    expect(view().panX).toBeCloseTo(panX);
    expect(view().panY).toBeCloseTo(panY);

    down(1, 200, 300);
    down(2, 600, 300);
    move(2, 700, 300);
    up(2, 700, 300);
    up(1, 200, 300);
    expect(view().scale).toBeGreaterThan(scale);

    down(1, 200, 300);
    down(2, 700, 300);
    move(2, 600, 300);
    up(2, 600, 300);
    up(1, 200, 300);
    expect(view().scale).toBeCloseTo(scale, 8);
    expect(view().panX).toBeCloseTo(panX);
    expect(view().panY).toBeCloseTo(panY);
  });

  describe("one finger runs the active tool's gesture", () => {
    it("draws a wall, as one undo step", () => {
      setup({ tool: "wall" });

      down(1, 100, 100);
      move(1, 300, 100);
      up(1, 300, 100);

      expect(walls()).toHaveLength(1);
      expect(walls()[0].a).toEqual({ x: 100, y: 100 });
      expect(walls()[0].b).toEqual({ x: 300, y: 100 });

      useApp.getState().undo();
      expect(walls()).toHaveLength(0);
    });

    it("pans with the Pan tool active", () => {
      setup({ tool: "pan" });

      down(1, 100, 100);
      move(1, 140, 190);
      up(1, 140, 190);

      expect(view().panX).toBeCloseTo(40);
      expect(view().panY).toBeCloseTo(90);
      expect(view().scale).toBe(DEFAULT_VIEW.scale);
    });

    it("saves a room name before a canvas press starts marquee selection", () => {
      setup({ tool: "select", plan: enclosedPlan() });
      render(<PropertiesPanel />);
      const room = () => canvas.querySelector('[data-layer="rooms"]');
      expect(room()?.textContent).toBe("12 m²");

      down(1, 260, 180);
      up(1, 261, 180);
      const name = "Cuisine & 茶室 <🏠>";
      const input = screen.getByRole("textbox", { name: "Room name" });
      act(() => input.focus());
      fireEvent.change(input, { target: { value: name } });
      expect(room()?.textContent).toBe("12 m²");

      down(1, 200, 150);
      fireEvent.blur(input);
      expect(room()?.textContent).toBe(`${name}12 m²`);
      expect(loadPersistedHistory()?.past).toHaveLength(1);
      expect(loadPersistedHistory()?.present.roomNames).toEqual([
        { anchor: { x: 200, y: 150 }, name },
      ]);

      move(1, 450, 350);
      up(1, 450, 350);
      expect(screen.queryByRole("textbox", { name: "Room name" })).toBeNull();
      expect(useApp.getState().selectedWalls).toEqual(new Set(["w2", "w3"]));
    });

    it("can choose, rename and clear a room from the keyboard with undo and redo", () => {
      setup({ tool: "select", plan: enclosedPlan() });
      render(<PropertiesPanel />);
      const oldName = "Dining room";
      const newName = "Study";
      const label = screen.getByRole("button", { name: "Room, 12 m²" });
      const focusOutline = () =>
        canvas.querySelector('[data-layer="room-focus"] polygon');
      act(() => label.focus());
      expect(focusOutline()?.getAttribute("points")).toBe(
        label.querySelector("polygon")?.getAttribute("points"),
      );
      expect(label.getAttribute("aria-pressed")).toBe("false");
      expect(screen.queryByRole("textbox", { name: "Room name" })).toBeNull();

      fireEvent.keyDown(label, { key: "Enter" });
      const input = screen.getByRole<HTMLInputElement>("textbox", {
        name: "Room name",
      });
      expect(document.activeElement).toBe(input);
      expect(focusOutline()).toBeNull();
      expect(label.getAttribute("aria-pressed")).toBe("true");

      const save = (value: string) => {
        fireEvent.change(input, { target: { value } });
        fireEvent.submit(input.closest("form")!);
      };
      save(oldName);
      expect(screen.getByRole("button", { name: `${oldName}, 12 m²` })).toBe(
        label,
      );
      save(newName);
      expect(screen.getByRole("button", { name: `${newName}, 12 m²` })).toBe(
        label,
      );

      save("");
      expect(document.activeElement).toBe(input);
      expect(label.getAttribute("aria-label")).toBe("Room, 12 m²");
      expect(input.value).toBe("");

      for (const value of [newName, oldName, ""]) {
        act(() => useApp.getState().undo());
        expect(label.getAttribute("aria-label")).toBe(
          `${value || "Room"}, 12 m²`,
        );
        expect(input.value).toBe(value);
      }
      for (const value of [oldName, newName, ""]) {
        act(() => useApp.getState().redo());
        expect(label.getAttribute("aria-label")).toBe(
          `${value || "Room"}, 12 m²`,
        );
        expect(input.value).toBe(value);
      }
    });

    it("names the surrounding and nested rooms separately by pointer and keyboard", () => {
      const plan = createInitialPlan();
      plan.walls = [
        wall(0, 0, 600, 0, "o1"),
        wall(600, 0, 600, 480, "o2"),
        wall(600, 480, 0, 480, "o3"),
        wall(0, 480, 0, 0, "o4"),
        wall(100, 80, 500, 80, "i1"),
        wall(500, 80, 500, 400, "i2"),
        wall(500, 400, 100, 400, "i3"),
        wall(100, 400, 100, 80, "i4"),
      ];
      setup({ tool: "select", plan });
      render(<PropertiesPanel />);
      const outer = screen.getByRole("button", { name: "Room, 28.8 m²" });
      const inner = screen.getByRole("button", { name: "Room, 12.8 m²" });
      expect(outer.querySelector("text")?.getAttribute("transform")).not.toBe(
        inner.querySelector("text")?.getAttribute("transform"),
      );
      const input = () =>
        screen.getByRole<HTMLInputElement>("textbox", { name: "Room name" });
      const save = (value: string) => {
        fireEvent.change(input(), { target: { value } });
        fireEvent.submit(input().closest("form")!);
      };

      down(1, 50, 240);
      up(1, 50, 240);
      expect(outer.getAttribute("aria-pressed")).toBe("true");
      expect(inner.getAttribute("aria-pressed")).toBe("false");
      save("Hall");

      fireEvent.keyDown(inner, { key: "Enter" });
      expect(input().value).toBe("");
      save("Study");
      const persisted = loadPersistedHistory()!.present;
      const imported = parsePlan(serializePlan(persisted));
      const rooms = detectRooms(imported.walls);
      expect(
        imported.roomNames?.map(({ anchor, name }) => [
          name,
          findRoomAt(rooms, anchor)?.area,
        ]),
      ).toEqual([
        ["Hall", 288000],
        ["Study", 128000],
      ]);
      act(() => useApp.getState().loadPlan(imported));
      fireEvent.keyDown(screen.getByRole("button", { name: "Hall, 28.8 m²" }), {
        key: "Enter",
      });
      expect(input().value).toBe("Hall");

      const svg = new DOMParser().parseFromString(
        buildExportSvg(imported).markup,
        "image/svg+xml",
      );
      const labels = [...svg.querySelectorAll('[data-layer="room-areas"] > g')];
      expect(
        labels.map(
          (label) =>
            label.querySelector('text[font-weight="600"]')?.textContent,
        ),
      ).toEqual(["Hall", "Study"]);
      expect(
        new Set(labels.map((label) => label.getAttribute("transform"))).size,
      ).toBe(2);
    });

    it("limits room name edits and preserves an existing long imported name", () => {
      const plan = enclosedPlan();
      const importedName = "A".repeat(6000);
      const anchor = { x: 200, y: 150 };
      plan.roomNames = [{ anchor, name: importedName }];
      setup({ tool: "select", plan: parsePlan(serializePlan(plan)) });
      render(<PropertiesPanel />);
      down(1, anchor.x, anchor.y);
      up(1, anchor.x, anchor.y);

      const input = screen.getByRole<HTMLInputElement>("textbox", {
        name: "Room name",
      });
      expect(input.value).toBe(importedName);
      expect(screen.queryByRole("alert")).toBeNull();

      const allowed = "🧑🏽‍🔧".repeat(MAX_ROOM_NAME_LENGTH);
      const tooLong = `${allowed}&`;
      fireEvent.change(input, { target: { value: tooLong } });
      expect(input.getAttribute("aria-invalid")).toBe("true");
      fireEvent.submit(input.closest("form")!);
      expect(input.value).toBe(tooLong);
      fireEvent.blur(input);
      expect(input.value).toBe(tooLong);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(loadPersistedHistory()?.past).toHaveLength(0);
      act(() => useApp.getState().setSelectedRoomName(tooLong));
      expect(useApp.getState().plan.roomNames).toEqual([
        { anchor, name: importedName },
      ]);

      fireEvent.change(input, { target: { value: allowed } });
      expect(input.hasAttribute("aria-invalid")).toBe(false);
      fireEvent.blur(input);
      expect(useApp.getState().plan.roomNames).toEqual([
        { anchor, name: allowed },
      ]);
      act(() => useApp.getState().undo());
      expect(input.value).toBe(importedName);
    });
  });

  describe("two fingers pan and zoom, whatever the tool", () => {
    it("pans on a two-finger drag with the Wall tool active", () => {
      setup({ tool: "wall" });

      down(1, 200, 200);
      down(2, 400, 200);
      move(1, 250, 230);
      move(2, 450, 230);
      up(1, 250, 230);
      up(2, 450, 230);

      expect(view().panX).toBeCloseTo(50);
      expect(view().panY).toBeCloseTo(30);
      // A pan is a viewport change only: no zoom, no wall drawn.
      expect(view().scale).toBeCloseTo(DEFAULT_VIEW.scale);
      expect(walls()).toHaveLength(0);
    });

    it("zooms about the finger midpoint on a pinch", () => {
      setup({ tool: "select" });

      down(1, 300, 400);
      down(2, 500, 400);
      // Spread symmetrically about (400, 400): distance 200 → 400.
      move(1, 200, 400);
      move(2, 600, 400);

      expect(view().scale).toBeCloseTo(2);
      // The world point under the midpoint stayed under it.
      expect((400 - view().panX) / view().scale).toBeCloseTo(400);
      expect((400 - view().panY) / view().scale).toBeCloseTo(400);

      up(1, 200, 400);
      up(2, 600, 400);
    });

    it("pans and zooms together in one gesture", () => {
      setup({ tool: "select" });

      down(1, 300, 400);
      down(2, 500, 400);
      // Midpoint slides to (500, 340) while the distance grows 200 → 300.
      move(1, 350, 340);
      move(2, 650, 340);

      expect(view().scale).toBeCloseTo(1.5);
      // The world point that was under (400, 400) is now under (500, 340).
      expect((500 - view().panX) / view().scale).toBeCloseTo(400);
      expect((340 - view().panY) / view().scale).toBeCloseTo(400);
    });

    it("abandons an in-progress wall draft instead of committing it", () => {
      setup({ tool: "wall" });

      down(1, 100, 100);
      move(1, 300, 100); // a wall drag is now in flight
      down(2, 500, 400); // ...and a second finger takes over

      up(1, 300, 100);
      up(2, 500, 400);

      expect(walls()).toHaveLength(0);
    });

    it("leaves the wall selected, not the junction, when it abandons a wall drag", () => {
      const plan = cornerPlan();
      setup({ tool: "select", plan });

      // Select the junction the two walls share, then grab w1's body — that
      // selects the wall, which deselects the junction.
      down(1, 400, 0);
      up(1, 400, 0);
      expect(useApp.getState().selectedConnectionPoint).toEqual({
        x: 400,
        y: 0,
      });

      down(1, 100, 0);
      move(1, 100, 60); // live preview: w1 slides 60cm down
      down(2, 500, 400); // ...and a second finger abandons the drag

      // Regression: rolling the drag back used to restore the junction
      // selection the wall grab had replaced, so the arrow keys moved the
      // junction while the highlighted wall stayed put.
      expect(useApp.getState().selectedConnectionPoint).toBeNull();
      fireEvent.keyDown(window, { key: "ArrowRight" });
      // The whole wall moved one grid step, dragging w2's shared end along.
      expect(walls()[0].a).toEqual({ x: 20, y: 0 });
      expect(walls()[0].b).toEqual({ x: 420, y: 0 });
      expect(walls()[1].a).toEqual({ x: 420, y: 0 });
      expect(walls()[1].b).toEqual({ x: 400, y: 300 });
    });

    it("leaves a leftover finger unable to draw after the pinch", () => {
      setup({ tool: "wall" });

      down(1, 200, 200);
      down(2, 400, 200);
      up(2, 400, 200); // one finger stays down
      move(1, 300, 300);
      up(1, 300, 300);

      expect(walls()).toHaveLength(0);
    });
  });

  describe("pointercancel does not leave the canvas stuck", () => {
    it("drops a wall draft without committing it", () => {
      setup({ tool: "wall" });

      down(1, 100, 100);
      move(1, 300, 100);
      cancel(1, 300, 100);

      expect(walls()).toHaveLength(0);

      // The abandoned draft doesn't chain into the next gesture either: the
      // following tap starts a fresh wall rather than closing the old one.
      down(1, 200, 200);
      up(1, 200, 200);
      expect(walls()).toHaveLength(0);
    });

    it("rolls back a live wall drag, adding no undo entry", () => {
      const plan = cornerPlan();
      setup({ tool: "select", plan });

      down(1, 100, 0); // grabs w1, which runs along y = 0
      move(1, 100, 60); // live preview: w1 slides 60cm down
      expect(walls()[0].a.y).toBeCloseTo(60);

      cancel(1, 100, 60);

      // Back where it started, with no history entry to undo.
      expect(useApp.getState().plan).toEqual(plan);
      expect(useApp.getState().liveDragItems).toBeNull();
      useApp.getState().undo();
      expect(useApp.getState().plan).toEqual(plan);
    });
  });

  describe("mouse and trackpad navigation", () => {
    beforeEach(() => {
      const platform = vi
        .spyOn(navigator, "platform", "get")
        .mockReturnValue("MacIntel");
      return () => platform.mockRestore();
    });

    it("pans with Space after choosing Wall and preserves keyboard button activation", () => {
      setupEditor({ tool: "select" });
      const wallButton = screen.getByRole("button", { name: "Wall" });
      wallButton.focus();
      fireEvent.click(wallButton);
      const space = { key: " ", code: "Space" };
      expect(fireEvent.keyDown(wallButton, space)).toBe(true);
      expect(fireEvent.keyUp(wallButton, space)).toBe(true);

      expect(fireEvent.keyDown(wallButton, space)).toBe(true);
      down(1, 200, 200, { pointerType: "mouse" });
      move(1, 250, 220, { pointerType: "mouse" });
      up(1, 250, 220, "mouse");
      expect(fireEvent.keyUp(wallButton, space)).toBe(false);

      expect(view()).toEqual({ scale: 1, panX: 50, panY: 20 });
      expect(walls()).toHaveLength(0);
    });

    it.each([
      "pointerup",
      "pointercancel",
      "blur",
    ])("preserves a pending wall endpoint when a Space pan ends with %s", (end) => {
      setup({ tool: "wall" });
      down(1, 100, 100, { pointerType: "mouse" });
      up(1, 100, 100, "mouse");

      fireEvent.keyDown(window, { key: " ", code: "Space" });
      down(1, 200, 200, { pointerType: "mouse" });
      move(1, 250, 220, { pointerType: "mouse" });
      if (end === "blur") {
        fireEvent.blur(window);
      } else {
        fireEvent.keyUp(window, { key: " ", code: "Space" });
        if (end === "pointercancel") cancel(1, 250, 220);
        else up(1, 250, 220, "mouse");
      }

      expect(view()).toEqual({ scale: 1, panX: 50, panY: 20 });
      expect(useApp.getState()).toMatchObject({
        tool: "wall",
        hasCanvasPointer: false,
        isPanning: false,
      });
      expect(walls()).toHaveLength(0);
      if (end === "blur") up(1, 250, 220, "mouse");
      down(1, 310, 120, { pointerType: "mouse" });
      up(1, 310, 120, "mouse");
      expect(walls()[0]).toMatchObject({
        a: { x: 100, y: 100 },
        b: { x: 260, y: 100 },
      });
    });

    it("uses unmodified wheel deltas to pan without changing zoom", () => {
      setup();

      expect(fireEvent.wheel(canvas, { deltaX: 35, deltaY: -20 })).toBe(false);
      expect(view()).toEqual({ scale: 1, panX: -35, panY: 20 });
      expect(walls()).toHaveLength(0);
    });

    it("applies the browser pinch scale about the cursor on Ctrl-marked wheel events", () => {
      setup();
      const pinch = (deltaY: number) =>
        fireEvent.wheel(canvas, {
          deltaY,
          clientX: 100,
          clientY: 200,
          ctrlKey: true,
        });

      const delta = 100 * Math.log(2);
      expect(pinch(-delta)).toBe(false);
      expect(view()).toEqual({ scale: 2, panX: -100, panY: -200 });
      pinch(delta);
      expect(view()).toEqual({ scale: 1, panX: 0, panY: 0 });
    });

    it("uses the regular wheel zoom rate while Control is held", () => {
      setup();
      fireEvent.keyDown(window, { key: "Control", ctrlKey: true });
      fireEvent.wheel(canvas, { deltaY: -100, ctrlKey: true });
      expect(view().scale).toBeCloseTo(Math.exp(0.1));

      fireEvent.keyUp(window, { key: "Control" });
      fireEvent.wheel(canvas, { deltaY: -10, ctrlKey: true });
      expect(view().scale).toBeCloseTo(Math.exp(0.2));
    });

    it("keeps the existing zoom rate for Firefox pinch deltas outside macOS", () => {
      vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
      setup();
      for (const deltaY of [-20, -30, -50]) {
        fireEvent.wheel(canvas, { deltaY, ctrlKey: true });
      }
      expect(view().scale).toBeCloseTo(Math.exp(0.1));
    });

    it.each([
      true,
      false,
    ])("resyncs Control on pointer movement after refocus (held: %s)", (ctrlKey) => {
      setup();
      fireEvent.keyDown(window, { key: "Control", ctrlKey: true });
      fireEvent.blur(window);
      fireEvent.focus(window);

      fireEvent.wheel(canvas, { deltaY: -100, ctrlKey: true });
      expect(view().scale).toBeCloseTo(Math.exp(0.1));

      fireEvent(
        canvas,
        pointerEvent("pointermove", 1, 100, 100, {
          buttons: 0,
          ctrlKey,
          pointerType: "mouse",
        }),
      );
      fireEvent.wheel(canvas, { deltaY: -100, ctrlKey: true });
      expect(view().scale).toBeCloseTo(Math.exp(ctrlKey ? 0.2 : 1.1));
    });

    it("restores pinch sensitivity after an unmodified wheel pan following refocus", () => {
      setup();
      fireEvent.keyDown(window, { key: "Control", ctrlKey: true });
      fireEvent.blur(window);
      fireEvent.focus(window);

      fireEvent.wheel(canvas, { deltaY: 20 });
      expect(view()).toEqual({ scale: 1, panX: 0, panY: -20 });
      fireEvent.wheel(canvas, { deltaY: -100 * Math.log(2), ctrlKey: true });
      expect(view().scale).toBeCloseTo(2);
    });

    it("resyncs a held Control key on click after refocus without pointer movement", () => {
      setup();
      fireEvent.blur(window);
      fireEvent.focus(window);
      for (const type of ["pointerdown", "pointerup"] as const) {
        fireEvent(
          canvas,
          pointerEvent(type, 1, 100, 100, {
            ctrlKey: true,
            pointerType: "mouse",
          }),
        );
      }

      fireEvent.wheel(canvas, { deltaY: -100, ctrlKey: true });
      expect(view().scale).toBeCloseTo(Math.exp(0.1));
    });

    it("zooms about the Safari gesture start point using the absolute scale", () => {
      setup();
      const gesture = (type: string, scale = 1) =>
        fireEvent(
          canvas,
          Object.assign(new Event(type, { cancelable: true }), {
            clientX: 100,
            clientY: 200,
            scale,
          }),
        );

      gesture("gesturestart");
      gesture("gesturechange", 1.2);
      gesture("gesturechange", 1.5);
      gesture("gestureend");
      expect(view()).toEqual({ scale: 1.5, panX: -50, panY: -100 });
    });

    it("still pans on a right-drag", () => {
      setup({ tool: "select" });

      down(1, 100, 100, { button: 2, buttons: 2 });
      move(1, 150, 120, { button: 2, buttons: 2 });
      up(1, 150, 120);

      expect(view().panX).toBeCloseTo(50);
      expect(view().panY).toBeCloseTo(20);
      expect(useApp.getState().isPanning).toBe(false);
    });

    it("still drags a wall and commits it as one undo step", () => {
      setup({ tool: "select", plan: cornerPlan() });

      down(1, 100, 0);
      move(1, 100, 60);
      up(1, 100, 60);

      expect(walls()[0].a.y).toBeCloseTo(60);
      useApp.getState().undo();
      expect(walls()[0].a.y).toBeCloseTo(0);
    });
  });
});

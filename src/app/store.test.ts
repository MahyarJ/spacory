import {
  type DoorItem,
  type Fixture,
  isWallFixture,
  type Plan,
  type Wall,
} from "@app/schema";
import { getPlanBounds } from "@geometry/bounds";
import { findConnectedEndpoints } from "@geometry/connectivity";
import { getFixtureGeometry } from "@geometry/fixtures";
import { getPointOnWall, getWallLength, MIN_WALL_LENGTH } from "@geometry/wall";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "../util/uid";
import { HISTORY_STORAGE_KEY, loadPersistedHistory } from "./persistence";
import { previewWallResize, useApp } from "./store";
import { MIN_SCALE } from "./viewport";

/** Minimal in-memory localStorage stand-in for the node test environment. */
function makeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => map.delete(k),
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function wall(
  id: string,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  thickness = 10,
): Wall {
  return { id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness };
}

function planWith(walls: Wall[], items: Plan["items"] = []): Plan {
  return {
    version: "1.3.0",
    meta: {
      name: "test",
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      measurementSystem: "metric",
      gridSize: 20,
    },
    walls,
    items,
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", makeStorage());
});

it("fits a tall wall in the canvas below the normal zoom floor", () => {
  const state = useApp.getState();
  const plan = planWith([wall("wall", 0, 0, 0, 2400)]);
  state.loadPlan(plan);
  state.setCanvasSize({ width: 390, height: 420 });

  state.fitView();

  const { scale, minScale, panY } = useApp.getState().view;
  const { minY, maxY } = getPlanBounds(plan)!;
  expect(scale).toBeLessThan(MIN_SCALE);
  expect(minScale).toBe(scale);
  expect(minY * scale + panY).toBeCloseTo(21);
  expect(maxY * scale + panY).toBeCloseTo(399);
});

function loadWithSelection(walls: Wall[], selected: string[]) {
  useApp.getState().loadPlan(planWith(walls));
  useApp.setState({ selectedWalls: new Set(selected) });
}

describe("basin attachments during wall edits", () => {
  const basin: Fixture = {
    id: "basin",
    type: "sink",
    wallAttach: { wallId: "divider", offset: 320, length: 60 },
    side: 1,
    depth: 50,
  };
  const state = useApp.getState;
  const fixture = () => state().plan.fixtures!.filter(isWallFixture)[0];
  const host = () =>
    state().plan.walls.find(
      (candidate) => candidate.id === fixture().wallAttach.wallId,
    )!;

  it("allocates fixture IDs distinct from imported wall IDs and other fixtures", () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    try {
      const wallId = uid("fixture");
      state().loadPlan(planWith([wall(wallId, 0, 0, 500, 0)]));
      for (const offset of [60, 300]) {
        state().placeFixture({
          wallAttach: { wallId, offset, length: 60 },
          side: 1,
        });
      }
      const { walls, fixtures } = state().plan;
      expect(fixtures).toHaveLength(2);
      expect(
        new Set([walls[0].id, ...fixtures!.map(({ id }) => id)]).size,
      ).toBe(3);
      expect(
        fixtures
          ?.filter(isWallFixture)
          .map(({ wallAttach }) => wallAttach.wallId),
      ).toEqual([wallId, wallId]);
    } finally {
      random.mockRestore();
    }
  });

  it("keeps the basin on its face as the host moves, splits, and merges", () => {
    state().loadPlan({
      ...planWith([wall("divider", 0, 100, 500, 100)]),
      fixtures: [basin],
    });
    state().selectWall("divider");
    state().beginLiveDrag();
    state().translateSelectionLive(0, 20);
    expect(getFixtureGeometry(fixture(), host()).back).toEqual({
      x: 350,
      y: 125,
    });
    state().commitPlan();

    state().addWall(wall("stem", 250, 120, 250, 300));
    expect(host().a).toEqual({ x: 250, y: 120 });
    expect(fixture().wallAttach.offset).toBe(70);
    expect(getFixtureGeometry(fixture(), host()).back).toEqual({
      x: 350,
      y: 125,
    });

    state().selectWall("stem");
    state().deleteSelected();
    expect(fixture()).toEqual(basin);
    expect(getFixtureGeometry(fixture(), host()).back).toEqual({
      x: 350,
      y: 125,
    });
    state().undo();
    expect(host().a).toEqual({ x: 250, y: 120 });
  });

  it("preserves the physical face when merging a reversed wall segment", () => {
    const reversed: Fixture = {
      ...basin,
      side: -1,
      wallAttach: { wallId: "right", offset: 120, length: 60 },
    };
    state().loadPlan({
      ...planWith([
        wall("divider", 0, 100, 250, 100),
        wall("right", 500, 100, 250, 100),
        wall("stem", 250, 100, 250, 300),
      ]),
      fixtures: [reversed],
    });
    const back = getFixtureGeometry(fixture(), host()).back;
    state().selectWall("stem");
    state().deleteSelected();
    expect(fixture()).toEqual(basin);
    expect(getFixtureGeometry(fixture(), host()).back).toEqual(back);
    state().selectWall("divider");
    state().deleteSelected();
    expect(state().plan.fixtures).toEqual([]);
    state().undo();
    expect(fixture()).toEqual(basin);
  });
});

it("can move a wall-backed cooktop from an older save onto a fitting cabinet", () => {
  const state = useApp.getState;
  const wall = {
    id: "host",
    a: { x: 0, y: 0 },
    b: { x: 200, y: 0 },
    thickness: 10,
  };
  const cooktop = {
    id: "cooktop",
    type: "hob",
    depth: 52,
    side: 1,
    wallAttach: { wallId: wall.id, offset: 40, length: 60 },
  } as const;
  state().loadPlan({
    ...planWith([wall]),
    fixtures: [cooktop],
    cabinets: [
      {
        id: "island",
        a: { x: 0, y: 100 },
        b: { x: 200, y: 100 },
        depth: 70,
        side: 1,
        upperCabinets: false,
      },
    ],
  });

  const move = { id: cooktop.id, back: { x: 80, y: 109 }, angle: 0 };
  expect(state().moveFixtureSelection([move])).toBeUndefined();
  const independent = { ...move, type: "hob", depth: 52, width: 60 };
  expect(state().plan.fixtures).toEqual([independent]);
  state().undo();
  expect(state().plan.fixtures).toEqual([cooktop]);
  state().redo();
  expect(state().plan.fixtures).toEqual([independent]);
});

describe("translateSelection", () => {
  it("keeps a moved cooktop inside a cabinet while preserving independent cabinet edits", () => {
    const state = useApp.getState;
    const cooktop = {
      id: "cooktop",
      type: "hob",
      back: { x: 80, y: 120 },
      width: 60,
      depth: 52,
      angle: 0,
    } as const;
    const cabinet = {
      id: "run",
      a: { x: 10, y: 120 },
      b: { x: 150, y: 120 },
      depth: 52,
      side: 1,
      upperCabinets: false,
    } as const;
    state().loadPlan({
      ...planWith([]),
      fixtures: [cooktop],
      cabinets: [cabinet],
    });
    state().selectFixture(cooktop.id);
    expect(state().translateSelection(0, 20)).toBe("cabinet");
    expect(state().plan.fixtures).toEqual([cooktop]);

    state().selectCabinet(cabinet.id, true);
    expect(state().translateSelection(0, 20)).toBeUndefined();
    expect(state().plan.fixtures?.[0]).toMatchObject({
      back: { x: 80, y: 140 },
    });
    expect(state().plan.cabinets?.[0].a.y).toBe(140);

    state().selectCabinet(cabinet.id);
    state().translateSelection(0, 20);
    expect(state().plan.fixtures?.[0]).toMatchObject({
      back: { x: 80, y: 140 },
    });
    expect(state().plan.cabinets?.[0].a.y).toBe(160);
  });

  it("moves a connected non-selected wall's shared endpoint along", () => {
    // w1: (0,0)-(100,0), w2 joined at (100,0): (100,0)-(100,100)
    loadWithSelection(
      [wall("w1", 0, 0, 100, 0), wall("w2", 100, 0, 100, 100)],
      ["w1"],
    );

    useApp.getState().translateSelection(10, 5);

    const walls = useApp.getState().plan.walls;
    const w1 = walls.find((w) => w.id === "w1");
    const w2 = walls.find((w) => w.id === "w2");
    expect(w1).toEqual(wall("w1", 10, 5, 110, 5));
    // w2's endpoint that was joined at (100,0) follows to (110,5); its other
    // endpoint is untouched.
    expect(w2?.a).toEqual({ x: 110, y: 5 });
    expect(w2?.b).toEqual({ x: 100, y: 100 });
  });

  it("does not cascade beyond the immediate shared endpoint", () => {
    // w1-w2 joined at (100,0); w2-w3 joined at w2's other endpoint (100,100).
    loadWithSelection(
      [
        wall("w1", 0, 0, 100, 0),
        wall("w2", 100, 0, 100, 100),
        wall("w3", 100, 100, 200, 100),
      ],
      ["w1"],
    );

    useApp.getState().translateSelection(10, 5);

    const w3 = useApp.getState().plan.walls.find((w) => w.id === "w3");
    // w3 is only joined to w2's far endpoint, not to the moved endpoint — untouched.
    expect(w3).toEqual(wall("w3", 100, 100, 200, 100));
  });

  it("does not collapse a wall translated by exactly its own length", () => {
    // Translating w1 by (100, 0) moves both its endpoints; the first-moved
    // endpoint must not be re-matched and moved again on the second pass.
    loadWithSelection([wall("w1", 0, 0, 100, 0)], ["w1"]);

    useApp.getState().translateSelection(100, 0);

    const w1 = useApp.getState().plan.walls.find((w) => w.id === "w1");
    expect(w1).toEqual(wall("w1", 100, 0, 200, 0));
  });

  it("leaves an unconnected wall untouched", () => {
    loadWithSelection(
      [wall("w1", 0, 0, 100, 0), wall("w2", 500, 500, 600, 500)],
      ["w1"],
    );

    useApp.getState().translateSelection(10, 5);

    expect(useApp.getState().plan.walls.find((w) => w.id === "w2")).toEqual(
      wall("w2", 500, 500, 600, 500),
    );
  });
});

describe("setSelectedWallLength", () => {
  it("keeps split wall IDs distinct from existing IDs when resizing an unsplit T stem", () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    const hostId = uid("wall");
    const state = useApp.getState();
    state.loadPlan(
      planWith(
        [wall(hostId, 0, 0, 400, 0), wall("stem", 200, 0, 200, 200)],
        [
          {
            id: "window",
            type: "window",
            wallAttach: { wallId: hostId, offset: 250, length: 80 },
            thickness: 18,
            props: {},
          },
        ],
      ),
    );
    state.selectWall("stem");
    try {
      state.setSelectedWallLength(150, "b");
    } finally {
      random.mockRestore();
    }
    const { walls, items } = useApp.getState().plan;
    expect(walls).toHaveLength(3);
    expect(new Set(walls.map(({ id }) => id)).size).toBe(3);
    const splitHost = walls.find(({ id }) => id === items[0].wallAttach.wallId);
    expect(splitHost).toMatchObject({
      a: { x: 200, y: 50 },
      b: { x: 400, y: 0 },
    });
    expect(items[0].wallAttach).toMatchObject({ offset: 50, length: 80 });
  });

  it("blocks shortening an unsplit host past an existing T contact", () => {
    const host = wall("host", 0, 0, 400, 0);
    const stem = wall("stem", 350, 0, 350, 200);
    loadWithSelection([host, stem], ["host"]);
    const before = useApp.getState().plan;
    const historyBefore = localStorage.getItem(HISTORY_STORAGE_KEY);

    expect(previewWallResize(before, host, 300, "a")).toBe("blocked-junction");
    useApp.getState().setSelectedWallLength(300, "a");
    expect(useApp.getState().plan).toBe(before);
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(historyBefore);

    useApp.getState().setSelectedWallLength(350, "a");
    expect(useApp.getState().plan.walls).toEqual([
      wall("host", 0, 0, 350, 0),
      stem,
    ]);
  });

  it("preserves a T-junction when splitting its host would create a wall under 1 cm", () => {
    const stem = wall("stem", 0.5, 0, 0.5, 200);
    loadWithSelection([wall("host", 0, 0, 400, 0), stem], ["stem"]);
    const before = useApp.getState().plan;
    const historyBefore = localStorage.getItem(HISTORY_STORAGE_KEY);

    expect(previewWallResize(before, stem, 150, "b")).toBe("blocked-junction");
    useApp.getState().setSelectedWallLength(150, "b");
    expect(useApp.getState().plan).toBe(before);
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(historyBefore);

    useApp.getState().setSelectedWallLength(150, "a");
    expect(useApp.getState().plan.walls).toEqual([
      before.walls[0],
      wall("stem", 0.5, 0, 0.5, 150),
    ]);
  });

  it("defaults to a centered resize when an endpoint junction and an unsplit T share the same wall", () => {
    loadWithSelection(
      [
        wall("host", 0, 0, 400, 0),
        wall("stem", 200, 0, 200, 200),
        wall("neighbor", 200, 200, 400, 200),
      ],
      ["stem"],
    );

    useApp.getState().setSelectedWallLength(150);

    const { walls } = useApp.getState().plan;
    expect(walls.find((w) => w.id === "stem")).toEqual(
      wall("stem", 200, 25, 200, 175),
    );
    expect(findConnectedEndpoints(walls, { x: 200, y: 25 })).toHaveLength(3);
    expect(walls.find((w) => w.id === "neighbor")).toEqual(
      wall("neighbor", 200, 175, 400, 200),
    );
  });

  it.each([
    false,
    true,
  ])("moves both host legs with a short T stem (already split: %s)", (split) => {
    const host = split
      ? [wall("host", 0, 0, 200, 0), wall("host-right", 200, 0, 400, 0)]
      : [wall("host", 0, 0, 400, 0)];
    const stem = wall("stem", 200, 0, 200, 200);
    loadWithSelection([...host, stem], ["stem"]);
    const before = useApp.getState().plan;
    const preview = previewWallResize(before, stem, 150, "b");
    const endpoints = (walls: Wall[]) => walls.map(({ a, b }) => [a, b]);
    const expected = endpoints([
      wall("host", 0, 0, 200, 50),
      wall("host-right", 200, 50, 400, 0),
      wall("stem", 200, 50, 200, 200),
    ]);
    expect(Array.isArray(preview) && endpoints(preview)).toEqual(expected);
    expect(useApp.getState().plan).toBe(before);

    useApp.getState().setSelectedWallLength(150, "b");
    expect(endpoints(useApp.getState().plan.walls)).toEqual(expected);
    useApp.getState().undo();
    expect(useApp.getState().plan).toEqual(before);
  });

  it("restores a 500 × 300 rectangle after resizing two opposite walls", () => {
    loadWithSelection(
      [
        wall("bottom", 0, 0, 400, 0),
        wall("right", 400, 0, 400, 300),
        wall("top", 400, 300, 0, 300),
        wall("left", 0, 300, 0, 0),
      ],
      ["bottom"],
    );
    const before = useApp.getState().plan;

    useApp.getState().setSelectedWallLength(500);
    const afterFirst = useApp.getState().plan;
    useApp.getState().selectWall("top");
    useApp.getState().setSelectedWallLength(500);

    expect(useApp.getState().plan.walls).toEqual([
      wall("bottom", -50, 0, 450, 0),
      wall("right", 450, 0, 450, 300),
      wall("top", 450, 300, -50, 300),
      wall("left", -50, 300, -50, 0),
    ]);
    useApp.getState().undo();
    expect(useApp.getState().plan).toEqual(afterFirst);
    useApp.getState().undo();
    expect(useApp.getState().plan).toEqual(before);
  });

  it.each([
    ["a", 0, 200],
    ["b", 200, 0],
  ] as const)("keeps the only joined endpoint %s fixed", (joined, ax, bx) => {
    const selected =
      joined === "a" ? wall("w1", 0, 0, 100, 0) : wall("w1", 100, 0, 0, 0);
    const neighbor = wall("w2", 0, 0, 0, 100);
    loadWithSelection([selected, neighbor], ["w1"]);
    useApp.getState().setSelectedWallLength(200);
    expect(useApp.getState().plan.walls).toEqual([
      wall("w1", ax, 0, bx, 0),
      neighbor,
    ]);
  });

  it.each([
    "center",
    "a",
    "b",
  ] as const)("preserves an opening's plan position with %s anchored", (anchor) => {
    const door: DoorItem = {
      id: "d1",
      type: "door",
      thickness: 10,
      wallAttach: { wallId: "w1", offset: 160, length: 80 },
      props: { hingeEdge: "start", swingSide: "outside" },
    };
    useApp
      .getState()
      .loadPlan(
        planWith(
          [
            wall("w1", 0, 0, 400, 0),
            wall("left", 0, 0, 0, 300),
            wall("right", 400, 0, 400, 300),
          ],
          [door],
        ),
      );
    useApp.setState({ selectedWalls: new Set(["w1"]) });

    useApp.getState().setSelectedWallLength(500, anchor);

    const { walls, items } = useApp.getState().plan;
    const { offset, length } = items[0].wallAttach;
    expect(getPointOnWall(walls[0], offset + length / 2)).toEqual({
      x: 200,
      y: 0,
    });
    expect(walls[0].a.x).toBe({ center: -50, a: 0, b: -100 }[anchor]);
  });

  it("clamps an opening after shrink and removes it only when it cannot fit", () => {
    const door: DoorItem = {
      id: "d1",
      type: "door",
      thickness: 10,
      wallAttach: { wallId: "w1", offset: 15, length: 80 },
      props: { hingeEdge: "start", swingSide: "outside" },
    };
    useApp.getState().loadPlan(planWith([wall("w1", 0, 0, 400, 0)], [door]));
    useApp.setState({ selectedWalls: new Set(["w1"]) });
    useApp.getState().setSelectedWallLength(200);
    expect(useApp.getState().plan.items[0].wallAttach.offset).toBe(0);
    useApp.getState().setSelectedWallLength(79);
    expect(useApp.getState().plan.items).toEqual([]);
  });

  it.each([
    ["a", 0, -50, 1],
    ["b", 400, 450, 2],
  ] as const)("follows a held junction at %s and nudges the same endpoints", (end, oldX, x, neighbor) => {
    loadWithSelection(
      [
        wall("w1", 0, 0, 400, 0),
        wall("left", 0, 0, 0, 300),
        wall("right", 400, 0, 400, 300),
      ],
      ["w1"],
    );
    useApp.getState().selectConnectionPoint({ x: oldX, y: 0 });
    useApp.setState({ selectedWalls: new Set(["w1"]) });

    useApp.getState().setSelectedWallLength(500);
    expect(useApp.getState().selectedConnectionPoint).toEqual({ x, y: 0 });
    useApp.getState().translateSelectedConnectionPoint(0, 20);
    const { walls } = useApp.getState().plan;
    expect(walls[0][end]).toEqual({ x, y: 20 });
    expect(walls[neighbor].a).toEqual({ x, y: 20 });
  });

  it("skips history for invalid, unchanged, or directionless resizes", () => {
    loadWithSelection(
      [wall("w1", 0, 0, 400, 0), wall("zero", 500, 500, 500, 500)],
      ["w1"],
    );
    const before = useApp.getState().plan;
    useApp.getState().setSelectedWallLength(MIN_WALL_LENGTH - 0.5);
    useApp.getState().setSelectedWallLength(Number.POSITIVE_INFINITY);
    useApp.getState().setSelectedWallLength(400);
    useApp.getState().selectWall("zero");
    useApp.getState().setSelectedWallLength(500);
    expect(useApp.getState().plan).toBe(before);
    expect(loadPersistedHistory()?.past).toHaveLength(0);
  });

  it.each([
    [200, 4],
    [203, 3],
  ])("previews the exact resize when a host wall is at x=%i", (hostX, wallCount) => {
    loadWithSelection(
      [
        wall("w1", 0, 0, 100, 0),
        wall("anchor", 0, -100, 0, 0),
        wall("host", hostX, -100, hostX, 100),
      ],
      ["w1"],
    );
    const plan = useApp.getState().plan;
    const preview = previewWallResize(plan, plan.walls[0], 200, "a");
    expect(preview).toHaveLength(wallCount);
    useApp.getState().setSelectedWallLength(200);
    const committed = useApp.getState().plan.walls;
    expect(committed[0]).toEqual(wall("w1", 0, 0, 200, 0));
    const endpoints = (w: Wall) => [w.a, w.b];
    expect(Array.isArray(preview) && preview.map(endpoints)).toEqual(
      committed.map(endpoints),
    );
  });
});

describe("live drag item reconciliation", () => {
  function attachedDoor(
    offset: number,
    length: number,
    wallId = "w1",
  ): DoorItem {
    return {
      id: "d1",
      type: "door",
      thickness: 10,
      wallAttach: { wallId, offset, length },
      props: { hingeEdge: "start", swingSide: "outside" },
    };
  }

  it("translateSelectionLive clamps an item on a following wall as it shrinks", () => {
    // w1 selected: (0,0)-(100,0). w2 not selected, joined at (100,0):
    // (100,0)-(100,100), length 100, with a door flush at its far end.
    // Translating w1 down by 50 drags the shared endpoint to (100,50),
    // shrinking w2 to length 50 — the door no longer fits at offset 60.
    const door = attachedDoor(60, 40, "w2");
    useApp
      .getState()
      .loadPlan(
        planWith(
          [wall("w1", 0, 0, 100, 0), wall("w2", 100, 0, 100, 100)],
          [door],
        ),
      );
    useApp.setState({ selectedWalls: new Set(["w1"]) });

    useApp.getState().translateSelectionLive(0, 50);

    const w2 = useApp.getState().plan.walls.find((w) => w.id === "w2");
    expect(w2?.a).toEqual({ x: 100, y: 50 });
    expect(useApp.getState().plan.items[0].wallAttach.offset).toBe(10);
    expect(useApp.getState().plan.items[0].wallAttach.length).toBe(40);
  });

  it("translateSelectedConnectionPointLive clamps an attached item while dragging, without committing history", () => {
    // w1: (0,0)-(100,0), door flush at the far end. Dragging endpoint `b`
    // inward to (70,0) shrinks the wall to 70 live; the door (offset 60,
    // length 40) no longer fits and must clamp to offset 30.
    const door = attachedDoor(60, 40);
    useApp.getState().loadPlan(planWith([wall("w1", 0, 0, 100, 0)], [door]));
    useApp.getState().selectConnectionPoint({ x: 100, y: 0 });

    useApp.getState().translateSelectedConnectionPointLive(-30, 0);

    const w1 = useApp.getState().plan.walls.find((w) => w.id === "w1");
    expect(w1?.b).toEqual({ x: 70, y: 0 });
    expect(useApp.getState().plan.items[0].wallAttach.offset).toBe(30);
    expect(useApp.getState().plan.items[0].wallAttach.length).toBe(40);

    // The live path must not push a new undo-history entry: `loadPlan` starts
    // a fresh (empty) history, so `undo()` here is a no-op if (and only if)
    // the live drag didn't commit — the shrunk/clamped state must survive it.
    useApp.getState().undo();
    expect(useApp.getState().plan.walls.find((w) => w.id === "w1")?.b).toEqual({
      x: 70,
      y: 0,
    });
    expect(useApp.getState().plan.items[0].wallAttach.offset).toBe(30);
  });

  it("translateSelectedConnectionPointLive removes an item that no longer fits, live", () => {
    // Shrinking w1 to 30 leaves no room for a 40-long door — must be removed
    // during the drag itself, not just on drop.
    const door = attachedDoor(0, 40);
    useApp.getState().loadPlan(planWith([wall("w1", 0, 0, 100, 0)], [door]));
    useApp.getState().selectConnectionPoint({ x: 100, y: 0 });

    useApp.getState().translateSelectedConnectionPointLive(-70, 0);

    expect(useApp.getState().plan.items).toHaveLength(0);
  });

  it("reappears a mid-drag-removed item when the same gesture regrows the wall", () => {
    // w1: (0,0)-(100,0), door at offset 0 length 40. Shrinking to 30 (< 40)
    // removes it live; regrowing back past 40 within the same gesture must
    // bring it back rather than leaving it gone until a post-release Undo.
    const door = attachedDoor(0, 40);
    useApp.getState().loadPlan(planWith([wall("w1", 0, 0, 100, 0)], [door]));
    useApp.getState().selectConnectionPoint({ x: 100, y: 0 });
    useApp.getState().beginLiveDrag();

    // Tick 1: drag `b` in to (30,0) — wall length 30, door dropped.
    useApp.getState().translateSelectedConnectionPointLive(-70, 0);
    expect(useApp.getState().plan.items).toHaveLength(0);

    // Tick 2: reverse and drag back out to (100,0) — wall length 100 again.
    useApp.getState().translateSelectedConnectionPointLive(70, 0);
    expect(useApp.getState().plan.items).toHaveLength(1);
    expect(useApp.getState().plan.items[0].wallAttach.offset).toBe(0);
    expect(useApp.getState().plan.items[0].wallAttach.length).toBe(40);
  });

  it("restores a clamped item to its exact pre-drag offset when the gesture regrows the wall", () => {
    // Door at offset 50 length 40 fits a 100-wall ([50,90]). Shrink to 70 →
    // clamps to offset 30; regrow back to 100 within the same gesture must
    // restore the exact pre-drag offset 50, not leave it drifted at 30.
    const door = attachedDoor(50, 40);
    useApp.getState().loadPlan(planWith([wall("w1", 0, 0, 100, 0)], [door]));
    useApp.getState().selectConnectionPoint({ x: 100, y: 0 });
    useApp.getState().beginLiveDrag();

    // Tick 1: shrink to 70 — opening [50,90] no longer fits, clamps to 30.
    useApp.getState().translateSelectedConnectionPointLive(-30, 0);
    expect(useApp.getState().plan.items[0].wallAttach.offset).toBe(30);

    // Tick 2: regrow back to 100 — must snap back to the exact pre-drag offset.
    useApp.getState().translateSelectedConnectionPointLive(30, 0);
    expect(useApp.getState().plan.walls.find((w) => w.id === "w1")?.b).toEqual({
      x: 100,
      y: 0,
    });
    expect(useApp.getState().plan.items[0].wallAttach.offset).toBe(50);
    expect(useApp.getState().plan.items[0].wallAttach.length).toBe(40);
  });

  it("commitPlan clears the pre-drag snapshot so the next gesture starts fresh", () => {
    const door = attachedDoor(50, 40);
    useApp.getState().loadPlan(planWith([wall("w1", 0, 0, 100, 0)], [door]));
    useApp.getState().selectConnectionPoint({ x: 100, y: 0 });
    useApp.getState().beginLiveDrag();
    useApp.getState().translateSelectedConnectionPointLive(-30, 0);
    useApp.getState().commitPlan();

    expect(useApp.getState().liveDragItems).toBeNull();
  });

  it("cancelLiveDrag puts the connection-point selection back with the rolled-back plan", () => {
    // Regression: an abandoned junction drag (pointercancel, or a second finger
    // turning it into a pan/pinch) rolled the plan back but left
    // `selectedConnectionPoint` where the finger dragged it — so the handle drew
    // in empty space and the next nudge re-derived an empty endpoint set from
    // the stale coordinate, silently moving nothing.
    useApp
      .getState()
      .loadPlan(
        planWith([wall("w1", 0, 0, 400, 0), wall("w2", 400, 0, 400, 300)]),
      );
    useApp.getState().selectConnectionPoint({ x: 400, y: 0 });
    useApp.getState().beginLiveDrag();
    useApp.getState().translateSelectedConnectionPointLive(50, 60);

    useApp.getState().cancelLiveDrag();

    expect(useApp.getState().selectedConnectionPoint).toEqual({
      x: 400,
      y: 0,
    });
    // The selection is usable again: a nudge moves the whole junction.
    useApp.getState().translateSelectedConnectionPoint(10, 0);
    const walls = useApp.getState().plan.walls;
    expect(walls.find((w) => w.id === "w1")?.b).toEqual({ x: 410, y: 0 });
    expect(walls.find((w) => w.id === "w2")?.a).toEqual({ x: 410, y: 0 });
  });
});

describe("connection-point drag snapping onto unrelated junctions", () => {
  it("does not weld an unrelated junction's walls in when the live drag merely transits over its coordinate", () => {
    // Junction A: w1.b / w2.a at (100, 0). Junction B (unrelated): w3.a at
    // (100, 100), joined to w4. Dragging A up by 100 makes its live position
    // pass exactly through B's coordinate mid-gesture — w3/w4 must stay put.
    useApp
      .getState()
      .loadPlan(
        planWith([
          wall("w1", 0, 0, 100, 0),
          wall("w2", 100, 0, 200, 0),
          wall("w3", 100, 100, 200, 100),
          wall("w4", 100, 100, 100, 200),
        ]),
      );
    useApp.getState().selectConnectionPoint({ x: 100, y: 0 });

    useApp.getState().translateSelectedConnectionPointLive(0, 100);

    const walls = useApp.getState().plan.walls;
    expect(walls.find((w) => w.id === "w1")?.b).toEqual({ x: 100, y: 100 });
    expect(walls.find((w) => w.id === "w2")?.a).toEqual({ x: 100, y: 100 });
    // Junction B's walls are untouched, even though A now sits on B's coordinate.
    expect(walls.find((w) => w.id === "w3")?.a).toEqual({ x: 100, y: 100 });
    expect(walls.find((w) => w.id === "w4")?.a).toEqual({ x: 100, y: 100 });

    // Continuing past B and back off it must not have picked up its walls.
    useApp.getState().translateSelectedConnectionPointLive(0, 50);
    const after = useApp.getState().plan.walls;
    expect(after.find((w) => w.id === "w1")?.b).toEqual({ x: 100, y: 150 });
    expect(after.find((w) => w.id === "w3")?.a).toEqual({ x: 100, y: 100 });
    expect(after.find((w) => w.id === "w4")?.a).toEqual({ x: 100, y: 100 });
  });

  it("still welds on an intentional drop onto another junction's coordinate", () => {
    // Dropping A exactly onto B's coordinate is the existing, intentional
    // merge behavior: it falls out of the shared-coordinate data model at
    // commit time, not a re-derived live membership set.
    useApp
      .getState()
      .loadPlan(
        planWith([
          wall("w1", 0, 0, 100, 0),
          wall("w2", 100, 0, 200, 0),
          wall("w3", 100, 100, 200, 100),
        ]),
      );
    useApp.getState().selectConnectionPoint({ x: 100, y: 0 });

    useApp.getState().translateSelectedConnectionPointLive(0, 100);
    useApp.getState().commitPlan();

    const walls = useApp.getState().plan.walls;
    expect(walls.find((w) => w.id === "w1")?.b).toEqual({ x: 100, y: 100 });
    expect(walls.find((w) => w.id === "w2")?.a).toEqual({ x: 100, y: 100 });
    // w1/w2's dropped endpoint now shares w3's coordinate: connected per the
    // data model (getConnectionPoints/findConnectedEndpoints match by coord).
    expect(walls.find((w) => w.id === "w3")?.a).toEqual({ x: 100, y: 100 });
  });

  it("moves the newly-welded junction's walls together on a nudge right after a merge drop", () => {
    // Regression: dropping A onto B's coordinate welds them, but the
    // selection stays live (no re-click). A subsequent nudge must move the
    // whole merged junction (w1/w2/w3), not just A's grab-time set (w1/w2) —
    // otherwise the nudge silently un-welds the junction just created.
    useApp
      .getState()
      .loadPlan(
        planWith([
          wall("w1", 0, 0, 100, 0),
          wall("w2", 100, 0, 200, 0),
          wall("w3", 100, 100, 200, 100),
        ]),
      );
    useApp.getState().selectConnectionPoint({ x: 100, y: 0 });

    useApp.getState().translateSelectedConnectionPointLive(0, 100);
    useApp.getState().commitPlan();

    useApp.getState().translateSelectedConnectionPoint(10, 0);

    const walls = useApp.getState().plan.walls;
    expect(walls.find((w) => w.id === "w1")?.b).toEqual({ x: 110, y: 100 });
    expect(walls.find((w) => w.id === "w2")?.a).toEqual({ x: 110, y: 100 });
    expect(walls.find((w) => w.id === "w3")?.a).toEqual({ x: 110, y: 100 });
  });

  it("moves the newly-welded junction's walls together on a second nudge across a weld", () => {
    // Regression: same staleness as the merge-drop case above, but reached via
    // two plain nudges (no live drag) — the first nudge welds A onto B's
    // coordinate via commit() directly, and the second nudge must move the
    // whole merged junction, not just A's grab-time set.
    useApp
      .getState()
      .loadPlan(
        planWith([
          wall("w1", 0, 0, 100, 0),
          wall("w2", 100, 0, 200, 0),
          wall("w3", 100, 100, 200, 100),
        ]),
      );
    useApp.getState().selectConnectionPoint({ x: 100, y: 0 });

    useApp.getState().translateSelectedConnectionPoint(0, 100);
    useApp.getState().translateSelectedConnectionPoint(10, 0);

    const walls = useApp.getState().plan.walls;
    expect(walls.find((w) => w.id === "w1")?.b).toEqual({ x: 110, y: 100 });
    expect(walls.find((w) => w.id === "w2")?.a).toEqual({ x: 110, y: 100 });
    expect(walls.find((w) => w.id === "w3")?.a).toEqual({ x: 110, y: 100 });
  });

  it("clears the connection-point selection on undo so a following nudge can't drag the wrong walls", () => {
    // Regression: nudging A onto B's coordinate welds them and re-derives the
    // selection to the merged set, but undo reverts the plan underneath that
    // selection. If the (now stale) selection survived, a following nudge
    // could match it against an unrelated junction at the same coordinate, or
    // silently drag nothing/the wrong walls — so undo drops the selection.
    useApp
      .getState()
      .loadPlan(
        planWith([
          wall("w1", 0, 0, 100, 0),
          wall("w2", 100, 0, 200, 0),
          wall("w3", 100, 100, 200, 100),
        ]),
      );
    useApp.getState().selectConnectionPoint({ x: 100, y: 0 });

    useApp.getState().translateSelectedConnectionPoint(0, 100);
    useApp.getState().undo();

    expect(useApp.getState().selectedConnectionPoint).toBeNull();
    expect(useApp.getState().selectedConnectionPointEndpoints).toEqual([]);

    // A nudge with no selection is a no-op — no wall moves.
    useApp.getState().translateSelectedConnectionPoint(10, 0);
    const walls = useApp.getState().plan.walls;
    expect(walls.find((w) => w.id === "w1")?.b).toEqual({ x: 100, y: 0 });
    expect(walls.find((w) => w.id === "w2")?.a).toEqual({ x: 100, y: 0 });
    expect(walls.find((w) => w.id === "w3")?.a).toEqual({ x: 100, y: 100 });
  });

  it("clears the connection-point selection on loadPlan so a following nudge can't drag the wrong walls", () => {
    // Regression: a held connection-point selection references wall ids by id,
    // not by identity. If a newly loaded plan happens to reuse those same ids
    // (very plausible: ids are read verbatim from the saved JSON), a stale
    // selection would silently translate whichever walls in the *new* plan
    // match those ids instead of being a no-op — so loadPlan drops it.
    useApp
      .getState()
      .loadPlan(
        planWith([wall("w1", 0, 0, 100, 0), wall("w2", 100, 0, 200, 0)]),
      );
    useApp.getState().selectConnectionPoint({ x: 100, y: 0 });

    useApp
      .getState()
      .loadPlan(
        planWith([wall("w1", 0, 0, 100, 100), wall("w2", 100, 100, 200, 100)]),
      );

    expect(useApp.getState().selectedConnectionPoint).toBeNull();
    expect(useApp.getState().selectedConnectionPointEndpoints).toEqual([]);

    // A nudge with no selection is a no-op — no wall moves.
    useApp.getState().translateSelectedConnectionPoint(10, 0);
    const walls = useApp.getState().plan.walls;
    expect(walls.find((w) => w.id === "w1")?.b).toEqual({ x: 100, y: 100 });
    expect(walls.find((w) => w.id === "w2")?.a).toEqual({ x: 100, y: 100 });
  });
});

describe("mid-span wall splitting on commit", () => {
  it("rejects an explicitly supplied wall ID that is already in the plan", () => {
    const state = useApp.getState();
    const before = planWith([wall("same", 0, 0, 100, 0)]);
    state.loadPlan(before);
    const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
    expect(state.addWall(wall("same", 0, 120, 100, 120))).toMatchObject({
      ok: false,
      error: expect.stringContaining("same"),
    });
    expect(useApp.getState().plan).toBe(before);
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(saved);
  });

  it("splits the host and welds the endpoint when a wall is drawn onto its span", () => {
    // The headline case: an existing wall along y=0, then a new wall drawn down
    // from a point 3cm off its centreline (inside its 10cm-thick body).
    useApp.getState().loadPlan(planWith([wall("host", 0, 0, 200, 0)]));

    useApp.getState().addWall(wall("t", 100, 3, 100, 80));

    const walls = useApp.getState().plan.walls;
    // The host is split in two at the touch point, keeping its id for the first.
    expect(walls).toHaveLength(3);
    expect(walls.find((w) => w.id === "host")).toEqual(
      wall("host", 0, 0, 100, 0),
    );
    // The drawn wall's endpoint is welded exactly onto the projection, so all
    // three ends now share one coordinate — an ordinary junction.
    expect(walls.find((w) => w.id === "t")?.a).toEqual({ x: 100, y: 0 });
    expect(findConnectedEndpoints(walls, { x: 100, y: 0 })).toHaveLength(3);
  });

  it("moves all three walls together when the new junction is dragged", () => {
    // Proves the split produces a junction the *existing* features act on: no
    // new code path drags a T-junction, it works off the shared coordinate.
    useApp.getState().loadPlan(planWith([wall("host", 0, 0, 200, 0)]));
    useApp.getState().addWall(wall("t", 100, 0, 100, 80));

    useApp.getState().selectConnectionPoint({ x: 100, y: 0 });
    useApp.getState().translateSelectedConnectionPoint(0, 20);

    const walls = useApp.getState().plan.walls;
    expect(walls.find((w) => w.id === "host")?.b).toEqual({ x: 100, y: 20 });
    expect(walls.find((w) => w.id === "t")?.a).toEqual({ x: 100, y: 20 });
    const second = walls.find((w) => w.id !== "host" && w.id !== "t");
    expect(second?.a).toEqual({ x: 100, y: 20 });
    expect(second?.b).toEqual({ x: 200, y: 0 });
  });

  it("restores the unsplit host in a single undo", () => {
    useApp.getState().loadPlan(planWith([wall("host", 0, 0, 200, 0)]));
    useApp.getState().addWall(wall("t", 100, 0, 100, 80));
    expect(useApp.getState().plan.walls).toHaveLength(3);

    useApp.getState().undo();

    expect(useApp.getState().plan.walls).toEqual([wall("host", 0, 0, 200, 0)]);
  });

  it("re-attaches the host's opening to the segment that holds it", () => {
    const door: DoorItem = {
      id: "d1",
      type: "door",
      thickness: 10,
      wallAttach: { wallId: "host", offset: 140, length: 20 },
      props: { hingeEdge: "start", swingSide: "outside" },
    };
    useApp.getState().loadPlan(planWith([wall("host", 0, 0, 200, 0)], [door]));

    useApp.getState().addWall(wall("t", 100, 0, 100, 80));

    const [item] = useApp.getState().plan.items;
    const second = useApp
      .getState()
      .plan.walls.find((w) => w.id !== "host" && w.id !== "t");
    expect(item.wallAttach.wallId).toBe(second?.id);
    expect(item.wallAttach.offset).toBe(40);
    expect(item.wallAttach.length).toBe(20);
  });

  it("keeps a wall drawn across a thick host, rather than collapsing it", () => {
    // Regression: both ends of the stub sit inside the 40cm-thick host's body
    // and project to the same point, so welding both committed a zero-length
    // wall — the wall the user had just drawn simply vanished.
    useApp.getState().loadPlan(planWith([wall("host", 0, 0, 300, 0, 40)]));

    useApp.getState().addWall(wall("stub", 150, -15, 150, 15));

    expect(useApp.getState().plan.walls).toEqual([
      wall("host", 0, 0, 300, 0, 40),
      wall("stub", 150, -15, 150, 15),
    ]);
  });

  it("never leaves two coincident walls after a single draw", () => {
    // Regression: the drawn end welds onto "v1" and splits it — a real T. But
    // that weld left the drawn wall slanted, so "v1"'s upper segment's own `b`
    // then sat inside the drawn wall's body and welded too, leaving the same
    // ~20cm span as two walls: two length labels, and deleting the one you can
    // see leaves its twin behind. Walls already sharing a junction are joined,
    // so a further touch between them is an overlap, not a new T.
    useApp.getState().loadPlan(planWith([wall("v1", 0, 0, 0, 200, 40)]));

    useApp.getState().addWall(wall("drawn", 8, 300, 8, 180));

    const walls = useApp.getState().plan.walls;
    const spans = walls.map((w) =>
      [w.a.x, w.a.y, w.b.x, w.b.y]
        .map((n) => n.toFixed(3))
        .sort()
        .join(),
    );
    expect(new Set(spans).size).toBe(spans.length);
    // The genuine T survives: "v1" split at (0,180) with its top 20cm intact.
    expect(walls).toHaveLength(3);
    expect(walls.find((w) => w.id === "v1")).toEqual(
      wall("v1", 0, 0, 0, 180, 40),
    );
    expect(findConnectedEndpoints(walls, { x: 0, y: 180 })).toHaveLength(3);
  });

  it("does not take apart a corner the user drew when a later wall welds", () => {
    // Draw a wall, a second from its corner, a third from that second's far
    // end. The third's start sits inside the first's 40cm body, so it welds
    // onto its centreline — and the corner the user drew it *from* used to be
    // left behind, because only the end detected as touching moved. Joining one
    // wall silently disconnected another, which is the drift #96 exists to stop.
    useApp.getState().loadPlan(planWith([]));
    useApp.getState().addWall(wall("w0", 280, 40, 280, 300, 40));
    useApp.getState().addWall(wall("w1", 280, 40, 300, 280, 20));
    useApp.getState().addWall(wall("w2", 300, 280, 60, 120, 7));

    const walls = useApp.getState().plan.walls;
    const w1 = walls.find((w) => w.id === "w1");
    const w2 = walls.find((w) => w.id === "w2");
    // Wherever the split leaves them, the two ends drawn on one coordinate are
    // still on one coordinate — the junction has as many members as before.
    expect(w1?.b).toEqual(w2?.a);
    expect(findConnectedEndpoints(walls, w2?.a ?? { x: 0, y: 0 }).length).toBe(
      2,
    );
  });

  it("does not split mid-gesture — only when the drag is committed", () => {
    // A live drag preview bypasses commit(), so dragging a wall's end onto
    // another wall's span leaves the host whole until the gesture is released.
    useApp
      .getState()
      .loadPlan(
        planWith([wall("host", 0, 0, 200, 0), wall("t", 100, 60, 100, 140)]),
      );
    useApp.getState().beginLiveDrag();

    useApp
      .getState()
      .moveWallEndpointLive({ wallId: "t", end: "a" }, { x: 100, y: 0 });
    expect(useApp.getState().plan.walls).toHaveLength(2);

    useApp.getState().commitPlan();
    expect(useApp.getState().plan.walls).toHaveLength(3);
  });

  it("keeps the split host selected, as its first segment", () => {
    loadWithSelection([wall("host", 0, 0, 200, 0)], ["host"]);

    useApp.getState().addWall(wall("t", 100, 0, 100, 80));

    expect(useApp.getState().selectedWalls.has("host")).toBe(true);
    expect(useApp.getState().plan.walls.find((w) => w.id === "host")).toEqual(
      wall("host", 0, 0, 100, 0),
    );
  });

  it("keeps the dragged junction selected on the split point after the drop", () => {
    // Regression: the split welds the dropped endpoint onto the host's
    // centreline, so the coordinate the selection was tracking no longer
    // exists. Left unfollowed, the handle stays selected at (100, 3) with an
    // empty endpoint set — visibly selected but dead, moving nothing.
    useApp
      .getState()
      .loadPlan(
        planWith([wall("host", 0, 0, 200, 0), wall("t", 100, 60, 100, 140)]),
      );
    useApp.getState().selectConnectionPoint({ x: 100, y: 60 });
    useApp.getState().beginLiveDrag();
    useApp.getState().translateSelectedConnectionPointLive(0, -57);
    useApp.getState().commitPlan();

    expect(useApp.getState().selectedConnectionPoint).toEqual({ x: 100, y: 0 });
    expect(useApp.getState().selectedConnectionPointEndpoints).toHaveLength(3);

    // …and the handle still works: the next nudge moves the whole junction.
    useApp.getState().translateSelectedConnectionPoint(0, 20);
    const walls = useApp.getState().plan.walls;
    expect(walls.find((w) => w.id === "host")?.b).toEqual({ x: 100, y: 20 });
    expect(walls.find((w) => w.id === "t")?.a).toEqual({ x: 100, y: 20 });
    expect(walls.find((w) => w.id !== "host" && w.id !== "t")?.a).toEqual({
      x: 100,
      y: 20,
    });
  });

  it("keeps the junction selected on the split point after a keyboard nudge", () => {
    // Same desync via the arrow-key path, which re-derives the selection from
    // the nudged coordinate rather than the committed one.
    useApp
      .getState()
      .loadPlan(
        planWith([wall("host", 0, 0, 200, 0), wall("t", 100, 60, 100, 140)]),
      );
    useApp.getState().selectConnectionPoint({ x: 100, y: 60 });

    useApp.getState().translateSelectedConnectionPoint(0, -57);

    expect(useApp.getState().selectedConnectionPoint).toEqual({ x: 100, y: 0 });
    expect(useApp.getState().selectedConnectionPointEndpoints).toHaveLength(3);
  });

  it("follows the weld when a drawn wall welds the selected junction onto it", () => {
    // Regression: `addWall` discarded commit()'s welds, so drawing a wall past a
    // selected junction left the selection at its pre-weld coordinate — an
    // invisible handle (no endpoint sits there any more) that arrow keys still
    // move, un-welding the junction the draw had just created.
    useApp
      .getState()
      .loadPlan(
        planWith([wall("w1", 0, 0, 100, 0), wall("w2", 100, 0, 100, 100)]),
      );
    useApp.getState().selectConnectionPoint({ x: 100, y: 0 });

    useApp.getState().addWall(wall("drawn", 0, 3, 300, 3));

    expect(useApp.getState().selectedConnectionPoint).toEqual({ x: 100, y: 3 });
    expect(useApp.getState().selectedConnectionPointEndpoints).toHaveLength(4);

    // …and the handle still works: the next nudge moves the whole junction
    // rather than pulling two of its walls back off the split point.
    useApp.getState().translateSelectedConnectionPoint(0, 20);
    const at = { x: 100, y: 23 };
    const walls = useApp.getState().plan.walls;
    expect(walls.find((w) => w.id === "w1")?.b).toEqual(at);
    expect(walls.find((w) => w.id === "w2")?.a).toEqual(at);
    expect(walls.find((w) => w.id === "drawn")?.b).toEqual(at);
    expect(walls.find((w) => !["w1", "w2", "drawn"].includes(w.id))?.a).toEqual(
      at,
    );
  });

  it.each([
    "toggleSelectedDoorHingeEdge",
    "toggleSelectedDoorSwingSide",
  ] as const)("leaves junctions and history alone when %s has no selected door", (toggle) => {
    const plan = planWith([
      wall("host", 0, 0, 200, 0),
      wall("t", 100, 3, 100, 100),
      wall("u", 100, 3, 180, 60),
    ]);
    const state = useApp.getState();
    state.loadPlan(plan);
    state.selectConnectionPoint({ x: 100, y: 3 });

    state[toggle]();

    expect(useApp.getState().plan.walls).toEqual(plan.walls);
    expect(useApp.getState().selectedConnectionPoint).toEqual({ x: 100, y: 3 });
    expect(useApp.getState().selectedConnectionPointEndpoints).toHaveLength(2);
    expect(loadPersistedHistory()?.past).toHaveLength(0);
  });

  it("does not re-split across successive commits", () => {
    useApp.getState().loadPlan(planWith([wall("host", 0, 0, 200, 0)]));
    useApp.getState().addWall(wall("t", 100, 3, 100, 80));
    const afterSplit = useApp.getState().plan.walls;

    useApp.getState().addWall(wall("far", 500, 500, 600, 500));

    expect(useApp.getState().plan.walls.slice(0, 3)).toEqual(afterSplit);
  });

  it("settles a thick-wall plan instead of grinding it on every commit", () => {
    // Regression: at the 40cm preset the detection band is 20cm, wide enough to
    // swallow a coordinate that is already a junction. Welding it dragged the
    // walls meeting there onto the new host's centreline, which created fresh
    // touches, and the pass was applied anyway — three grid-snapped draws
    // committed as 27 walls, and every later commit roughly doubled that.
    useApp.getState().loadPlan(planWith([]));
    useApp.getState().addWall(wall("a", 140, 120, 260, 120, 40));
    useApp.getState().addWall(wall("b", 200, 120, 160, 260, 40));
    expect(useApp.getState().plan.walls).toHaveLength(3); // the genuine T

    useApp.getState().addWall(wall("c", 220, 40, 180, 100, 40));

    // "c" can't join without dragging the a/b junction off itself, so it is
    // left looking joined without being so — the same fallback the overlap
    // guards take. What it must not do is mangle the walls around it: "a" was
    // drawn horizontal and stays horizontal, split only at the real junction.
    const walls = useApp.getState().plan.walls;
    expect(walls).toHaveLength(4);
    expect(walls.find((w) => w.id === "a")).toEqual(
      wall("a", 140, 120, 200, 120, 40),
    );
    expect(walls.find((w) => w.id === "c")).toEqual(
      wall("c", 220, 40, 180, 100, 40),
    );
    expect(walls.every((w) => getWallLength(w) >= MIN_WALL_LENGTH)).toBe(true);

    // …and it has settled: further commits leave the plan where it is.
    useApp.getState().addWall(wall("far", 900, 900, 1000, 900, 40));
    expect(useApp.getState().plan.walls.slice(0, 4)).toEqual(walls);
  });
});

describe("merging a split host back into one wall on commit", () => {
  /**
   * The plan every case starts from: "host" runs (0,0)→(400,0) and "t" ends on
   * its middle, so #96's split has left the host as two 200cm segments meeting
   * at (200,0). Returns the generated far segment's id.
   */
  function splitHost(items: Plan["items"] = []): string {
    useApp.getState().loadPlan(planWith([wall("host", 0, 0, 400, 0)], items));
    useApp.getState().addWall(wall("t", 200, 0, 200, 150));
    const walls = useApp.getState().plan.walls;
    expect(walls).toHaveLength(3);
    const far = walls.find((w) => w.id !== "host" && w.id !== "t");
    if (!far) throw new Error("expected the host to have been split");
    return far.id;
  }

  /** Drag "t"'s endpoint off the host and release, as the canvas does. */
  function detachT(to: { x: number; y: number }) {
    useApp.getState().beginLiveDrag();
    useApp.getState().moveWallEndpointLive({ wallId: "t", end: "a" }, to);
    useApp.getState().commitPlan();
  }

  const openingCentre = (item: Plan["items"][number]) => {
    const w = useApp
      .getState()
      .plan.walls.find((x) => x.id === item.wallAttach.wallId);
    if (!w) throw new Error(`no wall ${item.wallAttach.wallId}`);
    return getPointOnWall(
      w,
      item.wallAttach.offset + item.wallAttach.length / 2,
    );
  };

  it("merges the host back into one wall when the T-wall is deleted", () => {
    splitHost();
    useApp.setState({ selectedWalls: new Set(["t"]) });

    useApp.getState().deleteSelected();

    // One wall, so one 400cm dimension label where there were two of 200cm.
    expect(useApp.getState().plan.walls).toEqual([wall("host", 0, 0, 400, 0)]);
    expect(getWallLength(useApp.getState().plan.walls[0])).toBe(400);
  });

  it("merges the host back when the T-wall's endpoint is dragged off it", () => {
    splitHost();

    useApp.getState().beginLiveDrag();
    useApp
      .getState()
      .moveWallEndpointLive({ wallId: "t", end: "a" }, { x: 280, y: 80 });
    // The seam must survive the live preview: it goes when the drag is released.
    expect(useApp.getState().plan.walls).toHaveLength(3);

    useApp.getState().commitPlan();

    expect(useApp.getState().plan.walls).toEqual([
      wall("host", 0, 0, 400, 0),
      wall("t", 280, 80, 200, 150),
    ]);
  });

  it("collapses a whole run of segments in one delete", () => {
    useApp.getState().loadPlan(planWith([wall("host", 0, 0, 400, 0)]));
    useApp.getState().addWall(wall("t1", 150, 0, 150, 90));
    useApp.getState().addWall(wall("t2", 250, 0, 250, 90));
    expect(useApp.getState().plan.walls).toHaveLength(5);
    useApp.setState({ selectedWalls: new Set(["t1", "t2"]) });

    useApp.getState().deleteSelected();

    expect(useApp.getState().plan.walls).toEqual([wall("host", 0, 0, 400, 0)]);
  });

  it("leaves the seam when only one of two T-walls is removed", () => {
    splitHost();
    useApp.getState().addWall(wall("t2", 200, 0, 200, -150));
    expect(
      findConnectedEndpoints(useApp.getState().plan.walls, { x: 200, y: 0 }),
    ).toHaveLength(4);
    useApp.setState({ selectedWalls: new Set(["t"]) });

    useApp.getState().deleteSelected();

    // Three ends still meet at (200,0) — a real junction, not a seam.
    expect(useApp.getState().plan.walls).toHaveLength(3);
    expect(
      findConnectedEndpoints(useApp.getState().plan.walls, { x: 200, y: 0 }),
    ).toHaveLength(3);
  });

  it("leaves a collinear run the user drew as a chain", () => {
    // Two same-thickness walls drawn end to end, plus a far wall to delete: the
    // commit vacates the far wall's ends, never the chain's seam.
    useApp.getState().loadPlan(planWith([]));
    useApp.getState().addWall(wall("w1", 0, 0, 200, 0));
    useApp.getState().addWall(wall("w2", 200, 0, 400, 0));
    useApp.getState().addWall(wall("far", 0, 500, 200, 500));
    useApp.setState({ selectedWalls: new Set(["far"]) });

    useApp.getState().deleteSelected();

    expect(useApp.getState().plan.walls).toEqual([
      wall("w1", 0, 0, 200, 0),
      wall("w2", 200, 0, 400, 0),
    ]);
  });

  it("leaves a collinear seam when the whole junction is dragged", () => {
    useApp.getState().loadPlan(planWith([]));
    useApp.getState().addWall(wall("w1", 0, 0, 200, 0));
    useApp.getState().addWall(wall("w2", 200, 0, 400, 0));
    useApp.getState().selectConnectionPoint({ x: 200, y: 0 });

    useApp.getState().translateSelectedConnectionPoint(20, 0);

    // Both ends moved together, so the same two ends still meet — nothing was
    // vacated in the sense that matters, and the chain stays two walls.
    expect(useApp.getState().plan.walls).toEqual([
      wall("w1", 0, 0, 220, 0),
      wall("w2", 220, 0, 400, 0),
    ]);
  });

  it("keeps an opening at the same world position across the merge", () => {
    const door: DoorItem = {
      id: "d1",
      type: "door",
      thickness: 10,
      wallAttach: { wallId: "host", offset: 300, length: 20 },
      props: { hingeEdge: "start", swingSide: "outside" },
    };
    useApp.getState().loadPlan(planWith([wall("host", 0, 0, 400, 0)], [door]));
    const wasAt = openingCentre(door);
    const far = splitHost([door]);
    // The split moved it onto the far segment; the merge has to move it back.
    expect(useApp.getState().plan.items[0].wallAttach.wallId).toBe(far);
    expect(openingCentre(useApp.getState().plan.items[0])).toEqual(wasAt);
    useApp.setState({ selectedWalls: new Set(["t"]) });

    useApp.getState().deleteSelected();

    const [item] = useApp.getState().plan.items;
    expect(item.wallAttach).toEqual({
      wallId: "host",
      offset: 300,
      length: 20,
    });
    expect(openingCentre(item)).toEqual(wasAt);
  });

  it("restores the seam in a single undo", () => {
    const far = splitHost();
    useApp.setState({ selectedWalls: new Set(["t"]) });
    useApp.getState().deleteSelected();
    expect(useApp.getState().plan.walls).toHaveLength(1);

    useApp.getState().undo();

    // One step brings back both the deleted wall and the seam: the merge rides
    // in the same history entry as the delete that triggered it.
    expect(useApp.getState().plan.walls).toEqual([
      wall("host", 0, 0, 200, 0),
      wall(far, 200, 0, 400, 0),
      wall("t", 200, 0, 200, 150),
    ]);
  });

  it("clears a connection-point selection held at the vanished seam", () => {
    splitHost();
    useApp.getState().selectConnectionPoint({ x: 200, y: 0 });

    detachT({ x: 280, y: 80 });

    // Left live, the handle would be invisible (no endpoint sits there) while an
    // arrow key still routed to the junction nudge.
    expect(useApp.getState().selectedConnectionPoint).toBeNull();
    expect(useApp.getState().selectedConnectionPointEndpoints).toEqual([]);
  });

  it("drops a selected wall the merge removed", () => {
    const far = splitHost();
    useApp.setState({ selectedWalls: new Set([far]) });

    detachT({ x: 280, y: 80 });

    expect(useApp.getState().selectedWalls.has(far)).toBe(false);
    expect(
      [...useApp.getState().selectedWalls].every((id) =>
        useApp.getState().plan.walls.some((w) => w.id === id),
      ),
    ).toBe(true);
  });

  it("settles on one outcome when the endpoint stays inside the host's body", () => {
    // The merge and the split share a trigger here — an endpoint move — and pull
    // opposite ways: 3cm off the centreline of a 10cm wall is still *inside* the
    // host, so the seam merges away and the split immediately puts it back. What
    // must not happen is the two trading the plan back and forth commit after
    // commit.
    splitHost();

    detachT({ x: 200, y: 3 });

    const settled = useApp.getState().plan.walls;
    expect(settled).toHaveLength(3);
    expect(settled.find((w) => w.id === "host")).toEqual(
      wall("host", 0, 0, 200, 0),
    );
    expect(settled.find((w) => w.id === "t")?.a).toEqual({ x: 200, y: 0 });
    expect(findConnectedEndpoints(settled, { x: 200, y: 0 })).toHaveLength(3);

    // A fixed point: repeating the commit reaches the same plan.
    useApp.getState().commitPlan();
    expect(useApp.getState().plan.walls).toEqual(settled);
  });

  it("does not re-merge on a later commit", () => {
    splitHost();
    useApp.setState({ selectedWalls: new Set(["t"]) });
    useApp.getState().deleteSelected();

    useApp.getState().addWall(wall("far", 0, 500, 200, 500));

    expect(useApp.getState().plan.walls).toEqual([
      wall("host", 0, 0, 400, 0),
      wall("far", 0, 500, 200, 500),
    ]);
  });
});

describe("measurement system changes during a live drag", () => {
  function startDrag(kind: "wall" | "junction" | "endpoint") {
    const original = planWith(
      [wall("w1", 0, 0, 100, 0), wall("w2", 100, 0, 100, 100)],
      [
        {
          id: "door",
          type: "door",
          thickness: 10,
          wallAttach: { wallId: "w1", offset: 0, length: 40 },
          props: { hingeEdge: "start", swingSide: "inside" },
        },
      ],
    );
    useApp.getState().loadPlan(original);
    if (kind === "wall") useApp.getState().selectWall("w1");
    else useApp.getState().selectConnectionPoint({ x: 100, y: 0 });
    useApp.getState().beginLiveDrag();
    if (kind === "wall") useApp.getState().translateSelectionLive(20, 20);
    else if (kind === "junction")
      useApp.getState().translateSelectedConnectionPointLive(-70, 0);
    else
      useApp
        .getState()
        .moveWallEndpointLive({ wallId: "w1", end: "b" }, { x: 30, y: 0 });
    expect(useApp.getState().plan.walls).not.toEqual(original.walls);
    return original;
  }

  it.each([
    "wall",
    "junction",
    "endpoint",
  ] as const)("keeps a %s preview cancellable while saving only the system", (kind) => {
    const original = startDrag(kind);
    const preview = useApp.getState().plan;
    const snapshot = useApp.getState().liveDragItems;
    const point = useApp.getState().selectedConnectionPoint;
    useApp.getState().setMeasurementSystem("imperial");
    expect(useApp.getState().plan.walls).toBe(preview.walls);
    expect(useApp.getState().plan.items).toBe(preview.items);
    expect(useApp.getState().selectedConnectionPoint).toEqual(point);
    expect(useApp.getState().liveDragItems).toBe(snapshot);
    const saved = loadPersistedHistory()!;
    expect(saved.present.walls).toEqual(original.walls);
    expect(saved.present.items).toEqual(original.items);
    expect(saved.present.meta.measurementSystem).toBe("imperial");
    expect(saved.past).toHaveLength(1);

    useApp.getState().cancelLiveDrag();
    expect(useApp.getState().plan.walls).toEqual(original.walls);
    expect(useApp.getState().plan.items).toEqual(original.items);
    expect(useApp.getState().plan.meta.measurementSystem).toBe("imperial");
    if (kind !== "wall")
      expect(useApp.getState().selectedConnectionPoint).toEqual({
        x: 100,
        y: 0,
      });
    useApp.getState().undo();
    expect(useApp.getState().plan.meta.measurementSystem).toBe("metric");
    expect(useApp.getState().plan.walls).toEqual(original.walls);
    useApp.getState().redo();
    expect(useApp.getState().plan.meta.measurementSystem).toBe("imperial");
    expect(useApp.getState().plan.walls).toEqual(original.walls);
  });

  it.each([
    "wall",
    "junction",
    "endpoint",
  ] as const)("keeps a released %s drag separate from the system's undo entry", (kind) => {
    const original = startDrag(kind);
    useApp.getState().setMeasurementSystem("imperial");
    useApp.getState().commitPlan();
    const finished = useApp.getState().plan;
    expect(finished.walls).not.toEqual(original.walls);
    expect(loadPersistedHistory()?.past).toHaveLength(2);
    useApp.getState().undo();
    expect(useApp.getState().plan.walls).toEqual(original.walls);
    expect(useApp.getState().plan.items).toEqual(original.items);
    expect(useApp.getState().plan.meta.measurementSystem).toBe("imperial");
    useApp.getState().undo();
    expect(useApp.getState().plan.meta.measurementSystem).toBe("metric");
    useApp.getState().redo();
    useApp.getState().redo();
    expect(useApp.getState().plan.walls).toEqual(finished.walls);
    expect(useApp.getState().plan.items).toEqual(finished.items);
  });
});

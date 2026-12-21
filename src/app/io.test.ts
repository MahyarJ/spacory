import { describe, expect, it } from "vitest";
import {
  coercePlan,
  PLAN_VERSION,
  PlanParseError,
  parsePlan,
  serializePlan,
} from "./io";
import {
  createInitialPlan,
  type DoorItem,
  type Fixture,
  type Plan,
  type StairFlight,
  type WindowItem,
} from "./schema";

const base = createInitialPlan();
const door: DoorItem = {
  id: "door_1",
  type: "door",
  wallAttach: { wallId: "wall_1", offset: 40, length: 80 },
  thickness: 18,
  props: { hingeEdge: "end", swingSide: "inside" },
};
const win: WindowItem = {
  id: "win_1",
  type: "window",
  wallAttach: { wallId: "wall_2", offset: 20, length: 60 },
  thickness: 18,
  props: {},
};
const plan: Plan = {
  ...base,
  meta: {
    ...base.meta,
    name: "My Plan",
    gridSize: 25,
    measurementSystem: "imperial",
  },
  walls: [
    { id: "wall_1", a: { x: 0, y: 0 }, b: { x: 300, y: 0 }, thickness: 10 },
    { id: "wall_2", a: { x: 300, y: 0 }, b: { x: 300, y: 200 }, thickness: 15 },
  ],
  items: [door, win],
};

it.each([
  ["walls", { ...plan.walls[0], id: "shared" }, "wall"],
  ["items", { ...door, id: "shared" }, "opening"],
  [
    "fixtures",
    {
      id: "shared",
      type: "sink",
      depth: 45,
      side: -1,
      wallAttach: { wallId: "wall_1", offset: 110, length: 80 },
    },
    "fixture",
  ],
  [
    "labels",
    { id: "shared", text: "Kitchen", position: { x: 60, y: 120 } },
    "label",
  ],
  [
    "outdoorOutlines",
    {
      id: "shared",
      closed: false,
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
    },
    "outline",
  ],
  [
    "stairs",
    {
      id: "shared",
      a: { x: 10, y: 20 },
      b: { x: 200, y: 130 },
      width: 90.5,
      treadCount: 7,
      upTo: "a",
    },
    "stair",
  ],
  [
    "cabinets",
    {
      id: "shared",
      a: { x: 0, y: 0 },
      b: { x: 100, y: 0 },
      depth: 60,
      side: 1,
      upperCabinets: false,
    },
    "cabinet",
  ],
])("rejects duplicate IDs in %s during JSON import", (collection, entity, kind) => {
  const text = JSON.stringify({ ...plan, [collection]: [entity, entity] });
  expect(() => parsePlan(text)).toThrow(`Duplicate ${kind} ID "shared"`);
});

it("rejects an ID shared by a wall and an opening with a missing host", () => {
  const text = JSON.stringify({
    ...plan,
    items: [
      {
        ...door,
        id: plan.walls[0].id,
        wallAttach: { ...door.wallAttach, wallId: "missing" },
      },
    ],
  });
  expect(() => parsePlan(text)).toThrow('Duplicate opening ID "wall_1"');
});

it("rejects an ID shared by a legacy sink with no host and another fixture", () => {
  const legacy = {
    id: "sink",
    type: "sink",
    position: { x: 9999, y: 9999 },
    rotation: 0,
    width: 60,
    depth: 60,
  };
  const attached = {
    id: "sink",
    type: "sink",
    side: 1,
    depth: 60,
    wallAttach: { wallId: "wall_1", offset: 100, length: 60 },
  };
  expect(() =>
    parsePlan(JSON.stringify({ ...plan, fixtures: [legacy, attached] })),
  ).toThrow('Duplicate fixture ID "sink"');
});

describe("stored stairs", () => {
  const flight: StairFlight = {
    id: "flight",
    a: { x: 10, y: 20 },
    b: { x: 200, y: 130 },
    width: 90.5,
    treadCount: 7,
    upTo: "a",
  };

  it("round-trips the geometry and keeps the field absent on older plans", () => {
    expect(
      parsePlan(serializePlan({ ...plan, stairs: [flight] })).stairs,
    ).toEqual([flight]);
    expect(parsePlan(serializePlan(plan))).not.toHaveProperty("stairs");
  });

  it.each([
    { id: " " },
    { a: { x: Infinity, y: 20 } },
    { b: flight.a },
    { width: -90 },
    { treadCount: 4.5 },
    { upTo: "down" },
  ])("rejects invalid stair data (%j)", (edit) => {
    expect(() =>
      coercePlan({ ...plan, stairs: [{ ...flight, ...edit }] }),
    ).toThrow(PlanParseError);
  });

  it("round-trips connected geometry at either end of the original flight", () => {
    const stair = {
      ...flight,
      before: [{ treadCount: 5, landing: { turn: 90, side: 1, depth: 140 } }],
      after: [
        {
          treadCount: 8,
          landing: { turn: 180, side: -1, depth: 100, offset: 120 },
        },
      ],
    };
    expect(
      parsePlan(JSON.stringify({ ...plan, stairs: [stair] })).stairs,
    ).toEqual([stair]);
  });

  it.each(
    [
      null,
      [{ treadCount: 0 }],
      [{ treadCount: 4, landing: null }],
      [{ treadCount: 4, landing: { turn: 45, side: 1, depth: 100 } }],
      [{ treadCount: 4, landing: { turn: 90, side: 1, depth: 10 } }],
      [
        {
          treadCount: 4,
          landing: { turn: 180, side: 1, depth: 100, offset: 20 },
        },
      ],
    ].map((after) => ({ after })),
  )("rejects invalid extension geometry ($after)", ({ after }) => {
    expect(() =>
      coercePlan({ ...plan, stairs: [{ ...flight, after }] }),
    ).toThrow(PlanParseError);
  });

  it("rejects a non-array and duplicate ids", () => {
    expect(() => coercePlan({ ...plan, stairs: null })).toThrow(/array/);
    expect(() => coercePlan({ ...plan, stairs: [flight, flight] })).toThrow(
      /Duplicate stair ID/,
    );
  });
});

describe("stored fixtures", () => {
  const sink: Fixture = {
    id: "fixture-1",
    type: "sink",
    wallAttach: { wallId: "wall_1", offset: 110, length: 80 },
    side: -1,
    depth: 45,
  };

  it("imports a legacy wall-backed cooktop at the same pose as an independent fixture", () => {
    const hob = { ...sink, type: "hob", side: -1 } as const;
    const imported = parsePlan(serializePlan({ ...plan, fixtures: [hob] }));
    expect(imported.fixtures).toEqual([
      {
        id: sink.id,
        type: "hob",
        width: sink.wallAttach.length,
        depth: sink.depth,
        back: { x: sink.wallAttach.offset + sink.wallAttach.length / 2, y: -5 },
        angle: Math.PI,
      },
    ]);
  });

  it("round-trips a mounted basin and keeps the field absent on older plans", () => {
    expect(
      parsePlan(serializePlan({ ...plan, fixtures: [sink] })).fixtures,
    ).toEqual([sink]);
    expect(parsePlan(serializePlan(plan))).not.toHaveProperty("fixtures");
  });

  it("round-trips independent and mounted fixtures in drawing order", () => {
    const fixtures: Fixture[] = [
      {
        id: "island-sink",
        type: "sink",
        back: { x: 1200, y: 1200 },
        angle: Math.PI / 4,
        width: 60,
        depth: 60,
      },
      sink,
      {
        ...sink,
        id: "toilet",
        type: "toilet",
        depth: 70,
        wallAttach: { ...sink.wallAttach, length: 40 },
      },
      { ...sink, id: "shower", type: "shower", depth: 90, enclosure: true },
      {
        id: "hob",
        type: "hob",
        back: { x: 1100, y: 1200 },
        angle: 0,
        width: 60,
        depth: 52,
      },
      {
        id: "washer",
        type: "electrical",
        back: { x: 1300, y: 1200 },
        angle: -1,
        width: 62,
        depth: 60,
      },
    ];
    expect(parsePlan(serializePlan({ ...plan, fixtures })).fixtures).toEqual(
      fixtures,
    );
  });

  it.each([
    { ...sink, enclosure: true },
    { ...sink, type: "shower", enclosure: "true" },
  ])("rejects an invalid enclosure setting", (fixture) => {
    expect(() => coercePlan({ ...plan, fixtures: [fixture] })).toThrow(
      /enclosure/,
    );
  });

  it.each([
    [{ width: 0 }, /width/],
    [{ angle: Infinity }, /angle/],
    [{ back: { x: 1, y: "2" } }, /back/],
    [{ wallAttach: sink.wallAttach }, /attachment/],
  ])("rejects malformed independent fixture placement %#", (edit, message) => {
    const fixture = {
      id: "hob",
      type: "hob",
      back: { x: 10, y: 20 },
      angle: 0,
      width: 60,
      depth: 52,
      ...edit,
    };
    expect(() => coercePlan({ ...plan, fixtures: [fixture] })).toThrow(message);
  });

  it.each([
    [{ ...sink, id: " " }, /id/],
    [{ ...sink, type: "unknown" }, /type/],
    [
      { ...sink, wallAttach: { ...sink.wallAttach, offset: Infinity } },
      /offset/,
    ],
    [{ ...sink, wallAttach: { ...sink.wallAttach, length: 0 } }, /width/],
    [{ ...sink, depth: "50" }, /depth/],
    [{ ...sink, side: 0 }, /side/],
  ])("rejects invalid stored fixture data %#", (invalid, message) => {
    expect(() => coercePlan({ ...plan, fixtures: [invalid] })).toThrow(message);
  });

  it("rejects a non-array and duplicate ids", () => {
    expect(() => coercePlan({ ...plan, fixtures: {} })).toThrow(/array/);
    expect(() =>
      coercePlan({ ...plan, fixtures: [sink, { ...sink }] }),
    ).toThrow(/Duplicate fixture ID/);
  });

  it("drops a missing host and migrates draft sinks that are near a wall", () => {
    const draft = {
      id: sink.id,
      type: "sink",
      width: 80,
      depth: 45,
      rotation: 45,
    };
    const parsed = coercePlan({
      ...plan,
      fixtures: [
        { ...draft, position: { x: 150, y: -15 } },
        { ...draft, id: "far", position: { x: -150, y: -150 } },
        {
          ...sink,
          id: "orphan",
          wallAttach: { ...sink.wallAttach, wallId: "missing" },
        },
      ],
    });
    expect(parsed.fixtures).toEqual([sink]);
    expect(parsed.walls).toEqual(plan.walls);
    expect(parsed.items).toEqual(plan.items);
  });
});

describe("serializePlan / parsePlan round-trip", () => {
  it("preserves walls, items and meta through a round-trip", () => {
    const parsed = parsePlan(serializePlan(plan));

    expect(parsed.version).toBe(PLAN_VERSION);
    expect(parsed.walls).toEqual(plan.walls);
    expect(parsed.items).toEqual(plan.items);
    expect(parsed.meta.name).toBe(plan.meta.name);
    expect(parsed.meta.measurementSystem).toBe(plan.meta.measurementSystem);
    expect(parsed.meta.gridSize).toBe(plan.meta.gridSize);
    expect(parsed.meta.createdAt).toBe(plan.meta.createdAt);
  });

  it("preserves door props (hingeEdge / swingSide)", () => {
    const parsed = parsePlan(serializePlan(plan));
    const door = parsed.items.find((i) => i.id === "door_1") as DoorItem;
    expect(door.props).toEqual({ hingeEdge: "end", swingSide: "inside" });
  });

  it("preserves ordered custom names and anchors even in an open plan", () => {
    const roomNames = [
      { anchor: { x: 120.5, y: -40 }, name: "  Cuisine & 茶室 <🏠>  " },
      { anchor: { x: 150, y: 50 }, name: "Dining" },
    ];
    const parsed = parsePlan(serializePlan({ ...plan, roomNames }));
    expect(parsed.roomNames).toEqual(roomNames);
    expect(parsed.walls).toEqual(plan.walls);
  });

  it("refreshes updatedAt to a valid ISO timestamp on import", () => {
    const parsed = parsePlan(serializePlan(plan));
    expect(() => new Date(parsed.meta.updatedAt).toISOString()).not.toThrow();
    expect(Number.isNaN(Date.parse(parsed.meta.updatedAt))).toBe(false);
  });

  it("produces output that survives a second round-trip unchanged (modulo updatedAt)", () => {
    const once = parsePlan(serializePlan(plan));
    const twice = parsePlan(serializePlan(once));
    // parsePlan intentionally refreshes meta.updatedAt on every import, so the
    // two parses can differ by a millisecond — compare everything else.
    const stripTime = (p: Plan): Plan => ({
      ...p,
      meta: { ...p.meta, updatedAt: "" },
    });
    expect(stripTime(twice)).toEqual(stripTime(once));
  });
});

describe("parsePlan normalization", () => {
  it("drops items whose wall no longer exists", () => {
    // Derive a variant without wall_2 (don't mutate the shared fixture);
    // its attached window should be dropped on import.
    const variant: Plan = {
      ...plan,
      walls: plan.walls.filter((w) => w.id !== "wall_2"),
    };
    const parsed = parsePlan(serializePlan(variant));
    expect(parsed.items.map((i) => i.id)).toEqual(["door_1"]);
  });

  it("normalizes an unknown version but keeps the geometry", () => {
    const text = JSON.stringify({
      version: "0.0.1-legacy",
      meta: { name: "Old", gridSize: 20 },
      walls: [{ id: "w", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, thickness: 8 }],
      items: [],
    });
    const parsed = parsePlan(text);
    expect(parsed.version).toBe(PLAN_VERSION);
    expect(parsed.walls).toEqual([
      { id: "w", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, thickness: 8 },
    ]);
    expect(parsed).not.toHaveProperty("roomNames");
  });

  it("falls back to defaults for missing/invalid meta fields", () => {
    const defaults = createInitialPlan();
    const text = JSON.stringify({
      meta: { measurementSystem: "invalid", gridSize: -5 },
      walls: [],
      items: [],
    });
    const parsed = parsePlan(text);
    expect(parsed.meta.measurementSystem).toBe(defaults.meta.measurementSystem);
    expect(parsed.meta.gridSize).toBe(defaults.meta.gridSize);
    expect(parsed.meta.name).toBe(defaults.meta.name);
  });

  it("defaults door props when they are missing", () => {
    const text = JSON.stringify({
      meta: {},
      walls: [{ id: "w", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, thickness: 8 }],
      items: [
        {
          id: "d",
          type: "door",
          wallAttach: { wallId: "w", offset: 0, length: 5 },
          thickness: 10,
        },
      ],
    });
    const parsed = parsePlan(text);
    const door = parsed.items[0] as DoorItem;
    expect(door.props).toEqual({ hingeEdge: "start", swingSide: "outside" });
  });
});

describe("parsePlan validation errors", () => {
  const expectError = (text: string, match: RegExp) =>
    expect(() => parsePlan(text)).toThrow(match);

  it.each([
    [{}, /"roomNames" must be an array/],
    [[null], /roomNames\[0\] must be an object/],
    [[{ name: " ", anchor: { x: 100, y: 100 } }], /roomNames\[0\]\.name/],
    [
      [{ name: "Kitchen", anchor: { x: "100", y: 100 } }],
      /roomNames\[0\]\.anchor/,
    ],
  ])("validates optional room-name metadata (%j)", (roomNames, match) => {
    expectError(JSON.stringify({ ...plan, roomNames }), match);
  });

  it("rejects non-JSON input", () => {
    expect(() => parsePlan("{not json")).toThrow(PlanParseError);
    expectError("{not json", /not valid JSON/i);
  });

  it("rejects a non-object root", () => {
    expectError("[]", /must be a JSON object/i);
  });

  it("rejects a plan missing the walls array", () => {
    expectError(JSON.stringify({ items: [] }), /"walls" array/i);
  });

  it("rejects a plan missing the items array", () => {
    expectError(JSON.stringify({ walls: [] }), /"items" array/i);
  });

  it("rejects a wall with non-numeric coordinates", () => {
    const text = JSON.stringify({
      walls: [
        { id: "w", a: { x: "0", y: 0 }, b: { x: 10, y: 0 }, thickness: 8 },
      ],
      items: [],
    });
    expectError(text, /walls\[0\]\.a must be a point/i);
  });

  it("rejects a wall with non-positive thickness", () => {
    const text = JSON.stringify({
      walls: [{ id: "w", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, thickness: 0 }],
      items: [],
    });
    expectError(text, /thickness must be a positive number/i);
  });

  it("rejects an item with an unknown type", () => {
    const text = JSON.stringify({
      walls: [{ id: "w", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, thickness: 8 }],
      items: [
        {
          id: "x",
          type: "skylight",
          wallAttach: { wallId: "w", offset: 0, length: 5 },
          thickness: 10,
        },
      ],
    });
    expectError(text, /must be "door" or "window"/i);
  });
});

describe("plan labels", () => {
  const terrace = {
    id: "terrace",
    position: { x: -375.5, y: 1200.25 },
    text: '  Terrace & 茶室 <🌿> "outside"  ',
  };

  it("round-trips outdoor text and world coordinates", () => {
    const labels = [terrace];
    const imported = parsePlan(serializePlan({ ...plan, labels }));
    expect(imported.labels).toEqual(labels);
    expect(imported.walls).toEqual(plan.walls);
  });

  it("preserves the absent labels field for older plans", () => {
    expect(parsePlan(serializePlan(plan))).not.toHaveProperty("labels");
  });

  it.each([
    [null, /"labels" must be an array/],
    [[null], /labels\[0\] must be an object/],
    [[{ ...terrace, id: "" }], /labels\[0\]\.id/],
    [[{ ...terrace, text: " " }], /labels\[0\]\.text/],
    [[{ ...terrace, text: "First\nsecond" }], /labels\[0\]\.text/],
    [[{ ...terrace, position: { x: 0, y: "100" } }], /labels\[0\]\.position/],
    [[terrace, terrace], /Duplicate label ID/],
  ])("validates imported labels (%j)", (labels, match) => {
    expect(() => parsePlan(JSON.stringify({ ...plan, labels }))).toThrow(match);
  });
});

describe("measurement system metadata", () => {
  it.each([
    "metric",
    "imperial",
  ] as const)("round-trips %s with unchanged geometry", (measurementSystem) => {
    const source = { ...plan, meta: { ...plan.meta, measurementSystem } };
    const parsed = parsePlan(serializePlan(source));
    expect(parsed.meta.measurementSystem).toBe(measurementSystem);
    expect(parsed.walls).toEqual(source.walls);
    expect(parsed.items).toEqual(source.items);
  });

  it.each([
    undefined,
    null,
    "invalid",
    false,
    42,
  ])("defaults a missing or invalid system (%s) to Metric without changing geometry", (measurementSystem) => {
    const parsed = parsePlan(
      JSON.stringify({ ...plan, meta: { measurementSystem } }),
    );
    expect(parsed.meta.measurementSystem).toBe("metric");
    expect(parsed.walls).toEqual(plan.walls);
    expect(parsed.items).toEqual(plan.items);
  });

  it("ignores unrelated units metadata instead of inferring the system", () => {
    const parsed = parsePlan(
      JSON.stringify({ ...plan, meta: { units: "ft" } }),
    );
    expect(parsed.meta.measurementSystem).toBe("metric");
    expect(parsed.meta).not.toHaveProperty("units");
  });
});

describe("cabinet runs", () => {
  const run = {
    id: "cabinet",
    a: { x: 7, y: 8 },
    b: { x: 55, y: 22 },
    side: -1,
    depth: 75.125,
    upperCabinets: true,
  } as const;

  it("round-trips an independent run and keeps the optional field absent in older plans", () => {
    const plan = createInitialPlan();
    expect(
      parsePlan(serializePlan({ ...plan, cabinets: [run] })).cabinets,
    ).toEqual([run]);
    expect(parsePlan(serializePlan(plan))).not.toHaveProperty("cabinets");
  });

  it.each(
    [
      [{ ...run, b: run.a }],
      [{ ...run, side: 0 }],
      [{ ...run, depth: 0 }],
      [{ ...run, upperCabinets: "yes" }],
      [run, run],
    ].map((cabinets) => [cabinets]),
  )("rejects malformed or duplicate runs %o", (cabinets) => {
    expect(() =>
      parsePlan(JSON.stringify({ ...createInitialPlan(), cabinets })),
    ).toThrow(PlanParseError);
  });
});

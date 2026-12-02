import { coercePlan, parsePlan, serializePlan } from "@app/io";
import { createInitialPlan, type Point } from "@app/schema";
import { describe, expect, it } from "vitest";
import { getPlanBounds } from "./bounds";
import { buildExportSvg } from "./exportSvg";
import {
  nearestOutlineStroke,
  outlineIntersectsRect,
  outlineVertexRadius,
  pickOutlineVertex,
} from "./outlines";

const a = { x: -40, y: 100 };
const b = { x: 80, y: 100 };
const c = { x: 80, y: 220 };
const open = { id: "outdoor_path", points: [a, b, c], closed: false };
const closed = { ...open, id: "terrace", closed: true };

describe("outlines", () => {
  it("preserves both shapes in JSON and accepts a legacy plan without them", () => {
    const legacy = createInitialPlan();
    expect(parsePlan(serializePlan(legacy))).not.toHaveProperty(
      "outdoorOutlines",
    );
    const plan = { ...legacy, outdoorOutlines: [open, closed] };
    const json = serializePlan(plan);
    expect(JSON.parse(json)).toHaveProperty("outdoorOutlines", [open, closed]);
    expect(parsePlan(json).outdoorOutlines).toEqual([open, closed]);
  });

  it.each(
    [
      null,
      [open, open],
      [{ ...closed, points: [a, b] }],
      [{ ...closed, points: [a, b, c, a] }],
      [{ ...open, points: [a, a, b] }],
      [{ ...open, points: [a, { ...b, x: Infinity }] }],
      [{ ...open, closed: "false" }],
      [{ ...open, id: " " }],
    ].map((value) => [value]),
  )("rejects malformed outline data (%j)", (invalidOutlines) => {
    expect(() =>
      coercePlan({ ...createInitialPlan(), outdoorOutlines: invalidOutlines }),
    ).toThrow(/outline/i);
  });

  it("includes the rendered stroke in bounds and exports distinct open and closed linework", () => {
    const plan = { ...createInitialPlan(), outdoorOutlines: [open, closed] };
    expect(getPlanBounds(plan)).toEqual({
      minX: -41.5,
      minY: 98.5,
      maxX: 81.5,
      maxY: 221.5,
    });
    const svg = buildExportSvg(plan, 0);
    expect(svg).toMatchObject({ width: 123, height: 123 });
    expect(svg.markup).toContain(
      '<g data-layer="outlines" fill="none" stroke="#64748b" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="-40,100 80,100 80,220" /><polygon points="-40,100 80,100 80,220" /></g>',
    );
    expect(svg.markup).toContain('<g data-layer="room-areas"></g>');
  });

  it("finds the nearer outline using the closing edge of a polygon", () => {
    const onClosingEdge = { x: 20, y: 160 };
    expect(nearestOutlineStroke([closed, open], onClosingEdge)).toEqual({
      outline: closed,
      distance: 0,
    });
    expect(nearestOutlineStroke([open], onClosingEdge)?.distance).toBe(60);
  });

  it("ignores padding behind a wall and keeps the exposed stroke edge hittable", () => {
    const paintedWalls = [
      [
        { x: 0, y: -5 },
        { x: 300, y: -5 },
        { x: 300, y: 5 },
        { x: 0, y: 5 },
      ],
    ];
    const covered = {
      ...open,
      points: [
        { x: 40, y: 0 },
        { x: 160, y: 0 },
      ],
    };
    const exposed = {
      ...covered,
      id: "exposed",
      points: [
        { x: 40, y: 9 },
        { x: 160, y: 9 },
      ],
    };
    expect(
      nearestOutlineStroke([covered], { x: 100, y: 6 }, { paintedWalls }),
    ).toBeUndefined();
    expect(
      nearestOutlineStroke(
        [exposed, covered],
        { x: 100, y: 6 },
        { paintedWalls },
      )?.outline,
    ).toBe(exposed);

    const straddling = {
      ...covered,
      points: [
        { x: 40, y: 4.5 },
        { x: 160, y: 4.5 },
      ],
    };
    expect(
      nearestOutlineStroke([straddling], { x: 100, y: 5.5 }, { paintedWalls })
        ?.outline,
    ).toBe(straddling);
  });

  it("breaks exact stroke ties by draw order", () => {
    const onBoth = { x: 20, y: 100 };
    expect(nearestOutlineStroke([open, closed], onBoth)?.outline).toBe(closed);
    expect(nearestOutlineStroke([closed, open], onBoth)?.outline).toBe(open);
  });

  it("measures touch reach to the exposed run past overlapping wall fills", () => {
    const diagonal = {
      ...open,
      points: [
        { x: 100, y: 100 },
        { x: 200, y: 200 },
      ],
    };
    const wall = [
      { x: 0, y: 85 },
      { x: 300, y: 85 },
      { x: 300, y: 115 },
      { x: 0, y: 115 },
    ];
    const overlappingWall = [
      { x: 102, y: 105 },
      { x: 300, y: 105 },
      { x: 300, y: 130 },
      { x: 102, y: 130 },
    ];
    const touch = { x: 100, y: 125 };
    expect(
      nearestOutlineStroke([diagonal], touch, {
        paintedWalls: [wall],
        maxDistance: 25,
      })?.distance,
    ).toBeCloseTo(Math.hypot(15 - 1.5 * Math.SQRT2, 10) + 1.5);
    expect(
      nearestOutlineStroke([diagonal], touch, {
        paintedWalls: [wall, overlappingWall],
        maxDistance: 25,
      }),
    ).toBeUndefined();
    expect(
      nearestOutlineStroke([diagonal], touch, {
        paintedWalls: [wall, overlappingWall],
        maxDistance: 35,
      })?.distance,
    ).toBeCloseTo(Math.hypot(30 - 1.5 * Math.SQRT2, 5) + 1.5);
  });

  it.each([
    { y: 120, exposed: true },
    { y: 119, exposed: true },
    { y: 118.5, exposed: false },
  ])("uses the visible stroke width at y=$y next to a wall", ({
    y,
    exposed,
  }) => {
    const outline = {
      ...open,
      points: [
        { x: 140, y },
        { x: 300, y },
      ],
    };
    const paintedWalls = [
      [
        { x: 0, y: 80 },
        { x: 440, y: 80 },
        { x: 440, y: 120 },
        { x: 0, y: 120 },
      ],
    ];
    const hit = nearestOutlineStroke(
      [outline],
      { x: 220, y: 125 },
      {
        paintedWalls,
        maxDistance: 8,
      },
    );
    expect(hit).toEqual(exposed ? { outline, distance: 125 - y } : undefined);
  });

  it.each([
    0,
    Math.PI / 5,
  ])("measures touch reach to the exposed round cap and rejects a buried seam at angle %f", (angle) => {
    const rotate = ({ x, y }: Point) => ({
      x: x * Math.cos(angle) - y * Math.sin(angle),
      y: x * Math.sin(angle) + y * Math.cos(angle),
    });
    const outline = {
      ...open,
      points: [
        { x: 140, y: 120 },
        { x: 300, y: 120 },
      ].map(rotate),
    };
    const wall = [
      { x: 0, y: 79 },
      { x: 440, y: 79 },
      { x: 440, y: 121 },
      { x: 0, y: 121 },
    ].map(rotate);
    const adjoiningWall = [
      { x: 0, y: 121 },
      { x: 0, y: 124 },
      { x: 440, y: 124 },
      { x: 440, y: 121 },
    ].map(rotate);
    const touch = rotate({ x: 310, y: 125 });
    const capReach = Math.hypot(10 - Math.sqrt(1.5 ** 2 - 1), 4) + 1.5;
    expect(
      nearestOutlineStroke([outline], touch, {
        paintedWalls: [wall],
        maxDistance: capReach + 0.01,
      })?.distance,
    ).toBeCloseTo(capReach);
    expect(
      nearestOutlineStroke([outline], touch, {
        paintedWalls: [wall],
        maxDistance: capReach - 0.01,
      }),
    ).toBeUndefined();
    expect(
      nearestOutlineStroke([outline], touch, {
        paintedWalls: [wall, adjoiningWall],
      }),
    ).toBeUndefined();
  });

  it("marquee-selects the closing segment only on a closed outline", () => {
    const marquee = { x: 15, y: 155, w: 10, h: 10 };
    expect(outlineIntersectsRect(open, marquee)).toBe(false);
    expect(outlineIntersectsRect(closed, marquee)).toBe(true);
  });

  it("caps both handles where a short closing edge meets them", () => {
    const points = [a, b, { x: a.x, y: a.y + 12 }];
    expect(outlineVertexRadius(points, 0, false, 20)).toBe(20);
    expect(outlineVertexRadius(points, 0, true, 20)).toBe(4);
    expect(outlineVertexRadius(points, 2, true, 20)).toBe(4);
  });

  it("picks the nearest vertex when multiple handles are within reach", () => {
    expect(pickOutlineVertex(open, b, 130)).toBe(1);
    expect(pickOutlineVertex(open, { x: 81, y: 210 }, 130)).toBe(2);
    expect(pickOutlineVertex(open, { x: 20, y: 100 }, 65)).toBeUndefined();
    expect(pickOutlineVertex(open, { x: -40, y: 180 }, 7)).toBeUndefined();
  });
});

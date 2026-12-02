import { coercePlan, parsePlan, serializePlan } from "@app/io";
import { createInitialPlan } from "@app/schema";
import { describe, expect, it } from "vitest";
import { getPlanBounds } from "./bounds";
import { buildExportSvg } from "./exportSvg";
import {
  nearestOutdoorOutline,
  outdoorOutlineIntersectsRect,
  outdoorVertexRadius,
  pickOutdoorVertex,
} from "./outdoorOutlines";

const a = { x: -40, y: 100 };
const b = { x: 80, y: 100 };
const c = { x: 80, y: 220 };
const open = { id: "path", points: [a, b, c], closed: false };
const closed = { ...open, id: "terrace", closed: true };

describe("outlines", () => {
  it("preserves both shapes in JSON and accepts a legacy plan without them", () => {
    const legacy = createInitialPlan();
    expect(parsePlan(serializePlan(legacy))).not.toHaveProperty(
      "outdoorOutlines",
    );
    const plan = { ...legacy, outdoorOutlines: [open, closed] };
    expect(parsePlan(serializePlan(plan)).outdoorOutlines).toEqual([
      open,
      closed,
    ]);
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
  )("rejects malformed outline data (%j)", (outdoorOutlines) => {
    expect(() =>
      coercePlan({ ...createInitialPlan(), outdoorOutlines }),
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
      '<g data-layer="outdoor-outlines" fill="none" stroke="#64748b" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="-40,100 80,100 80,220" /><polygon points="-40,100 80,100 80,220" /></g>',
    );
    expect(svg.markup).toContain('<g data-layer="room-areas"></g>');
  });

  it("finds the nearer outline using the closing edge of a polygon", () => {
    const onClosingEdge = { x: 20, y: 160 };
    expect(nearestOutdoorOutline([closed, open], onClosingEdge)).toEqual({
      outline: closed,
      distance: 0,
    });
    expect(nearestOutdoorOutline([open], onClosingEdge)?.distance).toBe(60);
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
      nearestOutdoorOutline([covered], { x: 100, y: 6 }, { paintedWalls }),
    ).toBeUndefined();
    expect(
      nearestOutdoorOutline(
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
      nearestOutdoorOutline([straddling], { x: 100, y: 5.5 }, { paintedWalls })
        ?.outline,
    ).toBe(straddling);
  });

  it("breaks exact stroke ties by draw order", () => {
    const onBoth = { x: 20, y: 100 };
    expect(nearestOutdoorOutline([open, closed], onBoth)?.outline).toBe(closed);
    expect(nearestOutdoorOutline([closed, open], onBoth)?.outline).toBe(open);
  });

  it("marquee-selects the closing segment only on a closed outline", () => {
    const marquee = { x: 15, y: 155, w: 10, h: 10 };
    expect(outdoorOutlineIntersectsRect(open, marquee)).toBe(false);
    expect(outdoorOutlineIntersectsRect(closed, marquee)).toBe(true);
  });

  it("caps both handles where a short closing edge meets them", () => {
    const points = [a, b, { x: a.x, y: a.y + 12 }];
    expect(outdoorVertexRadius(points, 0, false, 20)).toBe(20);
    expect(outdoorVertexRadius(points, 0, true, 20)).toBe(4);
    expect(outdoorVertexRadius(points, 2, true, 20)).toBe(4);
  });

  it("picks the nearest vertex when multiple handles are within reach", () => {
    expect(pickOutdoorVertex(open, b, 130)).toBe(1);
    expect(pickOutdoorVertex(open, { x: 81, y: 210 }, 130)).toBe(2);
    expect(pickOutdoorVertex(open, { x: 20, y: 100 }, 65)).toBeUndefined();
    expect(pickOutdoorVertex(open, { x: -40, y: 180 }, 7)).toBeUndefined();
  });
});

import type { DoorItem, Point, Wall, WindowItem } from "@app/schema";
import { describe, expect, it } from "vitest";
import {
  doorSwingFootprints,
  getDoorArcPath,
  getDoorGeometry,
  getDoorSweepPoints,
  getWindowGeometry,
  reconcileItemsToWalls,
  translateWallAttachment,
} from "./itemGeometry";

const wall = (ax: number, ay: number, bx: number, by: number): Wall => ({
  id: "w",
  a: { x: ax, y: ay },
  b: { x: bx, y: by },
  thickness: 10,
});

const doorItem = (
  hingeEdge: DoorItem["props"]["hingeEdge"],
  swingSide: DoorItem["props"]["swingSide"],
): DoorItem => ({
  id: "d",
  type: "door",
  wallAttach: { wallId: "w", offset: 40, length: 20 },
  thickness: 18,
  props: { hingeEdge, swingSide },
});

const windowItem = (): WindowItem => ({
  id: "win",
  type: "window",
  wallAttach: { wallId: "w", offset: 40, length: 20 },
  thickness: 18,
  props: {},
});

describe("translateWallAttachment", () => {
  it("preserves the span when the moving start keeps the host aligned and long enough", () => {
    const { wallAttach } = windowItem();
    const original = wall(0, 0, 100, 0);
    expect(
      translateWallAttachment(wallAttach, original, wall(20, 0, 100, 0), {
        x: 20,
        y: 0,
      }),
    ).toBe(wallAttach);
    expect(
      translateWallAttachment(wallAttach, original, wall(45, 0, 100, 0), {
        x: 45,
        y: 0,
      }),
    ).toBeNull();
    expect(
      translateWallAttachment(wallAttach, original, wall(20, 10, 100, 0), {
        x: 20,
        y: 10,
      }),
    ).toBeNull();
  });
});

describe("getWindowGeometry", () => {
  it("centers the opening rect on the wall segment, rotated to the wall's angle", () => {
    const { rect, midline } = getWindowGeometry(
      windowItem(),
      wall(0, 0, 100, 0),
    );
    expect(rect).toEqual({
      x: 40,
      y: -9,
      width: 20,
      height: 18,
      angleDeg: 0,
      cx: 50,
      cy: 0,
    });
    expect(midline).toEqual({ x1: 40, y1: 0, x2: 60, y2: 0 });
  });

  it("reports the wall's angle for a rotated wall", () => {
    const { rect } = getWindowGeometry(windowItem(), wall(0, 0, 0, 100));
    expect(rect.angleDeg).toBeCloseTo(90);
  });
});

describe("getDoorGeometry", () => {
  it("places the hinge at the 'end' edge when hingeEdge is 'end'", () => {
    const geometry = getDoorGeometry(
      doorItem("end", "outside"),
      wall(0, 0, 100, 0),
    );
    // opening spans x=40..60 centered at (50,0); "end" hinge -> +x side
    expect(geometry.hinge).toEqual({ x: 60, y: 0 });
    expect(geometry.tipClosed).toEqual({ x: 40, y: 0 });
  });

  it("places the hinge at the 'start' edge when hingeEdge is 'start'", () => {
    const geometry = getDoorGeometry(
      doorItem("start", "outside"),
      wall(0, 0, 100, 0),
    );
    expect(geometry.hinge).toEqual({ x: 40, y: 0 });
    expect(geometry.tipClosed).toEqual({ x: 60, y: 0 });
  });

  it("swings the open tip to the outside vs. inside normal", () => {
    const outside = getDoorGeometry(
      doorItem("end", "outside"),
      wall(0, 0, 100, 0),
    );
    const inside = getDoorGeometry(
      doorItem("end", "inside"),
      wall(0, 0, 100, 0),
    );
    // normal of a horizontal +x wall is (0, 1); outside = -normal, inside = +normal
    expect(outside.tipOpen).toEqual({ x: 60, y: -20 });
    expect(inside.tipOpen).toEqual({ x: 60, y: 20 });
  });

  it("builds an SVG arc path from the closed tip to the open tip", () => {
    const geometry = getDoorGeometry(
      doorItem("end", "outside"),
      wall(0, 0, 100, 0),
    );
    expect(getDoorArcPath(geometry)).toBe(
      `M 40 0 A 20 20 0 0 ${geometry.sweepFlag} 60 -20`,
    );
  });
});

describe("getDoorSweepPoints", () => {
  const boxOf = (points: { x: number; y: number }[]) => ({
    minX: Math.min(...points.map((p) => p.x)),
    minY: Math.min(...points.map((p) => p.y)),
    maxX: Math.max(...points.map((p) => p.x)),
    maxY: Math.max(...points.map((p) => p.y)),
  });

  it("grows only on the side the leaf actually sweeps", () => {
    // Opening x=40..60 on a horizontal wall, hinge at (60,0), swinging to -y.
    const geometry = getDoorGeometry(
      doorItem("end", "outside"),
      wall(0, 0, 100, 0),
    );
    // Not the hinge padded by the radius on all four sides: +y and +x stay put.
    expect(boxOf(getDoorSweepPoints(geometry))).toEqual({
      minX: 40,
      minY: -20,
      maxX: 60,
      maxY: 0,
    });
  });

  it("includes the arc's own extreme point, not just its two tips", () => {
    // On a 45° wall the arc bulges past both tips: the quarter circle's
    // bottom-most point (hinge - radius in y) lies inside the swept quadrant.
    const geometry = getDoorGeometry(
      doorItem("end", "outside"),
      wall(0, 0, 100, 100),
    );
    const box = boxOf(getDoorSweepPoints(geometry));
    expect(geometry.tipClosed.y).toBeCloseTo(28.2842712);
    expect(geometry.tipOpen.y).toBeCloseTo(28.2842712);
    expect(box.minY).toBeCloseTo(22.4264069); // hinge.y - radius, below both tips
    expect(box.minX).toBeCloseTo(28.2842712);
    expect(box.maxX).toBeCloseTo(56.5685425);
    expect(box.maxY).toBeCloseTo(42.4264069); // the hinge
  });
});

it.each([
  0.2, 1,
])("covers the rotated stroke while keeping the swing's interior free at %s×", (scale) => {
  const host = wall(0, 0, 100, 100);
  const door = doorItem("end", "outside");
  const { hinge, radius, tipClosed, tipOpen, sweepFlag } = getDoorGeometry(
    door,
    host,
  );
  const footprint = doorSwingFootprints(
    [door],
    new Map([[host.id, host]]),
    scale,
  );
  const covered = (point: Point) =>
    footprint.some((polygon) => {
      const crosses = polygon.map((a, index) => {
        const b = polygon[(index + 1) % polygon.length];
        return (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
      });
      return (
        crosses.every((cross) => cross >= -1e-8) ||
        crosses.every((cross) => cross <= 1e-8)
      );
    });
  const start = Math.atan2(tipClosed.y - hinge.y, tipClosed.x - hinge.x);
  const angle = (fraction: number) =>
    start + ((sweepFlag ? 1 : -1) * fraction * Math.PI) / 2;
  const at = (r: number, theta: number) => ({
    x: hinge.x + r * Math.cos(theta),
    y: hinge.y + r * Math.sin(theta),
  });
  const halfStroke = 0.5 / scale;
  for (let step = 0; step <= 72; step++) {
    for (const distance of [radius - halfStroke, radius + halfStroke]) {
      expect(covered(at(distance, angle(step / 72)))).toBe(true);
    }
  }
  expect(covered(hinge)).toBe(true);
  expect(
    covered({ x: (hinge.x + tipOpen.x) / 2, y: (hinge.y + tipOpen.y) / 2 }),
  ).toBe(true);
  expect(covered(at(radius / 2, angle(0.5)))).toBe(false);
});

describe("reconcileItemsToWalls", () => {
  it("clamps an opening back onto a shrunk wall, preserving its length", () => {
    const walls = [wall(0, 0, 50, 0)];
    const items = [windowItem()]; // offset 40, length 20 -> spans 40..60, wall is now 0..50
    const [result] = reconcileItemsToWalls(walls, items);
    expect(result.wallAttach).toEqual({ wallId: "w", offset: 30, length: 20 });
  });

  it("removes an item whose own length no longer fits the shrunk wall", () => {
    const walls = [wall(0, 0, 10, 0)]; // shorter than the window's own 20cm length
    const items = [windowItem()];
    expect(reconcileItemsToWalls(walls, items)).toEqual([]);
  });

  it("leaves an item unchanged when its opening already fits", () => {
    const walls = [wall(0, 0, 100, 0)];
    const items = [windowItem()]; // offset 40, length 20 -> fits within 0..100
    const [result] = reconcileItemsToWalls(walls, items);
    expect(result).toBe(items[0]);
  });

  it("leaves an item unchanged when its wall no longer exists", () => {
    const items = [windowItem()];
    expect(reconcileItemsToWalls([], items)).toEqual(items);
  });
});

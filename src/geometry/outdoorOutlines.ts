import type { OutdoorOutline, Point } from "@app/schema";
import { distToSegment } from "./hit";
import { type rectFrom, segmentIntersectsRect } from "./rect";

export const OUTDOOR_STROKE_WIDTH = 3;

export function sameOutdoorPoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

export function isOutdoorOutline(points: Point[], closed: boolean): boolean {
  const distinct = new Set(points.map(({ x, y }) => `${x},${y}`));
  if (distinct.size < (closed ? 3 : 2)) return false;
  return points.every((point, index) => {
    const next = points[index + 1] ?? (closed ? points[0] : undefined);
    return !next || !sameOutdoorPoint(point, next);
  });
}

export function translateOutdoorPoints(points: Point[], delta: Point): Point[] {
  return points.map(({ x, y }) => ({ x: x + delta.x, y: y + delta.y }));
}

function someOutlineEdge(
  { points, closed }: OutdoorOutline,
  test: (a: Point, b: Point) => boolean,
): boolean {
  return points.some((point, index) => {
    const next = points[index + 1] ?? (closed ? points[0] : undefined);
    return next && test(point, next);
  });
}

export function hitOutdoorOutline(
  outline: OutdoorOutline,
  world: Point,
  tolerance: number,
): boolean {
  return someOutlineEdge(
    outline,
    (a, b) => distToSegment(world, a, b) <= tolerance,
  );
}

export function outdoorOutlineIntersectsRect(
  outline: OutdoorOutline,
  rect: ReturnType<typeof rectFrom>,
): boolean {
  return someOutlineEdge(outline, (a, b) => segmentIntersectsRect(a, b, rect));
}

/** Pick the closest handle in range, keeping vertex order for exact ties. */
export function pickOutdoorVertex(
  points: Point[],
  world: Point,
  tolerance: number,
): number | undefined {
  let nearest: number | undefined;
  let bestDistance = Infinity;
  for (const [index, point] of points.entries()) {
    const distance = Math.hypot(point.x - world.x, point.y - world.y);
    if (distance <= tolerance && distance < bestDistance) {
      nearest = index;
      bestDistance = distance;
    }
  }
  return nearest;
}

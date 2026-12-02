import type { OutdoorOutline, Point } from "@app/schema";
import { nearestPointOnSegment } from "./hit";
import { pointInPolygon } from "./polygon";
import { type rectFrom, segmentIntersectsRect } from "./rect";

export const OUTDOOR_STROKE_WIDTH = 3;
export const OUTDOOR_VERTEX_RADIUS_PX = 6;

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

/** Find the nearest stroke, preferring the topmost outline on exact ties. */
export function nearestOutdoorOutline(
  outlines: readonly OutdoorOutline[],
  world: Point,
  {
    paintedWalls = [],
    maxDistance = Infinity,
  }: {
    paintedWalls?: readonly (readonly Point[])[];
    maxDistance?: number;
  } = {},
): { outline: OutdoorOutline; distance: number } | undefined {
  let nearest: { outline: OutdoorOutline; distance: number } | undefined;
  for (const outline of outlines) {
    const { points, closed } = outline;
    const reach = nearest?.distance ?? maxDistance;
    const distance = points.reduce((closest, point, index) => {
      const next = points[index + 1] ?? (closed ? points[0] : undefined);
      if (!next) return closest;

      const projected = nearestPointOnSegment(world, point, next);
      const distance = Math.hypot(world.x - projected.x, world.y - projected.y);
      // The pointer is outside the wall. A direct hit can still reach the
      // exposed edge of the stroke, but padding can't reach behind the fill.
      if (
        distance > reach ||
        distance >= closest ||
        (distance > OUTDOOR_STROKE_WIDTH / 2 &&
          paintedWalls.some((wall) => pointInPolygon(projected, wall, true)))
      )
        return closest;
      return distance;
    }, Infinity);
    if (distance < Infinity && (!nearest || distance <= nearest.distance)) {
      nearest = { outline, distance };
    }
  }
  return nearest;
}

export function outdoorOutlineIntersectsRect(
  { points, closed }: OutdoorOutline,
  rect: ReturnType<typeof rectFrom>,
): boolean {
  return points.some((point, index) => {
    const next = points[index + 1] ?? (closed ? points[0] : undefined);
    return next && segmentIntersectsRect(point, next, rect);
  });
}

/** Keep each edge’s middle third clear of its own vertex handles. */
export function outdoorVertexRadius(
  points: Point[],
  index: number,
  closed: boolean,
  limit: number,
): number {
  const point = points[index];
  const previous = points[index - 1] ?? (closed ? points.at(-1) : undefined);
  const next = points[index + 1] ?? (closed ? points[0] : undefined);
  return Math.min(
    limit,
    previous
      ? Math.hypot(point.x - previous.x, point.y - previous.y) / 3
      : Infinity,
    next ? Math.hypot(point.x - next.x, point.y - next.y) / 3 : Infinity,
  );
}

/** Pick the closest handle in range, keeping vertex order for exact ties. */
export function pickOutdoorVertex(
  { points, closed }: OutdoorOutline,
  world: Point,
  tolerance: number,
): number | undefined {
  let nearest: number | undefined;
  let bestDistance = Infinity;
  for (const [index, point] of points.entries()) {
    const distance = Math.hypot(point.x - world.x, point.y - world.y);
    if (
      distance < bestDistance &&
      distance <= outdoorVertexRadius(points, index, closed, tolerance)
    ) {
      nearest = index;
      bestDistance = distance;
    }
  }
  return nearest;
}

import type { Outline, Point } from "@app/schema";
import { distToSegment, nearestPointOnSegment } from "./hit";
import { pointInPolygon } from "./polygon";
import { type rectFrom, segmentIntersectsRect } from "./rect";

export const OUTLINE_STROKE_WIDTH = 3;
export const OUTLINE_VERTEX_RADIUS_PX = 6;

export function sameOutlinePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

export function isValidOutline(points: Point[], closed: boolean): boolean {
  const distinct = new Set(points.map(({ x, y }) => `${x},${y}`));
  if (distinct.size < (closed ? 3 : 2)) return false;
  return points.every((point, index) => {
    const next = points[index + 1] ?? (closed ? points[0] : undefined);
    return !next || !sameOutlinePoint(point, next);
  });
}

export function translateOutlinePoints(points: Point[], delta: Point): Point[] {
  return points.map(({ x, y }) => ({ x: x + delta.x, y: y + delta.y }));
}

function distanceToExposedSegment(
  world: Point,
  a: Point,
  b: Point,
  paintedWalls: readonly (readonly Point[])[],
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const cuts = [0, 1];
  for (const wall of paintedWalls) {
    for (const [index, corner] of wall.entries()) {
      const next = wall[(index + 1) % wall.length];
      const ex = next.x - corner.x;
      const ey = next.y - corner.y;
      const cross = dx * ey - dy * ex;
      if (cross === 0) continue;

      const ox = corner.x - a.x;
      const oy = corner.y - a.y;
      const t = (ox * ey - oy * ex) / cross;
      const u = (ox * dy - oy * dx) / cross;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
    }
  }
  cuts.sort((x, y) => x - y);

  // Between wall boundaries the segment is either exposed or inside the
  // union of wall fills. Test the interior so a boundary can end an exposed run.
  const at = (t: number) => ({ x: a.x + t * dx, y: a.y + t * dy });
  let closest = Infinity;
  for (let i = 1; i < cuts.length; i++) {
    const start = cuts[i - 1];
    const end = cuts[i];
    if (start === end) continue;
    const midpoint = at((start + end) / 2);
    if (!paintedWalls.some((wall) => pointInPolygon(midpoint, wall, true))) {
      closest = Math.min(closest, distToSegment(world, at(start), at(end)));
    }
  }
  return closest;
}

/** Find the nearest stroke, preferring the topmost outline on exact ties. */
export function nearestOutlineStroke(
  outlines: readonly Outline[],
  world: Point,
  {
    paintedWalls = [],
    maxDistance = Infinity,
  }: {
    paintedWalls?: readonly (readonly Point[])[];
    maxDistance?: number;
  } = {},
): { outline: Outline; distance: number } | undefined {
  const strokeRadius = OUTLINE_STROKE_WIDTH / 2;
  let nearest: { outline: Outline; distance: number } | undefined;
  for (const outline of outlines) {
    const { points, closed } = outline;
    const reach = nearest?.distance ?? maxDistance;
    const distance = points.reduce((closest, point, index) => {
      const next = points[index + 1] ?? (closed ? points[0] : undefined);
      if (!next) return closest;

      const projected = nearestPointOnSegment(world, point, next);
      const dx = world.x - projected.x;
      const dy = world.y - projected.y;
      let distance = Math.hypot(dx, dy);
      if (distance > reach || distance >= closest) return closest;
      if (distance > strokeRadius && paintedWalls.length > 0) {
        // Check the paint facing the pointer. The centerline can sit behind
        // a wall while part of the round stroke still extends past its face.
        const ratio = strokeRadius / distance;
        const paintedPoint = {
          x: projected.x + dx * ratio,
          y: projected.y + dy * ratio,
        };
        if (
          paintedWalls.some((wall) => pointInPolygon(paintedPoint, wall, true))
        ) {
          distance = distanceToExposedSegment(world, point, next, paintedWalls);
        }
      }
      return distance <= reach ? Math.min(closest, distance) : closest;
    }, Infinity);
    if (distance < Infinity && (!nearest || distance <= nearest.distance)) {
      nearest = { outline, distance };
    }
  }
  return nearest;
}

export function outlineIntersectsRect(
  { points, closed }: Outline,
  rect: ReturnType<typeof rectFrom>,
): boolean {
  return points.some((point, index) => {
    const next = points[index + 1] ?? (closed ? points[0] : undefined);
    return next && segmentIntersectsRect(point, next, rect);
  });
}

/** Keep each edge’s middle third clear of its own vertex handles. */
export function outlineVertexRadius(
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
export function pickOutlineVertex(
  { points, closed }: Outline,
  world: Point,
  tolerance: number,
): number | undefined {
  let nearest: number | undefined;
  let bestDistance = Infinity;
  for (const [index, point] of points.entries()) {
    const distance = Math.hypot(point.x - world.x, point.y - world.y);
    if (
      distance < bestDistance &&
      distance <= outlineVertexRadius(points, index, closed, tolerance)
    ) {
      nearest = index;
      bestDistance = distance;
    }
  }
  return nearest;
}

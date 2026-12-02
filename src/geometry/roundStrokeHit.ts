import type { Point } from "@app/schema";
import { distToSegment, nearestPointOnSegment } from "./hit";
import { pointInPolygon } from "./polygon";

type WallFills = readonly (readonly Point[])[];

// Probe just off a fill boundary, beyond pointInPolygon's boundary tolerance.
const BOUNDARY_PROBE = 1e-5;
const STROKE_EPSILON = 1e-8;

function isCovered(point: Point, walls: WallFills) {
  return walls.some((wall) => pointInPolygon(point, wall, true));
}

function addStrokeCuts(
  origin: Point,
  direction: Point,
  start: Point,
  end: Point,
  radius: number,
  addCut: (offset: number) => void,
) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (length > 0) {
    // Intersect the two straight sides of the stroke's capsule.
    const side =
      ((origin.y - start.y) * dx - (origin.x - start.x) * dy) / length;
    const rate = (direction.y * dx - direction.x * dy) / length;
    if (rate !== 0) {
      addCut((radius - side) / rate);
      addCut((-radius - side) / rate);
    }
  }

  // Intersect the end circles. Extra cuts on the interior of the capsule
  // are harmless because each interval is classified against the full stroke.
  for (const center of [start, end]) {
    const x = center.x - origin.x;
    const y = center.y - origin.y;
    const along = x * direction.x + y * direction.y;
    const across = x * direction.y - y * direction.x;
    const chordSquared = radius * radius - across * across;
    if (chordSquared < 0) continue;
    const halfChord = Math.sqrt(chordSquared);
    addCut(along - halfChord);
    addCut(along + halfChord);
  }
}

function addWallCuts(
  origin: Point,
  direction: Point,
  walls: WallFills,
  addCut: (offset: number) => void,
) {
  for (const wall of walls) {
    for (const [index, corner] of wall.entries()) {
      const next = wall[(index + 1) % wall.length];
      const ex = next.x - corner.x;
      const ey = next.y - corner.y;
      const cross = direction.x * ey - direction.y * ex;
      if (cross === 0) continue;

      const x = corner.x - origin.x;
      const y = corner.y - origin.y;
      const edgeRatio = (x * direction.y - y * direction.x) / cross;
      if (edgeRatio >= -STROKE_EPSILON && edgeRatio <= 1 + STROKE_EPSILON) {
        addCut((x * ey - y * ex) / cross);
      }
    }
  }
}

function distanceToExposedWallBoundary(
  world: Point,
  start: Point,
  end: Point,
  radius: number,
  walls: WallFills,
  reach: number,
) {
  let closest = Infinity;
  for (const wall of walls) {
    for (const [index, a] of wall.entries()) {
      const b = wall[(index + 1) % wall.length];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length === 0 || distToSegment(world, a, b) > Math.min(reach, closest))
        continue;

      const direction = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
      const at = (offset: number) => ({
        x: a.x + direction.x * offset,
        y: a.y + direction.y * offset,
      });
      const cuts = [0, length];
      const addCut = (offset: number) => {
        if (offset > 0 && offset < length) cuts.push(offset);
      };
      addStrokeCuts(a, direction, start, end, radius, addCut);
      addWallCuts(a, direction, walls, addCut);
      cuts.sort((x, y) => x - y);

      // Only a wall boundary inside the stroke and next to open space
      // can end an exposed run. A shared seam has wall paint on both sides.
      for (let i = 1; i < cuts.length; i++) {
        const from = cuts[i - 1];
        const to = cuts[i];
        if (to - from <= STROKE_EPSILON) continue;
        const middle = at((from + to) / 2);
        if (distToSegment(middle, start, end) >= radius - STROKE_EPSILON)
          continue;

        const nx = -direction.y * BOUNDARY_PROBE;
        const ny = direction.x * BOUNDARY_PROBE;
        if (
          isCovered({ x: middle.x + nx, y: middle.y + ny }, walls) &&
          isCovered({ x: middle.x - nx, y: middle.y - ny }, walls)
        )
          continue;
        closest = Math.min(closest, distToSegment(world, at(from), at(to)));
      }
    }
  }
  return closest <= reach ? closest : Infinity;
}

/**
 * Distance for a round stroke hit from a pointer outside the wall fills.
 * Beyond the stroke, add its radius to the distance from the exposed paint
 * so the result uses the same scale as an unobstructed centerline hit.
 */
export function roundStrokeHitDistance(
  world: Point,
  start: Point,
  end: Point,
  radius: number,
  walls: WallFills,
  reach: number,
) {
  const projected = nearestPointOnSegment(world, start, end);
  const dx = world.x - projected.x;
  const dy = world.y - projected.y;
  const distance = Math.hypot(dx, dy);
  if (distance > reach) return Infinity;
  if (distance <= radius || walls.length === 0) return distance;

  const paintedAt = (offset: number) => ({
    x: projected.x + (dx / distance) * offset,
    y: projected.y + (dy / distance) * offset,
  });
  if (!isCovered(paintedAt(radius), walls)) return distance;
  // A stroke tangent to a wall can still be open on the stroke's side.
  if (!isCovered(paintedAt(radius - BOUNDARY_PROBE), walls)) return distance;

  // If the unconstrained nearest point is covered, the closest visible paint
  // lies where the wall fill ends inside the stroke.
  return (
    radius +
    distanceToExposedWallBoundary(
      world,
      start,
      end,
      radius,
      walls,
      reach - radius,
    )
  );
}

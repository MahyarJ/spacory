import type { OutdoorOutline, Point, Wall } from "@app/schema";
import { distToSegment } from "./hit";
import { snapToGrid } from "./snap";
import { projectPointToWall } from "./wall";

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

export function hitOutdoorOutline(
  { points, closed }: OutdoorOutline,
  world: Point,
  tolerance: number,
): boolean {
  return points.some((point, index) => {
    const next = points[index + 1] ?? (closed ? points[0] : undefined);
    return next && distToSegment(world, point, next) <= tolerance;
  });
}

/** Join the nearest painted wall within reach, otherwise snap to the grid. */
export function snapOutdoorPoint(
  world: Point,
  walls: Wall[],
  grid: number,
  tolerance: number,
): Point {
  let nearest: Point | undefined;
  let bestDistance = Infinity;
  for (const wall of walls) {
    const { distance, proj } = projectPointToWall(world, wall);
    if (distance <= wall.thickness / 2 + tolerance && distance < bestDistance) {
      nearest = proj;
      bestDistance = distance;
    }
  }
  return nearest ?? snapToGrid(world, grid);
}

import type { Point } from "@app/schema";

const EPS = 1e-6;

/** A polygon can repeat its first vertex or let the last edge close it. */
export function pointInPolygon(
  point: Point,
  polygon: readonly Point[],
  includeBoundary = false,
): boolean {
  let inside = false;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (dx === 0 && dy === 0) continue;
    const cross = (point.x - a.x) * dy - (point.y - a.y) * dx;
    if (
      Math.abs(cross) <= EPS * Math.hypot(dx, dy) &&
      point.x >= Math.min(a.x, b.x) - EPS &&
      point.x <= Math.max(a.x, b.x) + EPS &&
      point.y >= Math.min(a.y, b.y) - EPS &&
      point.y <= Math.max(a.y, b.y) + EPS
    )
      return includeBoundary;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < a.x + ((point.y - a.y) * dx) / dy
    )
      inside = !inside;
  }
  return inside;
}

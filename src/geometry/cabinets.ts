import type { CabinetRun, Point, Wall } from "@app/schema";
import { distToSegment } from "./hit";
import type { WallGeometry } from "./junction";
import { getWallDirection, getWallLength } from "./wall";

export const DEFAULT_CABINET_DEPTH = 60;
export const CABINET_STROKE_WIDTH = 1.5;
export const CABINET_UPPER_DASH = "6 4";

const SNAP_EPSILON = 1e-8;

export type CabinetFootprint = Omit<CabinetRun, "id">;
export type CabinetEnd = "a" | "b";
export type CabinetFace = {
  wallId: string;
  side: CabinetRun["side"];
  a: Point;
  b: Point;
};

const offset = (p: Point, direction: Point, distance: number): Point => ({
  x: p.x + direction.x * distance,
  y: p.y + direction.y * distance,
});

const projectAlong = (p: Point, origin: Point, direction: Point) =>
  (p.x - origin.x) * direction.x + (p.y - origin.y) * direction.y;

export function getCabinetGeometry(run: CabinetFootprint) {
  const { a, b, depth, side } = run;
  const along = getWallDirection(run);
  // SVG coordinates increase downwards, so this is the right side of a → b.
  const outward = { x: -along.y * side, y: along.x * side };
  return {
    corners: [a, b, offset(b, outward, depth), offset(a, outward, depth)],
    upper: run.upperCabinets
      ? [offset(a, outward, depth / 2), offset(b, outward, depth / 2)]
      : null,
  };
}

/** Within a cabinet hit, reserve a strip at the front for grabbing the run. */
export function hitCabinetFront(
  point: Point,
  run: CabinetFootprint,
  scale: number,
) {
  const [, , frontB, frontA] = getCabinetGeometry(run).corners;
  const reach = Math.min(12 / scale, run.depth / 3);
  return distToSegment(point, frontA, frontB) <= reach;
}

export function getCabinetEndHandles(
  run: CabinetFootprint,
): Record<CabinetEnd, Point> {
  const [a, b, frontB, frontA] = getCabinetGeometry(run).corners;
  return {
    a: { x: (a.x + frontA.x) / 2, y: (a.y + frontA.y) / 2 },
    b: { x: (b.x + frontB.x) / 2, y: (b.y + frontB.y) / 2 },
  };
}

/** Reserve the middle third of the run for dragging the whole cabinet. */
export function cabinetHandleRadius(
  run: CabinetFootprint,
  scale: number,
  radiusPx: number,
) {
  return Math.min(radiusPx / scale, getWallLength(run) / 3);
}

/** Adjust the centerline around the opposite handle, preserving depth and side. */
export function moveCabinetEnd(
  run: CabinetFootprint,
  end: CabinetEnd,
  target: Point,
) {
  const ends = { ...getCabinetEndHandles(run), [end]: target };
  const along = getWallDirection(ends);
  const outward = { x: -along.y * run.side, y: along.x * run.side };
  const next = {
    ...run,
    a: offset(ends.a, outward, -run.depth / 2),
    b: offset(ends.b, outward, -run.depth / 2),
  };
  return isValidCabinet(next) ? next : run;
}

export function isValidCabinet(run: CabinetFootprint): boolean {
  const length = getWallLength(run);
  if (
    !Number.isFinite(length) ||
    length <= 0 ||
    !Number.isFinite(run.depth) ||
    run.depth <= 0
  )
    return false;
  const { corners } = getCabinetGeometry(run);
  return (
    corners.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)) &&
    getWallLength({ a: corners[0], b: corners[3] }) > 0 &&
    getWallLength({ a: corners[1], b: corners[2] }) > 0
  );
}

export function translateCabinet<T extends CabinetFootprint>(
  run: T,
  delta: Point,
): T {
  return { ...run, a: offset(run.a, delta, 1), b: offset(run.b, delta, 1) };
}

export function resizeCabinet(
  run: CabinetRun,
  {
    length = getWallLength(run),
    depth = run.depth,
    upperCabinets = run.upperCabinets,
  }: { length?: number; depth?: number; upperCabinets?: boolean },
): CabinetRun {
  if (!Number.isFinite(length) || length <= 0) return run;
  const sameLength = length === getWallLength(run);
  if (sameLength && depth === run.depth && upperCabinets === run.upperCabinets)
    return run;
  const next = {
    ...run,
    b: sameLength ? run.b : offset(run.a, getWallDirection(run), length),
    depth,
    upperCabinets,
  };
  return isValidCabinet(next) ? next : run;
}

export function getCabinetFaces(
  walls: Wall[],
  geometry: WallGeometry,
): CabinetFace[] {
  return walls.flatMap((wall): CabinetFace[] => {
    const quad = geometry.walls.get(wall.id);
    if (!quad) return [];
    const direction = getWallDirection(wall);
    const faces: CabinetFace[] = [
      { wallId: wall.id, side: 1, a: quad[0], b: quad[1] },
      { wallId: wall.id, side: -1, a: quad[3], b: quad[2] },
    ];
    // A miter can consume the whole side of a very short wall.
    return faces.filter(
      ({ a, b }) => (b.x - a.x) * direction.x + (b.y - a.y) * direction.y > 0,
    );
  });
}

export function findFlushCabinetFace(
  run: CabinetFootprint,
  faces: CabinetFace[],
) {
  return (
    faces.find((face) => {
      const along = getWallDirection(face);
      const normal = { x: -along.y, y: along.x };
      const a = projectAlong(run.a, face.a, along);
      const b = projectAlong(run.b, face.a, along);
      return (
        Math.sign(b - a) * face.side === run.side &&
        Math.max(a, b) > 0 &&
        Math.min(a, b) < getWallLength(face) &&
        Math.abs(projectAlong(run.a, face.a, normal)) <= SNAP_EPSILON &&
        Math.abs(projectAlong(run.b, face.a, normal)) <= SNAP_EPSILON
      );
    }) ?? null
  );
}

function cabinetSnapRange(scale: number) {
  return Math.min(12 / scale, 24);
}

/** Project a grabbed end along its current face while the drag stays near it. */
export function resizeCabinetAlongFace(
  run: CabinetFootprint,
  end: CabinetEnd,
  travel: Point,
  face: CabinetFace,
  scale: number,
  held: boolean,
) {
  const along = getWallDirection(run);
  const across = travel.x * -along.y + travel.y * along.x;
  if (Math.abs(across) > cabinetSnapRange(scale) * (held ? 1.5 : 1))
    return null;

  const outward = end === "a" ? { x: -along.x, y: -along.y } : along;
  const fixed = run[end === "a" ? "b" : "a"];
  const length = getWallLength(run);
  const limit = Math.max(
    length,
    projectAlong(face.a, fixed, outward),
    projectAlong(face.b, fixed, outward),
  );
  const nextLength = Math.min(
    limit,
    length + travel.x * outward.x + travel.y * outward.y,
  );
  if (nextLength <= SNAP_EPSILON) return run;
  const next = {
    ...run,
    [end]: offset(run[end], outward, nextLength - length),
  };
  return isValidCabinet(next) ? next : run;
}

function snapToFace(
  run: CabinetFootprint,
  face: CabinetFace,
  range: number,
  moving: boolean,
) {
  const span = getWallLength(face);
  const along = getWallDirection(face);
  const a = projectAlong(run.a, face.a, along);
  const b = projectAlong(run.b, face.a, along);
  const direction = b >= a ? 1 : -1;
  let start = Math.max(0, Math.min(a, span));
  let end = Math.max(0, Math.min(b, span));

  if (moving) {
    const length = getWallLength(run);
    if (length > span + SNAP_EPSILON) return null;
    const midpoint = (a + b) / 2;
    const edge = Math.max(0, Math.min(midpoint - length / 2, span - length));
    start = direction === 1 ? edge : edge + length;
    end = direction === 1 ? edge + length : edge;
  } else if (Math.abs(b - a) <= SNAP_EPSILON) {
    // A perpendicular run projects to a point. It can still be drawn free.
    return null;
  }

  const backA = offset(face.a, along, start);
  const backB = offset(face.a, along, end);
  const distanceA = getWallLength({ a: run.a, b: backA });
  const distanceB = getWallLength({ a: run.b, b: backB });
  if (Math.max(distanceA, distanceB) > range) return null;
  const snapped = {
    ...run,
    a: backA,
    b: backB,
    side: (face.side * direction) as CabinetRun["side"],
  };
  return isValidCabinet(snapped)
    ? { run: snapped, face, distance: distanceA + distanceB }
    : null;
}

export function previewCabinetSnap(
  run: CabinetFootprint,
  faces: CabinetFace[],
  heldFace: CabinetFace | null,
  scale: number,
  moving = false,
): { run: CabinetFootprint; face: CabinetFace | null } {
  const engage = cabinetSnapRange(scale);
  if (heldFace) {
    const current = snapToFace(run, heldFace, engage * 1.5, moving);
    if (current) return current;
  }
  let best: ReturnType<typeof snapToFace> = null;
  for (const face of faces) {
    const candidate = snapToFace(run, face, engage, moving);
    if (candidate && (!best || candidate.distance < best.distance))
      best = candidate;
  }
  return best ?? { run, face: null };
}

import type { Point, StairFlight } from "@app/schema";
import { pointInPolygon } from "./polygon";
import { pointInRect, type rectFrom, segmentIntersectsRect } from "./rect";

type Flight = Omit<StairFlight, "id">;

export const DEFAULT_STAIR = { width: 100, treadCount: 12 };
export const MIN_STAIR_DIMENSION = 1;
export const MAX_STAIR_TREADS = 1000;
export const STAIR_STROKE_WIDTH = 2;
export const STAIR_TREAD_STROKE_WIDTH = STAIR_STROKE_WIDTH / 2;
export const STAIR_HANDLE_RADIUS_PX = 6;

// Reconstructing a diagonal endpoint can round a 1 cm run slightly down.
const RUN_ROUNDING_TOLERANCE = 1e-6;

export const getStairRun = ({ a, b }: Pick<Flight, "a" | "b">) =>
  Math.hypot(b.x - a.x, b.y - a.y);

export const isValidTreadCount = (count: number) =>
  Number.isInteger(count) && count >= 1 && count <= MAX_STAIR_TREADS;

function stairAxes(flight: Pick<Flight, "a" | "b">) {
  const { a, b } = flight;
  const run = getStairRun(flight);
  const along = { x: (b.x - a.x) / run, y: (b.y - a.y) / run };
  return { run, along, across: { x: -along.y, y: along.x } };
}

function offset(point: Point, direction: Point, distance: number): Point {
  return {
    x: point.x + direction.x * distance,
    y: point.y + direction.y * distance,
  };
}

export function getStairFootprint(flight: Flight) {
  const { a, b, width } = flight;
  const { across } = stairAxes(flight);
  const half = width / 2;
  return [
    offset(a, across, -half),
    offset(b, across, -half),
    offset(b, across, half),
    offset(a, across, half),
  ];
}

export function isValidStair(flight: Flight) {
  const { width, treadCount, upTo } = flight;
  const run = getStairRun(flight);
  if (
    !Number.isFinite(run) ||
    run < MIN_STAIR_DIMENSION - RUN_ROUNDING_TOLERANCE ||
    !Number.isFinite(width) ||
    width < MIN_STAIR_DIMENSION ||
    !isValidTreadCount(treadCount) ||
    (upTo !== "a" && upTo !== "b")
  )
    return false;
  const footprint = getStairFootprint(flight);
  return footprint.every(({ x, y }, index) => {
    const next = footprint[(index + 1) % footprint.length];
    const edge = Math.hypot(next.x - x, next.y - y);
    return Number.isFinite(edge) && edge >= MIN_STAIR_DIMENSION / 2;
  });
}

export function resizeStairRun(stair: Flight, run: number): Point {
  return offset(stair.a, stairAxes(stair).along, run);
}

export function getStairGeometry(flight: Flight) {
  const { a, b, width, treadCount, upTo } = flight;
  const { run, along, across } = stairAxes(flight);
  const half = width / 2;
  // The two ends bound the first and last treads.
  const treads = Array.from({ length: treadCount - 1 }, (_, index) => {
    const center = offset(a, along, (run / treadCount) * (index + 1));
    return [offset(center, across, -half), offset(center, across, half)];
  });
  const direction = upTo === "b" ? along : { x: -along.x, y: -along.y };
  const bottom = upTo === "b" ? a : b;
  const top = upTo === "b" ? b : a;
  const inset = Math.min(20, run / 6, width / 4);
  const radius = inset / 3;
  const tail = offset(bottom, direction, inset);
  const tip = offset(top, direction, -inset);
  const headBase = offset(tip, direction, -inset);
  return {
    footprint: getStairFootprint(flight),
    treads,
    arrow: {
      tail,
      radius,
      strokeWidth: Math.min(STAIR_STROKE_WIDTH, radius),
      shaft: [offset(tail, direction, radius), tip],
      head: [
        offset(headBase, across, -inset / 2),
        tip,
        offset(headBase, across, inset / 2),
      ],
    },
  };
}

export function hitStair(flight: Flight, point: Point) {
  return pointInPolygon(point, getStairFootprint(flight), true);
}

export function stairIntersectsRect(
  flight: Flight,
  rect: ReturnType<typeof rectFrom>,
) {
  const footprint = getStairFootprint(flight);
  return (
    pointInPolygon({ x: rect.x, y: rect.y }, footprint, true) ||
    footprint.some(
      (corner, index) =>
        pointInRect(corner, rect) ||
        segmentIntersectsRect(
          corner,
          footprint[(index + 1) % footprint.length],
          rect,
        ),
    )
  );
}

export function stairHandleRadius(
  flight: Flight,
  scale: number,
  radiusPx = STAIR_HANDLE_RADIUS_PX,
) {
  return Math.min(radiusPx / scale, getStairRun(flight) / 3);
}

import type {
  Point,
  Staircase,
  StairExtension,
  StairFlight,
  StairLanding,
} from "@app/schema";
import { pointInPolygon } from "./polygon";
import { pointInRect, type rectFrom, segmentIntersectsRect } from "./rect";

type Flight = Omit<StairFlight, "id">;
type Run = Pick<Flight, "a" | "b" | "treadCount">;
export type StairEnd = "a" | "b";

export const DEFAULT_STAIR_WIDTH = 100;
export const DEFAULT_STAIR_TREAD_DEPTH = 28;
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

export function stairAxes(flight: Pick<Flight, "a" | "b">) {
  const { a, b } = flight;
  const run = getStairRun(flight);
  const along = { x: (b.x - a.x) / run, y: (b.y - a.y) / run };
  return { run, along, across: { x: -along.y, y: along.x } };
}

export function offsetStairPoint(
  point: Point,
  direction: Point,
  distance: number,
): Point {
  return {
    x: point.x + direction.x * distance,
    y: point.y + direction.y * distance,
  };
}

/** The rectangular footprint of the original flight. */
export function getStairFootprint(flight: Pick<Flight, "a" | "b" | "width">) {
  const { a, b, width } = flight;
  const { across } = stairAxes(flight);
  const half = width / 2;
  return [
    offsetStairPoint(a, across, -half),
    offsetStairPoint(b, across, -half),
    offsetStairPoint(b, across, half),
    offsetStairPoint(a, across, half),
  ];
}

function isValidFlight(flight: Flight) {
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
  return offsetStairPoint(stair.a, stairAxes(stair).along, run);
}

export function stairDistance(from: Point, to: Point, axis: Point) {
  return (to.x - from.x) * axis.x + (to.y - from.y) * axis.y;
}

export const stairTreadDepth = (stair: Run) =>
  getStairRun(stair) / stair.treadCount;

export const stairExtensionKey = (end: StairEnd) =>
  end === "a" ? "before" : "after";

export function oppositeStairEnd(end: StairEnd): StairEnd {
  return end === "a" ? "b" : "a";
}

function landingLayout(incoming: Run, width: number, landing: StairLanding) {
  const { along, across } = stairAxes(incoming);
  const side = { x: across.x * landing.side, y: across.y * landing.side };
  const at = (depth: number, lateral: number) =>
    offsetStairPoint(offsetStairPoint(incoming.b, along, depth), side, lateral);
  const half = width / 2;
  const lateral = landing.turn === 90 ? half : landing.offset + half;
  const footprint = [
    at(0, -half),
    at(landing.depth, -half),
    at(landing.depth, lateral),
    at(0, lateral),
  ];
  if (landing.turn === 90) {
    return {
      footprint,
      walk: [at(landing.depth - half, 0)],
      exit: at(landing.depth - half, half),
      direction: side,
    };
  }
  return {
    footprint,
    walk: [at(landing.depth / 2, 0), at(landing.depth / 2, landing.offset)],
    exit: at(0, landing.offset),
    direction: { x: -along.x, y: -along.y },
  };
}

function extensionLayout(
  stair: Flight,
  incoming: Run,
  extension: StairExtension,
) {
  const landing =
    extension.landing &&
    landingLayout(incoming, stair.width, extension.landing);
  const a = landing?.exit ?? incoming.b;
  const direction = landing?.direction ?? stairAxes(incoming).along;
  const run = {
    a,
    b: offsetStairPoint(
      a,
      direction,
      extension.treadCount * stairTreadDepth(stair),
    ),
    treadCount: extension.treadCount,
  };
  return { run, landing, extension, incoming };
}

export function stairBranch(stair: Omit<Staircase, "id">, end: StairEnd) {
  let incoming: Run = {
    a: stair[oppositeStairEnd(end)],
    b: stair[end],
    treadCount: stair.treadCount,
  };
  return (stair[stairExtensionKey(end)] ?? []).map((extension) => {
    const next = extensionLayout(stair, incoming, extension);
    incoming = next.run;
    return next;
  });
}

/** The last run oriented in the direction in which a new addition is drawn. */
export function stairTerminal(
  stair: Omit<Staircase, "id">,
  end: StairEnd,
): Run {
  return (
    stairBranch(stair, end).at(-1)?.run ?? {
      a: stair[oppositeStairEnd(end)],
      b: stair[end],
      treadCount: stair.treadCount,
    }
  );
}

function stairSections(stair: Omit<Staircase, "id">) {
  const before = stairBranch(stair, "a")
    .reverse()
    .flatMap(({ run, landing }) => [
      { run: { ...run, a: run.b, b: run.a } },
      ...(landing
        ? [{ landing: { ...landing, walk: landing.walk.toReversed() } }]
        : []),
    ]);
  const after = stairBranch(stair, "b").flatMap(({ run, landing }) => [
    ...(landing ? [{ landing }] : []),
    { run },
  ]);
  const sections: (
    | { run: Run }
    | { landing: ReturnType<typeof landingLayout> }
  )[] = [...before, { run: stair }, ...after];
  return sections.map((section) =>
    "run" in section
      ? {
          ...section,
          footprint: getStairFootprint({ ...section.run, width: stair.width }),
        }
      : { ...section, footprint: section.landing.footprint },
  );
}

export function getStairFootprints(stair: Omit<Staircase, "id">) {
  return stairSections(stair).map(({ footprint }) => footprint);
}

function overlaps(a: Point[], b: Point[]) {
  // For rectangles, the two edge normals of each shape are separating axes.
  return [a, b].every((shape) =>
    [0, 1].every((index) => {
      const along = stairAxes({ a: shape[index], b: shape[index + 1] }).along;
      const p = a.map((point) => stairDistance(shape[0], point, along));
      const q = b.map((point) => stairDistance(shape[0], point, along));
      return (
        Math.min(Math.max(...p), Math.max(...q)) -
          Math.max(Math.min(...p), Math.min(...q)) >
        RUN_ROUNDING_TOLERANCE
      );
    }),
  );
}

export function isValidStair(stair: Omit<Staircase, "id">) {
  if (!isValidFlight(stair)) return false;
  if (!stair.before?.length && !stair.after?.length) return true;
  for (const branch of [stair.before, stair.after]) {
    if (
      branch?.some(
        ({ treadCount, landing }) =>
          !isValidTreadCount(treadCount) ||
          (landing &&
            ((landing.side !== 1 && landing.side !== -1) ||
              !Number.isFinite(landing.depth) ||
              landing.depth < stair.width - RUN_ROUNDING_TOLERANCE ||
              (landing.turn !== 90 &&
                (landing.turn !== 180 ||
                  !Number.isFinite(landing.offset) ||
                  landing.offset < stair.width - RUN_ROUNDING_TOLERANCE)))),
      )
    )
      return false;
  }
  const footprints = getStairFootprints(stair);
  return footprints.every(
    (shape, i) =>
      shape.every((point, index) => {
        const edge = getStairRun({
          a: point,
          b: shape[(index + 1) % shape.length],
        });
        return Number.isFinite(edge) && edge >= MIN_STAIR_DIMENSION / 2;
      }) && !footprints.slice(0, i).some((other) => overlaps(shape, other)),
  );
}

function runTreads(run: Run, width: number) {
  const { a, treadCount } = run;
  const { along, across } = stairAxes(run);
  return Array.from({ length: treadCount - 1 }, (_, index) => {
    const center = offsetStairPoint(
      a,
      along,
      stairTreadDepth(run) * (index + 1),
    );
    return [
      offsetStairPoint(center, across, -width / 2),
      offsetStairPoint(center, across, width / 2),
    ];
  });
}

/** Remove the part of an edge shared with either neighbor in the route. */
function exposedEdge(a: Point, b: Point, neighbors: Point[][]): Point[][] {
  const { run, along, across } = stairAxes({ a, b });
  let spans = [[0, run]];
  for (const shape of neighbors) {
    for (let i = 0; i < shape.length; i++) {
      const p = shape[i];
      const q = shape[(i + 1) % shape.length];
      if (
        [p, q].some(
          (point) =>
            Math.abs(stairDistance(a, point, across)) > RUN_ROUNDING_TOLERANCE,
        )
      )
        continue;
      const [start, end] = [p, q]
        .map((point) => stairDistance(a, point, along))
        .sort((x, y) => x - y);
      spans = spans.flatMap(([low, high]) => {
        if (start >= high || end <= low) return [[low, high]];
        return [
          [low, start],
          [end, high],
        ].filter(([x, y]) => y - x > RUN_ROUNDING_TOLERANCE);
      });
    }
  }
  return spans.map(([low, high]) => [
    offsetStairPoint(a, along, low),
    offsetStairPoint(a, along, high),
  ]);
}

export function getStairGeometry(
  stair: Omit<Staircase, "id">,
  additionEnd?: StairEnd,
) {
  const { width, upTo } = stair;
  const sections = stairSections(stair);
  const addedFlight = additionEnd === "a" ? 0 : sections.length - 1;
  const showSection = (index: number) =>
    !additionEnd ||
    index === addedFlight ||
    (Math.abs(index - addedFlight) === 1 && "landing" in sections[index]);
  // Extension previews draw only the new surfaces. All sections still belong
  // to the ascent route and contribute the edges shared with the addition.
  const boundary =
    sections.length === 1
      ? []
      : sections.flatMap(({ footprint }, index) => {
          if (!showSection(index)) return [];
          const neighbors = [
            sections[index - 1]?.footprint,
            sections[index + 1]?.footprint,
          ].filter((shape) => shape !== undefined);
          return footprint.flatMap((point, vertex) =>
            exposedEdge(
              point,
              footprint[(vertex + 1) % footprint.length],
              neighbors,
            ),
          );
        });

  const treads: Point[][] = [];
  const joins: Point[][] = [];
  const route: Point[] = [];
  for (const [index, section] of sections.entries()) {
    if ("landing" in section) {
      route.push(...section.landing.walk);
      continue;
    }
    const { run } = section;
    route.push(run.a, run.b);
    const shown = showSection(index);
    if (shown) treads.push(...runTreads(run, width));
    const { footprint } = section;
    const previous = sections[index - 1];
    const next = sections[index + 1];
    if (previous && "landing" in previous) {
      if (shown || showSection(index - 1))
        joins.push([footprint[0], footprint[3]]);
    } else if (index > 0 && shown) {
      treads.push([footprint[0], footprint[3]]);
    }
    if (next && "landing" in next && (shown || showSection(index + 1)))
      joins.push([footprint[1], footprint[2]]);
  }

  if (upTo === "a") route.reverse();
  const start = route[0];
  const finish = route.at(-1)!;
  const first = stairAxes({ a: start, b: route[1] });
  const last = stairAxes({ a: route.at(-2)!, b: finish });
  const inset = Math.min(20, first.run / 6, last.run / 6, width / 4);
  const radius = inset / 3;
  const tail = offsetStairPoint(start, first.along, inset);
  const tip = offsetStairPoint(finish, last.along, -inset);
  const headBase = offsetStairPoint(tip, last.along, -inset);
  const shaft = [
    offsetStairPoint(tail, first.along, radius),
    ...route
      .slice(1, -1)
      .filter(
        (point, index) =>
          getStairRun({ a: point, b: route[index] }) > RUN_ROUNDING_TOLERANCE,
      ),
    tip,
  ];
  return {
    footprint: sections[0].footprint,
    boundary,
    joins,
    treads,
    arrow: {
      tail,
      radius,
      strokeWidth: Math.min(STAIR_TREAD_STROKE_WIDTH, radius),
      shaft,
      head: [
        offsetStairPoint(
          headBase,
          last.across,
          upTo === "b" ? -inset / 2 : inset / 2,
        ),
        tip,
        offsetStairPoint(
          headBase,
          last.across,
          upTo === "b" ? inset / 2 : -inset / 2,
        ),
      ],
    },
  };
}

export function hitStair(stair: Omit<Staircase, "id">, point: Point) {
  return getStairFootprints(stair).some((footprint) =>
    pointInPolygon(point, footprint, true),
  );
}

export function stairIntersectsRect(
  stair: Omit<Staircase, "id">,
  rect: ReturnType<typeof rectFrom>,
) {
  return getStairFootprints(stair).some(
    (footprint) =>
      pointInPolygon({ x: rect.x, y: rect.y }, footprint, true) ||
      footprint.some(
        (corner, index) =>
          pointInRect(corner, rect) ||
          segmentIntersectsRect(
            corner,
            footprint[(index + 1) % footprint.length],
            rect,
          ),
      ),
  );
}

export function stairHandleRadius(
  flight: Pick<Flight, "a" | "b">,
  scale: number,
  radiusPx = STAIR_HANDLE_RADIUS_PX,
) {
  return Math.min(radiusPx / scale, getStairRun(flight) / 3);
}

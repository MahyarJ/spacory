import type {
  Plan,
  Point,
  Staircase,
  StairExtension,
  StairLanding,
} from "@app/schema";
import {
  DEFAULT_STAIR_TREAD_DEPTH,
  DEFAULT_STAIR_WIDTH,
  getStairRun,
  isValidStair,
  MAX_STAIR_TREADS,
  MIN_STAIR_DIMENSION,
  offsetStairPoint,
  oppositeStairEnd,
  type StairEnd,
  stairAxes,
  stairBranch,
  stairDistance,
  stairExtensionKey,
  stairTerminal,
  stairTreadDepth,
} from "./stairs";

const TOLERANCE = 1e-6;
const INVALID_LAYOUT =
  "The stair would overlap itself or leave too little room for a flight or landing.";

type StairResult = { stair: Staircase } | { error: string };
type StairDrawResult =
  | {
      stair: Staircase;
      source?: Staircase;
      changedIncoming?: boolean;
      landing?: StairLanding;
    }
  | { error: string };

export interface StairDraw {
  point: Point;
  connection?: { id: string; end: StairEnd };
  landingDimensions?: { depth?: number; offset?: number };
  target?: Point;
  confirmation?: { point: Point; source: Staircase; finish: boolean };
}

export interface StairRunRef {
  end: StairEnd;
  /** Index outward from the original run. Omitted for the original run. */
  index?: number;
}

export const ORIGINAL_STAIR_RUN: StairRunRef = { end: "b" };

export type StairEdit =
  | { kind: "width"; value: number }
  | { kind: "count"; ref: StairRunRef; value: number | null }
  | { kind: "run"; ref: StairRunRef; value: number }
  | {
      kind: "landing";
      ref: Required<StairRunRef>;
      dimension: "depth" | "offset";
      value: number;
    }
  | { kind: "handle"; ref: StairHandleRef; target: Point }
  | { kind: "reverse" };

export type StairHandleRef =
  | { end: StairEnd; join?: number }
  | { resize: StairRunRef };

interface StairHandle {
  ref: StairHandleRef;
  flight?: StairRunRef;
  run: ReturnType<typeof stairTerminal>;
  point: Point;
  dragFrom?: Point;
}

function checked(stair: Staircase): StairResult {
  return isValidStair(stair) ? { stair } : { error: INVALID_LAYOUT };
}

export function sameStairPoint(a: Point, b: Point) {
  return getStairRun({ a, b }) <= TOLERANCE;
}

function minimumStairTreads(depth: number) {
  return Math.max(1, Math.ceil((MIN_STAIR_DIMENSION - TOLERANCE) / depth));
}

export function fitStairTreads(run: number, depth: number) {
  if (!Number.isFinite(run) || run < MIN_STAIR_DIMENSION - TOLERANCE) return 0;
  const ideal = run / depth;
  const lower = Math.floor(ideal);
  const nearest = ideal - lower <= 0.5 + TOLERANCE ? lower : lower + 1;
  return Math.min(
    MAX_STAIR_TREADS,
    Math.max(minimumStairTreads(depth), nearest),
  );
}

/** A shorter terminal run occupies a subset of the same rectangle. */
function fitTerminalRun(
  requested: number,
  depth: number,
  build: (count: number) => Staircase,
): StairResult {
  const count = fitStairTreads(requested, depth);
  if (!count) return { error: "A flight needs room for at least one tread." };
  const closest = checked(build(count));
  if ("stair" in closest) return closest;

  let low = minimumStairTreads(depth);
  let high = count - 1;
  let best: StairResult = closest;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = checked(build(middle));
    if ("stair" in candidate) {
      best = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}

function fitIntermediateRun(
  stair: Staircase,
  requested: number,
  depth: number,
  build: (count: number) => Staircase,
): StairResult {
  const ideal = requested / depth;
  const minimum = minimumStairTreads(depth);
  let shorter = Math.min(MAX_STAIR_TREADS, Math.floor(ideal));
  let longer = Math.max(minimum, shorter + 1);
  // Moving the uphill route can create or clear an overlap in either direction.
  // Visit counts by distance from the request, with the shorter one first at a tie.
  while (shorter >= minimum || longer <= MAX_STAIR_TREADS) {
    const useShorter =
      longer > MAX_STAIR_TREADS ||
      (shorter >= minimum && ideal <= (shorter + longer) / 2 + TOLERANCE);
    const candidate = build(useShorter ? shorter-- : longer++);
    if (candidate === stair) return { stair };
    const result = checked(candidate);
    if ("stair" in result) return result;
  }
  return { stair };
}

export function resolveStairConnection(plan: Plan, draw: StairDraw) {
  const end = draw.connection?.end;
  if (!end) return;
  const stair = plan.stairs?.find(({ id }) => id === draw.connection?.id);
  if (!stair || !sameStairPoint(stairTerminal(stair, end).b, draw.point))
    return;
  return { stair, end };
}

export function pickStairDrawStart(
  plan: Plan,
  point: Point,
  snapped: Point,
  radius: number,
): StairDraw {
  let nearest: StairDraw = { point: snapped };
  let distance = radius;
  for (const stair of plan.stairs ?? []) {
    for (const end of ["a", "b"] as const) {
      const endpoint = stairTerminal(stair, end).b;
      const next = getStairRun({ a: point, b: endpoint });
      if (next > distance) continue;
      distance = next;
      nearest = { point: endpoint, connection: { id: stair.id, end } };
    }
  }
  return nearest;
}

function replaceExtension(
  stair: Staircase,
  { end, index }: Required<StairRunRef>,
  extension: StairExtension,
) {
  const key = stairExtensionKey(end);
  return { ...stair, [key]: stair[key]!.with(index, extension) };
}

function shortenTerminal(stair: Staircase, end: StairEnd, count: number) {
  const branch = stair[stairExtensionKey(end)];
  if (branch?.length) {
    return replaceExtension(
      stair,
      { end, index: branch.length - 1 },
      {
        ...branch.at(-1)!,
        treadCount: count,
      },
    );
  }
  const terminal = stairTerminal(stair, end);
  return {
    ...stair,
    treadCount: count,
    [end]: offsetStairPoint(
      terminal.a,
      stairAxes(terminal).along,
      count * stairTreadDepth(stair),
    ),
  };
}

export function previewStairDraw(
  plan: Plan,
  draw: StairDraw,
  target: Point,
): StairDrawResult {
  if (sameStairPoint(draw.point, target))
    return { error: "Draw to a different point." };
  const connection = resolveStairConnection(plan, draw);
  if (!connection) {
    const { along, run } = stairAxes({ a: draw.point, b: target });
    const depth = DEFAULT_STAIR_TREAD_DEPTH;
    const treadCount = fitStairTreads(run, depth);
    if (!treadCount)
      return { error: "A flight needs room for at least one tread." };
    return checked({
      width: DEFAULT_STAIR_WIDTH,
      treadCount,
      id: "draft",
      a: draw.point,
      b: offsetStairPoint(draw.point, along, treadCount * depth),
      upTo: "b",
    });
  }
  const { stair: source, end } = connection;
  const depth = stairTreadDepth(source);
  const incoming = stairTerminal(source, end);
  const { along, across } = stairAxes(incoming);
  const longitudinal = stairDistance(incoming.b, target, along);
  const lateral = stairDistance(incoming.b, target, across);
  const side = lateral < 0 ? -1 : 1;
  const width = source.width;
  const separation = Math.abs(lateral);
  // A forward target uses the incoming axis. Off to the side, moving back
  // far enough for an outgoing tread switches the proposed turn to a return.
  const turn =
    separation <= width / 2 || longitudinal >= separation
      ? undefined
      : longitudinal <= -Math.max(depth, MIN_STAIR_DIMENSION) + TOLERANCE
        ? 180
        : 90;
  const dimensions = draw.landingDimensions;
  let landing: StairLanding | undefined;
  let requested = longitudinal;
  let stair = source;

  if (turn === 90) {
    const naturalDepth = longitudinal + width / 2;
    const landingDepth = Math.max(width, dimensions?.depth ?? naturalDepth);
    requested = separation - width / 2;
    if (requested < Math.max(depth, MIN_STAIR_DIMENSION) - TOLERANCE)
      return {
        error:
          "There is too little room for the landing and a whole outgoing tread.",
      };
    // Grid snap can put a perpendicular target behind the incoming end by
    // up to half a cell diagonal. Extend the landing forward in that case.
    const snapTolerance = plan.meta.gridSize / Math.SQRT2;
    if (
      longitudinal < -snapTolerance - TOLERANCE &&
      dimensions?.depth === undefined
    ) {
      // Recover whole treads only when the target is behind the end.
      // Keep the proposed exit axis fixed and preview the shortened run.
      const removed = Math.ceil((width - naturalDepth - TOLERANCE) / depth);
      const count = incoming.treadCount - removed;
      if (count < 1 || count * depth < MIN_STAIR_DIMENSION - TOLERANCE)
        return {
          error:
            "The landing would leave too little room for a whole incoming tread.",
        };
      stair = shortenTerminal(source, end, count);
      landing = { turn: 90, side, depth: naturalDepth + removed * depth };
    } else {
      landing = { turn: 90, side, depth: landingDepth };
    }
  } else if (turn === 180) {
    const offset = Math.max(width, dimensions?.offset ?? width);
    const landingDepth = Math.max(width, dimensions?.depth ?? width);
    requested = -longitudinal;
    if (requested < Math.max(depth, MIN_STAIR_DIMENSION) - TOLERANCE)
      return {
        error:
          "A return needs room for two full flight widths and a whole outgoing tread.",
      };
    landing = { turn: 180, side, depth: landingDepth, offset };
  }
  if (requested < MIN_STAIR_DIMENSION - TOLERANCE)
    return {
      error: "Draw ahead to continue or draw to the side to turn.",
    };
  const key = stairExtensionKey(end);
  const result = fitTerminalRun(requested, depth, (treadCount) => ({
    ...stair,
    [key]: [
      ...(stair[key] ?? []),
      landing ? { treadCount, landing } : { treadCount },
    ],
  }));
  return "stair" in result
    ? {
        stair: result.stair,
        source,
        changedIncoming: stair !== source,
        landing,
      }
    : result;
}

export function stairHandles(stair: Staircase) {
  const handles: StairHandle[] = [];
  for (const end of ["a", "b"] as const) {
    const branch = stairBranch(stair, end);
    const tip = branch.at(-1)?.run ?? stairTerminal(stair, end);
    handles.push({
      ref: { end },
      flight: branch.length
        ? { end, index: branch.length - 1 }
        : ORIGINAL_STAIR_RUN,
      run: tip,
      point: tip.b,
    });
    for (const [index, { run, landing }] of branch.entries()) {
      if (landing)
        handles.push({
          ref: { end, join: index },
          run,
          point: landing.walk.at(-1)!,
          // Apply the drag displacement to the exit, which defines the dimensions.
          dragFrom: run.a,
        });
      if (index < branch.length - 1) {
        const flight = { end, index };
        handles.push({
          ref: { resize: flight },
          flight,
          run,
          point: end === stair.upTo ? run.b : run.a,
        });
      }
    }
  }
  if (isIntermediateRun(stair, ORIGINAL_STAIR_RUN))
    handles.push({
      ref: { resize: ORIGINAL_STAIR_RUN },
      flight: ORIGINAL_STAIR_RUN,
      run: stair,
      point: stair[stair.upTo],
    });
  return handles;
}

function editLanding(
  stair: Staircase,
  ref: Required<StairRunRef>,
  update: (landing: StairLanding) => StairLanding,
): StairResult {
  const extension = stair[stairExtensionKey(ref.end)]?.[ref.index];
  if (!extension?.landing) return { error: "Choose an existing landing." };
  const current = extension.landing;
  const proposed = update(current);
  const depth = Math.max(stair.width, proposed.depth);
  const landing =
    proposed.turn === 90
      ? { ...proposed, depth }
      : { ...proposed, depth, offset: Math.max(stair.width, proposed.offset) };
  if (
    landing.side === current.side &&
    landing.depth === current.depth &&
    landing.turn === current.turn &&
    (landing.turn === 90 ||
      (current.turn === 180 && landing.offset === current.offset))
  )
    return { stair };
  return checked(replaceExtension(stair, ref, { ...extension, landing }));
}

function editHandle(
  stair: Staircase,
  ref: StairHandleRef,
  target: Point,
): StairResult {
  if ("resize" in ref) {
    const run = stairUphillRun(stair, ref.resize);
    if (!run) return { error: "Choose an existing flight." };
    const requested = stairDistance(run.a, target, stairAxes(run).along);
    return editRun(stair, ref.resize, Math.max(MIN_STAIR_DIMENSION, requested));
  }
  const { end, join } = ref;
  const branch = stairBranch(stair, end);
  if (join !== undefined) {
    const incoming = branch[join].incoming;
    const { along, across } = stairAxes(incoming);
    const lateral = stairDistance(incoming.b, target, across);
    const side = lateral < 0 ? -1 : 1;
    return editLanding(stair, { end, index: join }, (landing) =>
      landing.turn === 90
        ? {
            ...landing,
            side,
            depth: stairDistance(incoming.b, target, along) + stair.width / 2,
          }
        : { ...landing, side, offset: Math.abs(lateral) },
    );
  }
  if (branch.length) {
    const run = branch.at(-1)!.run;
    return editRun(
      stair,
      { end, index: branch.length - 1 },
      stairDistance(run.a, target, stairAxes(run).along),
    );
  }
  const run = stairTerminal(stair, end);
  const targetRun = { a: run.a, b: target };
  const depth = stairTreadDepth(stair);
  const { along, run: requested } = stairAxes(targetRun);
  // Rotating the seed run also rotates its attached route around the fixed join.
  return fitTerminalRun(requested, depth, (treadCount) => {
    const adjusted = offsetStairPoint(run.a, along, treadCount * depth);
    return sameStairPoint(stair[end], adjusted) &&
      treadCount === stair.treadCount
      ? stair
      : { ...stair, [end]: adjusted, treadCount };
  });
}

export function stairRunAt(stair: Staircase, { end, index }: StairRunRef) {
  return index === undefined ? stair : stairBranch(stair, end)[index]?.run;
}

function stairUphillRun(stair: Staircase, ref: StairRunRef) {
  const run = stairRunAt(stair, ref);
  if (!run) return;
  const outwardEnd = ref.index === undefined ? "b" : ref.end;
  return outwardEnd === stair.upTo ? run : { ...run, a: run.b, b: run.a };
}

function isIntermediateRun(stair: Staircase, { end, index }: StairRunRef) {
  return index === undefined
    ? !!stair.before?.length && !!stair.after?.length
    : index < (stair[stairExtensionKey(end)]?.length ?? 0) - 1;
}

function editRun(
  stair: Staircase,
  { end, index }: StairRunRef,
  requested: number,
): StairResult {
  if (!Number.isFinite(requested) || requested < MIN_STAIR_DIMENSION)
    return { error: "A flight needs room for at least one tread." };
  const depth = stairTreadDepth(stair);
  const count = fitStairTreads(requested, depth);
  if (!count) return { error: "A flight needs room for at least one tread." };
  if (index !== undefined) {
    const branch = stair[stairExtensionKey(end)];
    const extension = branch?.[index];
    if (!extension) return { error: "Choose an existing flight." };
    if (extension.treadCount === count) return { stair };
    const build = (treadCount: number) =>
      treadCount === extension.treadCount
        ? stair
        : replaceExtension(stair, { end, index }, { ...extension, treadCount });
    if (!isIntermediateRun(stair, { end, index }))
      return fitTerminalRun(requested, depth, build);
    if (end === stair.upTo)
      return fitIntermediateRun(stair, requested, depth, build);

    // The branch is stored outward from the original run. Compensate for
    // the outward change to keep its downhill portion in place.
    const { along } = stairAxes(stairBranch(stair, end)[index].run);
    return fitIntermediateRun(stair, requested, depth, (treadCount) => {
      const resized = build(treadCount);
      if (resized === stair) return stair;
      const shift = (extension.treadCount - treadCount) * depth;
      return {
        ...resized,
        a: offsetStairPoint(stair.a, along, shift),
        b: offsetStairPoint(stair.b, along, shift),
      };
    });
  }
  if (count === stair.treadCount) return { stair };
  const intermediate = isIntermediateRun(stair, ORIGINAL_STAIR_RUN);
  const moving = intermediate ? stair.upTo : stair.after?.length ? "a" : "b";
  const fixed = stair[oppositeStairEnd(moving)];
  const { along } = stairAxes({ a: fixed, b: stair[moving] });
  const build = (treadCount: number) =>
    treadCount === stair.treadCount
      ? stair
      : {
          ...stair,
          [moving]: offsetStairPoint(fixed, along, treadCount * depth),
          treadCount,
        };
  return intermediate
    ? fitIntermediateRun(stair, requested, depth, build)
    : fitTerminalRun(requested, depth, build);
}

function greatestCommonDivisor(a: number, b: number) {
  while (b !== 0) [a, b] = [b, a % b];
  return a;
}

export function stairTreadCountRange(stair: Staircase, count: number) {
  const counts = [
    stair.treadCount,
    ...(stair.before ?? []).map(({ treadCount }) => treadCount),
    ...(stair.after ?? []).map(({ treadCount }) => treadCount),
  ];
  // Scale the smallest whole counts together. Their ratios are fixed by the
  // drawn run lengths, so doing so changes depth without moving any endpoint.
  const divisor = counts.reduce(greatestCommonDivisor);
  const maxMultiplier = Math.floor(
    MAX_STAIR_TREADS / (Math.max(...counts) / divisor),
  );
  return { divisor, step: count / divisor, maxMultiplier };
}

function editStairTreads(
  stair: Staircase,
  { ref, value }: Extract<StairEdit, { kind: "count" }>,
): StairResult {
  const { end, index } = ref;
  const count =
    index === undefined
      ? stair.treadCount
      : stair[stairExtensionKey(end)]?.[index]?.treadCount;
  if (count === undefined) return { error: "Choose an existing flight." };

  const { divisor, step, maxMultiplier } = stairTreadCountRange(stair, count);
  const multiplier = value === null ? 0 : value / step;
  if (
    !Number.isInteger(multiplier) ||
    multiplier < 1 ||
    multiplier > maxMultiplier
  )
    return {
      error:
        step === 1
          ? `Enter a whole tread count from 1 to ${maxMultiplier}.`
          : `Count must be a multiple of ${step}, up to ${step * maxMultiplier}.`,
    };

  if (multiplier === divisor) return { stair };
  const retread = (extension: StairExtension) => ({
    ...extension,
    treadCount: (extension.treadCount / divisor) * multiplier,
  });
  return checked({
    ...stair,
    treadCount: (stair.treadCount / divisor) * multiplier,
    ...(stair.before ? { before: stair.before.map(retread) } : {}),
    ...(stair.after ? { after: stair.after.map(retread) } : {}),
  });
}

export function previewStairEdit(
  stair: Staircase,
  edit: StairEdit,
): StairResult {
  switch (edit.kind) {
    case "reverse":
      return { stair: { ...stair, upTo: oppositeStairEnd(stair.upTo) } };
    case "handle":
      return editHandle(stair, edit.ref, edit.target);
    case "run":
      return editRun(stair, edit.ref, edit.value);
    case "count":
      return editStairTreads(stair, edit);
    case "width": {
      if (stair.width === edit.value) return { stair };
      const resize = (branch?: StairExtension[]) =>
        branch?.map((extension) => {
          const { landing } = extension;
          if (!landing) return extension;
          const depth = Math.max(edit.value, landing.depth);
          return {
            ...extension,
            landing:
              landing.turn === 90
                ? { ...landing, depth }
                : {
                    ...landing,
                    depth,
                    offset: Math.max(edit.value, landing.offset),
                  },
          };
        });
      return checked({
        ...stair,
        width: edit.value,
        ...(stair.before ? { before: resize(stair.before) } : {}),
        ...(stair.after ? { after: resize(stair.after) } : {}),
      });
    }
    case "landing":
      return editLanding(stair, edit.ref, (landing) =>
        edit.dimension === "offset" && landing.turn === 180
          ? { ...landing, offset: edit.value }
          : { ...landing, depth: edit.value },
      );
  }
}

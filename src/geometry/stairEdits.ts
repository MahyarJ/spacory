import type {
  Plan,
  Point,
  Staircase,
  StairExtension,
  StairLanding,
} from "@app/schema";
import {
  DEFAULT_STAIR,
  getStairRun,
  isValidStair,
  isValidTreadCount,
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
const FIXED_RUN =
  "Both ends of this run are connected and its length is fixed.";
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

export type StairEdit =
  | { kind: "width"; value: number }
  | { kind: "count" | "depth"; ref: StairRunRef; value: number }
  | { kind: "run"; ref: StairRunRef; value: number }
  | {
      kind: "landing";
      ref: Required<StairRunRef>;
      dimension: "depth" | "offset";
      value: number;
    }
  | { kind: "handle"; ref: StairHandleRef; target: Point }
  | { kind: "reverse" };

export type StairHandleRef = { end: StairEnd; join?: number };

function checked(stair: Staircase): StairResult {
  return isValidStair(stair) ? { stair } : { error: INVALID_LAYOUT };
}

export function sameStairPoint(a: Point, b: Point) {
  return getStairRun({ a, b }) <= TOLERANCE;
}

export function fitStairTreads(run: number, depth: number) {
  if (!Number.isFinite(run) || run < MIN_STAIR_DIMENSION - TOLERANCE) return 0;
  const ideal = run / depth;
  const lower = Math.floor(ideal);
  const nearest = ideal - lower <= 0.5 + TOLERANCE ? lower : lower + 1;
  const minimum = Math.max(
    1,
    Math.ceil((MIN_STAIR_DIMENSION - TOLERANCE) / depth),
  );
  return Math.min(MAX_STAIR_TREADS, Math.max(minimum, nearest));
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

  let low = Math.max(1, Math.ceil((MIN_STAIR_DIMENSION - TOLERANCE) / depth));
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
    return checked({
      ...DEFAULT_STAIR,
      id: "draft",
      a: draw.point,
      b: target,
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
    const landingDepth = dimensions?.depth ?? Math.max(width, naturalDepth);
    requested = separation - width / 2;
    if (
      landingDepth < width - TOLERANCE ||
      requested < Math.max(depth, MIN_STAIR_DIMENSION) - TOLERANCE
    )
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
    const offset = dimensions?.offset ?? width;
    const landingDepth = dimensions?.depth ?? width;
    requested = -longitudinal;
    if (
      offset < width - TOLERANCE ||
      landingDepth < width - TOLERANCE ||
      requested < Math.max(depth, MIN_STAIR_DIMENSION) - TOLERANCE
    )
      return {
        error:
          "A return needs room for two full flight widths and a whole outgoing tread.",
      };
    landing = { turn: 180, side, depth: landingDepth, offset };
  }
  if (requested < Math.max(depth, MIN_STAIR_DIMENSION) - TOLERANCE)
    return {
      error: "Draw ahead at least one tread or draw to the side to turn.",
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
  return (["a", "b"] as const).flatMap((end) => [
    {
      ref: { end } as StairHandleRef,
      run: stairTerminal(stair, end),
      point: stairTerminal(stair, end).b,
    },
    ...stairBranch(stair, end).flatMap(({ run, landing }, join) =>
      landing ? [{ ref: { end, join }, run, point: run.a }] : [],
    ),
  ]);
}

function editLanding(
  stair: Staircase,
  ref: Required<StairRunRef>,
  update: (landing: StairLanding) => StairLanding,
): StairResult {
  const extension = stair[stairExtensionKey(ref.end)]?.[ref.index];
  if (!extension?.landing) return { error: "Choose an existing landing." };
  const landing = update(extension.landing);
  if (
    landing.depth < stair.width - TOLERANCE ||
    (landing.turn === 180 && landing.offset < stair.width - TOLERANCE)
  )
    return { error: "The landing must span the full width of both flights." };
  return checked(replaceExtension(stair, ref, { ...extension, landing }));
}

function editHandle(
  stair: Staircase,
  { end, join }: StairHandleRef,
  target: Point,
): StairResult {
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
  if (stair.before?.length || stair.after?.length) {
    const run = stairTerminal(stair, end);
    const count = fitStairTreads(
      getStairRun({ a: run.a, b: target }),
      stairTreadDepth(stair),
    );
    if (!count) return { error: "A flight needs room for at least one tread." };
    const adjusted = offsetStairPoint(
      run.a,
      stairAxes({ a: run.a, b: target }).along,
      count * stairTreadDepth(stair),
    );
    // Rotating the seed run also rotates its attached route around the fixed join.
    return checked({ ...stair, [end]: adjusted, treadCount: count });
  }
  return sameStairPoint(stair[end], target)
    ? { stair }
    : checked({ ...stair, [end]: target });
}

export function stairRunAt(stair: Staircase, { end, index }: StairRunRef) {
  return index === undefined ? stair : stairBranch(stair, end)[index]?.run;
}

export function canResizeStairRun(
  stair: Staircase,
  { end, index }: StairRunRef,
) {
  if (index === undefined) return !stair.before?.length || !stair.after?.length;
  return index === (stair[stairExtensionKey(end)]?.length ?? 0) - 1;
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
    if (!canResizeStairRun(stair, { end, index }))
      return Math.abs(requested - extension.treadCount * depth) <= TOLERANCE
        ? { stair }
        : { error: FIXED_RUN };
    if (extension.treadCount === count) return { stair };
    return fitTerminalRun(requested, depth, (treadCount) =>
      treadCount === extension.treadCount
        ? stair
        : replaceExtension(stair, { end, index }, { ...extension, treadCount }),
    );
  }
  const hasBefore = !!stair.before?.length;
  const hasAfter = !!stair.after?.length;
  if (Math.abs(requested - getStairRun(stair)) <= TOLERANCE) return { stair };
  if (!canResizeStairRun(stair, { end })) return { error: FIXED_RUN };
  if ((hasBefore || hasAfter) && count === stair.treadCount) return { stair };
  const free = hasAfter ? "a" : "b";
  const run = stairTerminal(stair, free);
  const length = hasBefore || hasAfter ? count * depth : requested;
  return checked({
    ...stair,
    [free]: offsetStairPoint(run.a, stairAxes(run).along, length),
    treadCount: hasBefore || hasAfter ? count : stair.treadCount,
  });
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
  { kind, ref, value }: Extract<StairEdit, { kind: "count" | "depth" }>,
): StairResult {
  const { end, index } = ref;
  const count =
    index === undefined
      ? stair.treadCount
      : stair[stairExtensionKey(end)]?.[index]?.treadCount;
  if (count === undefined) return { error: "Choose an existing flight." };
  if (kind === "count" && !isValidTreadCount(value))
    return { error: "Enter a whole tread count." };
  if (kind === "depth" && (!Number.isFinite(value) || value <= 0))
    return { error: "Enter a positive tread depth." };

  const { divisor, step, maxMultiplier } = stairTreadCountRange(stair, count);
  const deepest = stairTreadDepth(stair) * divisor;
  let multiplier: number;

  if (kind === "count") {
    multiplier = value / step;
    if (!Number.isInteger(multiplier) || multiplier > maxMultiplier)
      return {
        error: `Use a multiple of ${step} up to ${step * maxMultiplier} for this flight to keep all run lengths and a shared tread depth.`,
      };
  } else {
    const ideal = Math.max(1, Math.min(maxMultiplier, deepest / value));
    const lower = Math.floor(ideal);
    const upper = Math.ceil(ideal);
    multiplier =
      Math.abs(deepest / lower - value) <= Math.abs(deepest / upper - value)
        ? lower
        : upper;
  }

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
    case "depth":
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

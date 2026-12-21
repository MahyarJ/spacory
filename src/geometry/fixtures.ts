import {
  type CabinetRun,
  type Fixture,
  type FixtureType,
  type FreeFixture,
  type Item,
  isWallFixture,
  type Plan,
  type Point,
  type Wall,
  type WallAttachment,
  type WallFixture,
  type WallMountedObject,
} from "@app/schema";
import type { Bounds } from "./bounds";
import { getCabinetGeometry } from "./cabinets";
import { reconcileItemsToWalls } from "./itemGeometry";
import { pointInPolygon } from "./polygon";
import {
  getPointOnWall,
  getWallAngle,
  getWallDirection,
  getWallLength,
} from "./wall";

export const FIXTURE_STROKE_WIDTH = 1.5;
export const SINK_WIDTH = 60;
export const SINK_DEPTH = 60;
export const MIN_FIXTURE_TARGET_PX = 32;

export const FIXTURES = {
  sink: { label: "Sink", width: SINK_WIDTH, depth: SINK_DEPTH },
  toilet: { label: "Toilet", width: 40, depth: 70 },
  shower: { label: "Shower", width: 90, depth: 90 },
  hob: { label: "Cooktop", width: 60, depth: 52 },
  electrical: { label: "Electrical unit", width: 60, depth: 60 },
} satisfies Record<
  FixtureType,
  { label: string; width: number; depth: number }
>;

// Ignore floating-point noise at edges that are meant to touch.
const CONTACT_EPSILON = 1e-7;

export type FixtureMount = Pick<WallFixture, "wallAttach" | "side">;
type WallFootprint = Omit<WallFixture, "id">;
type FreeFootprint = Omit<FreeFixture, "id">;
export type FixtureFootprint = WallFootprint | FreeFootprint;
export type FixtureConflict = "cabinet" | "door" | "wall" | "width";
export type FixtureMoveConflict = FixtureConflict | "alignment";

export function fixtureWidth(fixture: FixtureFootprint): number {
  return "wallAttach" in fixture ? fixture.wallAttach.length : fixture.width;
}

export function fixedToiletSize<T extends FixtureFootprint>(fixture: T): T {
  if (fixture.type !== "toilet") return fixture;
  const { width, depth } = FIXTURES.toilet;
  if (fixtureWidth(fixture) === width && fixture.depth === depth)
    return fixture;
  if ("wallAttach" in fixture) {
    const { offset, length } = fixture.wallAttach;
    return {
      ...fixture,
      depth,
      wallAttach: {
        ...fixture.wallAttach,
        offset: Math.max(0, offset + (length - width) / 2),
        length: width,
      },
    };
  }
  return { ...fixture, width, depth };
}

export function fixtureHost(
  fixture: FixtureFootprint,
  wallsById: ReadonlyMap<string, Wall>,
) {
  return "wallAttach" in fixture
    ? wallsById.get(fixture.wallAttach.wallId)
    : undefined;
}

/** Retain the drawing order when wall edits update or remove attachments. */
export function replaceMountedFixtures(
  fixtures: Fixture[],
  mounts: WallFixture[],
) {
  const byId = new Map(mounts.map((fixture) => [fixture.id, fixture]));
  return fixtures.flatMap((fixture) => {
    const updated = "wallAttach" in fixture ? byId.get(fixture.id) : fixture;
    return updated ? [updated] : [];
  });
}

export function reconcileFixtureMounts(walls: Wall[], fixtures: Fixture[]) {
  return replaceMountedFixtures(
    fixtures,
    reconcileItemsToWalls(walls, fixtures.filter(isWallFixture)),
  );
}

export function fixtureConflictMessage(conflict: FixtureConflict): string {
  switch (conflict) {
    case "cabinet":
      return "Move the cooktop within a cabinet run that fits it.";
    case "door":
      return "Choose a span or dimensions clear of the door swing.";
    case "wall":
      return "Choose a side, span or depth that avoids other walls.";
    case "width":
      return "Choose an existing host wall and a span that fits on it.";
  }
}

export function fitFixtureSpan(
  wall: Wall,
  width: number,
  centerOffset: number,
) {
  const wallLength = getWallLength(wall);
  const length = Math.min(width, wallLength);
  return {
    wallId: wall.id,
    offset: Math.max(
      0,
      Math.min(centerOffset - length / 2, wallLength - length),
    ),
    length,
  };
}

function sideOfWall(point: Point, wall: Wall): number {
  const { x, y } = getWallDirection(wall);
  return (point.y - wall.a.y) * x - (point.x - wall.a.x) * y;
}

/** Target the entire footprint, expanding its hit area in a zoomed-out view. */
export function pickFixtureMount(
  point: Point,
  walls: Wall[],
  width: number,
  depth: number,
  minTargetSize = 0,
): FixtureMount | null {
  let best: FixtureMount | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const wall of walls) {
    if (getWallLength(wall) < width) continue;
    const { x, y } = getWallDirection(wall);
    const offset = (point.x - wall.a.x) * x + (point.y - wall.a.y) * y;
    const signed = sideOfWall(point, wall);
    const faceDistance = Math.abs(signed) - wall.thickness / 2;
    if (faceDistance > Math.max(depth, minTargetSize) + CONTACT_EPSILON)
      continue;
    const wallAttach = fitFixtureSpan(wall, width, offset);
    const outsideSpan = Math.max(
      0,
      wallAttach.offset - offset,
      offset - wallAttach.offset - width,
    );
    if (
      outsideSpan >
      Math.max(0, (minTargetSize - width) / 2) + CONTACT_EPSILON
    )
      continue;
    const distance = Math.hypot(outsideSpan, Math.abs(faceDistance));
    if (distance >= bestDistance) continue;
    bestDistance = distance;
    best = { wallAttach, side: signed < 0 ? -1 : 1 };
  }
  return best;
}

export function pickFixturePlacement(
  point: Point,
  type: FixtureType,
  plan: Pick<Plan, "walls" | "cabinets">,
  minTargetSize: number,
): FixtureFootprint | null {
  const { width, depth } = FIXTURES[type];
  return (
    pickFixtureSnap(point, type, plan, minTargetSize, { width, depth }) ??
    (type === "electrical"
      ? {
          type,
          width,
          depth,
          back: { x: point.x, y: point.y - depth / 2 },
          angle: 0,
        }
      : null)
  );
}

/** Align a fixture at a specified midpoint along the run's back edge. */
export function fixtureInCabinet(
  run: CabinetRun,
  offset: number,
  type: FixtureType,
  { width, depth }: { width: number; depth: number },
): FreeFootprint | null {
  const length = getWallLength(run);
  if (
    offset - width / 2 < -CONTACT_EPSILON ||
    offset + width / 2 > length + CONTACT_EPSILON ||
    depth > run.depth
  )
    return null;
  const along = getWallDirection(run);
  const outward = { x: -along.y * run.side, y: along.x * run.side };
  const inset = (run.depth - depth) / 2;
  return {
    type,
    width,
    depth,
    angle: Math.atan2(-outward.x, outward.y) || 0,
    back: {
      x: run.a.x + along.x * offset + outward.x * inset,
      y: run.a.y + along.y * offset + outward.y * inset,
    },
  };
}

function pickFixtureSnap(
  point: Point,
  type: FixtureType,
  plan: Pick<Plan, "walls" | "cabinets">,
  minTargetSize: number,
  { width, depth }: { width: number; depth: number },
): FixtureFootprint | null {
  if (type === "sink" || type === "hob" || type === "electrical") {
    const runs = plan.cabinets ?? [];
    for (let i = runs.length - 1; i >= 0; i--) {
      const run = runs[i];
      const length = getWallLength(run);
      if (length + CONTACT_EPSILON < width || run.depth < depth) continue;
      const {
        corners: [a, , , frontA],
      } = getCabinetGeometry(run);
      const along = getWallDirection(run);
      const outward = {
        x: (frontA.x - a.x) / run.depth,
        y: (frontA.y - a.y) / run.depth,
      };
      const dx = point.x - a.x;
      const dy = point.y - a.y;
      const offset = dx * along.x + dy * along.y;
      const across = dx * outward.x + dy * outward.y;
      if (
        offset < -CONTACT_EPSILON ||
        offset > length + CONTACT_EPSILON ||
        across < -CONTACT_EPSILON ||
        across > run.depth + CONTACT_EPSILON
      )
        continue;
      const center = Math.max(width / 2, Math.min(offset, length - width / 2));
      return fixtureInCabinet(run, center, type, { width, depth });
    }
  }
  if (type === "hob") return null;
  const mount = pickFixtureMount(
    point,
    plan.walls,
    width,
    depth,
    minTargetSize,
  );
  return mount ? { type, depth, ...mount } : null;
}

export function dragSnappingFixture(
  fixture: Fixture,
  wall: Wall | undefined,
  travel: Point,
  plan: Pick<Plan, "walls" | "cabinets">,
  minTargetSize: number,
): Fixture | null {
  const { id, type, depth } = fixture;
  if (type !== "electrical" && type !== "hob") return null;
  const frame = getFixtureGeometry(fixture, wall);
  if (!frame) return null;
  const width = fixtureWidth(fixture);
  const center = { x: frame.center.x + travel.x, y: frame.center.y + travel.y };
  const snap = pickFixtureSnap(center, type, plan, minTargetSize, {
    width,
    depth,
  });
  if (snap) return { id, ...snap };
  if (type === "hob") return null;
  return translateFreeFixture(
    {
      id,
      type,
      width,
      depth,
      back: frame.back,
      angle: frame.angle,
    },
    travel,
  );
}

/** Check a translated footprint against cabinet geometry without changing its pose. */
export function fixtureFitsCabinet(
  fixture: FixtureFootprint,
  cabinets: CabinetRun[] = [],
): boolean {
  if ("wallAttach" in fixture) return false;
  const frame = getFixtureGeometry(fixture);
  const { along } = frame;
  const corners = fixtureCorners(frame, fixture.width, fixture.depth);
  return cabinets.some((run) => {
    const axis = getWallDirection(run);
    if (Math.abs(along.x * axis.y - along.y * axis.x) > CONTACT_EPSILON)
      return false;
    const footprint = getCabinetGeometry(run).corners;
    return corners.every((point) => pointInPolygon(point, footprint, true));
  });
}

export function fixtureFootprintsOverlap(
  candidate: FreeFootprint,
  other: FixtureFootprint,
  host?: Wall,
): boolean {
  const frame = getFixtureGeometry(other, host);
  if (!frame) return false;
  const corners = fixtureCorners(frame, fixtureWidth(other), other.depth);
  return overlapsFixtureFrame(
    corners,
    getFixtureGeometry(candidate),
    candidate.width,
    candidate.depth,
  );
}

/** Use the space at either end or face when the usual copy gap is too large. */
export function cooktopCopiesAtCabinetEdges(
  fixture: FreeFixture,
  cabinets: CabinetRun[] = [],
): FreeFixture[] {
  const frame = getFixtureGeometry(fixture);
  const { along, outward } = frame;
  const { width, depth } = fixture;
  return cabinets
    .filter((run) => fixtureFitsCabinet(fixture, [run]))
    .flatMap((run) => {
      const corners = polygonInFixtureFrame(
        getCabinetGeometry(run).corners,
        frame,
      );
      const xs = corners.map(({ x }) => x);
      const ys = corners.map(({ y }) => y);
      return [
        { x: Math.max(...xs) - width / 2, y: 0 },
        { x: Math.min(...xs) + width / 2, y: 0 },
        { x: 0, y: Math.max(...ys) - depth },
        { x: 0, y: Math.min(...ys) },
      ]
        .filter(
          ({ x, y }) =>
            Math.abs(x) >= width - CONTACT_EPSILON ||
            Math.abs(y) >= depth - CONTACT_EPSILON,
        )
        .map(({ x, y }) =>
          translateFreeFixture(fixture, {
            x: x * along.x + y * outward.x,
            y: x * along.y + y * outward.y,
          }),
        );
    });
}

/** Resolve the nearby wall face a drag is targeting. */
export function dragFixtureMount(
  point: Point,
  grab: Point,
  fixture: WallFixture,
  walls: Wall[],
  minTargetSize = 0,
): FixtureMount | null {
  const { wallId, offset, length } = fixture.wallAttach;
  const target = pickFixtureMount(
    point,
    walls,
    length,
    fixture.depth,
    minTargetSize,
  );
  if (!target || target.wallAttach.wallId !== wallId) return target;
  const wall = walls.find((candidate) => candidate.id === wallId);
  if (!wall) return null;

  const { x, y } = getWallDirection(wall);
  const travel = (point.x - grab.x) * x + (point.y - grab.y) * y;
  const side =
    Math.abs(sideOfWall(point, wall)) >= wall.thickness / 2
      ? target.side
      : fixture.side;
  return {
    wallAttach: fitFixtureSpan(wall, length, offset + length / 2 + travel),
    side,
  };
}

export function fixtureMountEquals(a: FixtureMount, b: FixtureMount): boolean {
  return (
    a.side === b.side &&
    a.wallAttach.wallId === b.wallAttach.wallId &&
    a.wallAttach.offset === b.wallAttach.offset &&
    a.wallAttach.length === b.wallAttach.length
  );
}

function dragOffset(offset: number, length: number, wall: Wall): number {
  const last = getWallLength(wall) - length;
  if (Math.abs(offset) <= CONTACT_EPSILON) return 0;
  if (last >= 0 && Math.abs(offset - last) <= CONTACT_EPSILON) return last;
  return offset;
}

export function fixturesHaveDifferentWalls(fixtures: readonly WallFixture[]) {
  const hostId = fixtures[0]?.wallAttach.wallId;
  return fixtures.some(({ wallAttach }) => wallAttach.wallId !== hostId);
}

export function nearestFixtureCenter(
  fixtures: readonly Fixture[],
  point: Point,
  wallsById: ReadonlyMap<string, Wall>,
) {
  let nearest: { fixture: Fixture; center: Point } | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const fixture of fixtures) {
    const geometry = getFixtureGeometry(
      fixture,
      fixtureHost(fixture, wallsById),
    );
    if (!geometry) continue;
    const { center } = geometry;
    const distance = Math.hypot(center.x - point.x, center.y - point.y);
    if (distance >= bestDistance) continue;
    nearest = { fixture, center };
    bestDistance = distance;
  }
  return nearest;
}

/** Find a single translation along the group's current wall faces. */
export function slideFixtureGroup<T extends WallMountedObject>(
  fixtures: T[],
  travel: Point,
  wallsById: ReadonlyMap<string, Wall>,
  { clampToWallSpans = false }: { clampToWallSpans?: boolean } = {},
): { moved: T[]; delta: Point; conflict?: FixtureMoveConflict } {
  const direction = fixtures.map((fixture) => {
    const wall = wallsById.get(fixture.wallAttach.wallId);
    return wall && getWallDirection(wall);
  });
  const along = direction[0];
  if (
    !along ||
    direction.some(
      (axis) =>
        !axis ||
        Math.abs(axis.x * along.y - axis.y * along.x) > CONTACT_EPSILON,
    )
  ) {
    return { moved: fixtures, delta: { x: 0, y: 0 }, conflict: "alignment" };
  }
  let distance = travel.x * along.x + travel.y * along.y;
  if (clampToWallSpans) {
    let min = Number.NEGATIVE_INFINITY;
    let max = Number.POSITIVE_INFINITY;
    for (let index = 0; index < fixtures.length; index++) {
      const { wallId, offset, length } = fixtures[index].wallAttach;
      const roomBefore = offset;
      const roomAfter = getWallLength(wallsById.get(wallId)!) - offset - length;
      const axis = direction[index]!;
      const reversed = axis.x * along.x + axis.y * along.y < 0;
      // Intersect the travel allowed by each host, preserving group spacing.
      min = Math.max(min, -(reversed ? roomAfter : roomBefore));
      max = Math.min(max, reversed ? roomBefore : roomAfter);
    }
    distance = min <= max ? Math.max(min, Math.min(distance, max)) : 0;
  }
  const delta = { x: distance * along.x, y: distance * along.y };
  const moved = fixtures.map((fixture) => {
    const { wallId, offset, length } = fixture.wallAttach;
    const wall = wallsById.get(wallId)!;
    const axis = getWallDirection(wall);
    return {
      ...fixture,
      wallAttach: {
        ...fixture.wallAttach,
        offset: dragOffset(
          offset + delta.x * axis.x + delta.y * axis.y,
          length,
          wall,
        ),
      },
    };
  });
  return { moved, delta };
}

export function translateFreeFixture<T extends FreeFootprint>(
  fixture: T,
  delta: Point,
): T {
  return {
    ...fixture,
    back: { x: fixture.back.x + delta.x, y: fixture.back.y + delta.y },
  };
}

/** Translate a selection together, projecting onto any mounted fixtures' hosts. */
export function translateFixtureGroup(
  fixtures: Fixture[],
  travel: Point,
  wallsById: ReadonlyMap<string, Wall>,
  clampToWallSpans: boolean,
) {
  const mounted = fixtures.filter(isWallFixture);
  const slide = mounted.length
    ? slideFixtureGroup(mounted, travel, wallsById, { clampToWallSpans })
    : null;
  if (slide?.conflict) return slide;
  const delta = slide?.delta ?? travel;
  const movedById = new Map(
    slide?.moved.map((fixture) => [fixture.id, fixture]),
  );
  const moved = fixtures.map((fixture) =>
    "wallAttach" in fixture
      ? movedById.get(fixture.id)!
      : translateFreeFixture(fixture, delta),
  );
  return { moved, delta, conflict: undefined };
}

/** Move fixtures that share one wall, including reattaching them to another wall. */
export function moveFixtureGroup(
  fixtures: WallFixture[],
  grabbed: WallFixture,
  mount: FixtureMount,
  wallsById: ReadonlyMap<string, Wall>,
): { moved: Fixture[]; movePoint: (point: Point) => Point } | null {
  const source = wallsById.get(grabbed.wallAttach.wallId);
  const target = wallsById.get(mount.wallAttach.wallId);
  if (!source || !target) return null;
  const mounted = { ...grabbed, ...mount };

  const centerOffset = ({ offset, length }: WallAttachment) =>
    offset + length / 2;
  const before = getFixtureGeometry(grabbed, source);
  const after = getFixtureGeometry(mounted, target);
  const direction =
    before.along.x * after.along.x + before.along.y * after.along.y < 0
      ? -1
      : 1;
  const moved = fixtures.map((fixture) => {
    if (fixture.id === grabbed.id) return mounted;
    const { wallAttach, side } = fixture;
    const { length } = wallAttach;
    const spacing = centerOffset(wallAttach) - centerOffset(grabbed.wallAttach);
    return {
      ...fixture,
      side: side === grabbed.side ? mount.side : mount.side === 1 ? -1 : 1,
      wallAttach: {
        ...wallAttach,
        wallId: target.id,
        offset: dragOffset(
          centerOffset(mount.wallAttach) + direction * spacing - length / 2,
          length,
          target,
        ),
      },
    };
  });
  // Labels use the same wall-relative axes and back-edge anchor as the sinks.
  const movePoint = (point: Point) => {
    const x = point.x - before.back.x;
    const y = point.y - before.back.y;
    const along = direction * (x * before.along.x + y * before.along.y);
    const outward = x * before.outward.x + y * before.outward.y;
    return {
      x: after.back.x + along * after.along.x + outward * after.outward.x,
      y: after.back.y + along * after.along.y + outward * after.outward.y,
    };
  };
  return { moved, movePoint };
}

function fixtureFrame(
  back: Point,
  along: Point,
  outward: Point,
  angle: number,
  depth: number,
) {
  const center = {
    x: back.x + (outward.x * depth) / 2,
    y: back.y + (outward.y * depth) / 2,
  };
  const transform = `translate(${back.x} ${back.y}) rotate(${(angle * 180) / Math.PI})`;
  return { back, center, outward, along, angle, transform };
}

type FixtureFrame = ReturnType<typeof fixtureFrame>;

export function getFixtureGeometry(
  fixture: WallFootprint,
  wall: Wall,
): FixtureFrame;
export function getFixtureGeometry(fixture: FreeFootprint): FixtureFrame;
export function getFixtureGeometry(
  fixture: FixtureFootprint,
  wall?: Wall,
): FixtureFrame | null;
export function getFixtureGeometry(fixture: FixtureFootprint, wall?: Wall) {
  const { depth } = fixture;
  if ("back" in fixture) {
    const { back, angle } = fixture;
    const along = { x: Math.cos(angle), y: Math.sin(angle) };
    return fixtureFrame(back, along, { x: -along.y, y: along.x }, angle, depth);
  }
  if (!wall) return null;
  const { wallAttach, side } = fixture;
  const along = getWallDirection(wall);
  const outward = { x: -along.y * side, y: along.x * side };
  const onWall = getPointOnWall(
    wall,
    wallAttach.offset + wallAttach.length / 2,
  );
  const back = {
    x: onWall.x + (outward.x * wall.thickness) / 2,
    y: onWall.y + (outward.y * wall.thickness) / 2,
  };
  return fixtureFrame(
    back,
    along,
    outward,
    getWallAngle(wall) + (side === -1 ? Math.PI : 0),
    depth,
  );
}

function spansOverlap(a: WallAttachment, b: WallAttachment): boolean {
  return (
    Math.min(a.offset + a.length, b.offset + b.length) -
      Math.max(a.offset, b.offset) >
    CONTACT_EPSILON
  );
}

export function findFixtureDuplicateSpan(
  fixture: WallFixture,
  wall: Wall,
  fixtures: readonly Fixture[],
  items: Item[],
  paintedWalls: readonly (readonly Point[])[],
  gap: number,
): WallAttachment | null {
  const { offset, length } = fixture.wallAttach;
  const last = getWallLength(wall) - length;
  if (last < 0) return null;

  const onFace = fixtures.filter(
    (other): other is WallFixture =>
      "wallAttach" in other &&
      other.wallAttach.wallId === wall.id &&
      other.side === fixture.side,
  );
  const attachAt = (offset: number) => ({ ...fixture.wallAttach, offset });
  const fits = (offset: number) => {
    const wallAttach = attachAt(offset);
    return (
      !onFace.some((other) => spansOverlap(wallAttach, other.wallAttach)) &&
      !getFixtureConflict({ ...fixture, wallAttach }, wall, items, paintedWalls)
    );
  };

  const shift = length + gap;
  const ahead = last - offset;
  const direction = ahead >= shift || ahead >= offset ? 1 : -1;
  const preferred = [direction, -direction]
    .map((sign) => Math.max(0, Math.min(last, offset + sign * shift)))
    .find(fits);
  if (preferred !== undefined) return attachAt(preferred);

  // A copy can start immediately after an obstacle or end immediately before
  // it. Use those boundaries so narrow gaps are found regardless of grid size.
  const offsets = new Set([0, last]);
  for (const obstacle of [
    ...items.filter((item) => item.type === "door"),
    ...onFace,
  ]) {
    const span = obstacle.wallAttach;
    if (span.wallId !== wall.id) continue;
    offsets.add(span.offset - length);
    offsets.add(span.offset + span.length);
  }
  const frame = getFixtureGeometry(fixture, wall);
  const centerOffset = offset + length / 2;
  for (const polygon of paintedWalls) {
    const local = polygonInFixtureFrame(polygon, frame);
    const inDepth = clipPolygon(
      clipPolygon(local, "y", 0, 1),
      "y",
      fixture.depth,
      -1,
    );
    if (Math.abs(doubledArea(inDepth)) <= CONTACT_EPSILON) continue;
    for (const { x } of inDepth) {
      offsets.add(centerOffset + x - length);
      offsets.add(centerOffset + x);
    }
  }

  const fallback = [...offsets]
    .filter((start) => start >= 0 && start <= last)
    .sort(
      (a, b) =>
        Math.abs(a - offset) - Math.abs(b - offset) || direction * (b - a),
    )
    .find(fits);
  return fallback === undefined ? null : attachAt(fallback);
}

function polygonInFixtureFrame(
  polygon: readonly Point[],
  { back, along, outward }: FixtureFrame,
): Point[] {
  return polygon.map(({ x, y }) => ({
    x: (x - back.x) * along.x + (y - back.y) * along.y,
    y: (x - back.x) * outward.x + (y - back.y) * outward.y,
  }));
}

function fixtureCorners(
  { back, along, outward }: FixtureFrame,
  width: number,
  depth: number,
) {
  const half = width / 2;
  return [
    [-half, 0],
    [half, 0],
    [half, depth],
    [-half, depth],
  ].map(([x, y]) => ({
    x: back.x + x * along.x + y * outward.x,
    y: back.y + x * along.y + y * outward.y,
  }));
}

function overlapsFixtureFrame(
  polygon: readonly Point[],
  frame: FixtureFrame,
  width: number,
  depth: number,
): boolean {
  const local = polygonInFixtureFrame(polygon, frame);
  const left = clipPolygon(local, "x", -width / 2, 1);
  const right = clipPolygon(left, "x", width / 2, -1);
  const rear = clipPolygon(right, "y", 0, 1);
  const overlap = clipPolygon(rear, "y", depth, -1);
  return Math.abs(doubledArea(overlap)) > CONTACT_EPSILON;
}

export function getFixtureConflict(
  fixture: FixtureFootprint,
  wall: Wall | undefined,
  items: Item[],
  paintedWalls: readonly (readonly Point[])[],
): FixtureConflict | null {
  const frame = getFixtureGeometry(fixture, wall);
  if (!frame) return "width";
  const width = fixtureWidth(fixture);
  if (wall && "wallAttach" in fixture) {
    const { wallAttach } = fixture;
    const wallLength = getWallLength(wall);
    if (
      width > wallLength ||
      wallAttach.offset < -CONTACT_EPSILON ||
      wallAttach.offset + width > wallLength + CONTACT_EPSILON
    )
      return "width";

    if (
      items.some(
        (item) =>
          item.type === "door" &&
          item.wallAttach.wallId === wall.id &&
          spansOverlap(wallAttach, item.wallAttach),
      )
    )
      return "door";
  }
  // An edge or point of contact has zero area after clipping.
  return paintedWalls.some((polygon) =>
    overlapsFixtureFrame(polygon, frame, width, fixture.depth),
  )
    ? "wall"
    : null;
}

function clipPolygon(
  polygon: Point[],
  axis: "x" | "y",
  edge: number,
  sign: 1 | -1,
): Point[] {
  const result: Point[] = [];
  for (let index = 0; index < polygon.length; index++) {
    const to = polygon[index];
    const from = polygon[(index + polygon.length - 1) % polygon.length];
    const start = sign * (from[axis] - edge);
    const end = sign * (to[axis] - edge);
    if (start >= 0 !== end >= 0) {
      const t = start / (start - end);
      result.push({
        x: from.x + t * (to.x - from.x),
        y: from.y + t * (to.y - from.y),
      });
    }
    if (end >= 0) result.push(to);
  }
  return result;
}

function doubledArea(polygon: Point[]): number {
  return polygon.reduce((area, point, index) => {
    const next = polygon[(index + 1) % polygon.length];
    return area + point.x * next.y - point.y * next.x;
  }, 0);
}

export function getFixtureBounds(fixture: WallFixture, wall: Wall): Bounds;
export function getFixtureBounds(fixture: FreeFixture): Bounds;
export function getFixtureBounds(fixture: Fixture, wall?: Wall): Bounds | null;
export function getFixtureBounds(fixture: Fixture, wall?: Wall): Bounds | null {
  const frame = getFixtureGeometry(fixture, wall);
  if (!frame) return null;
  const { center, along, outward } = frame;
  const { depth } = fixture;
  const width = fixtureWidth(fixture);
  const halfWidth =
    (width / 2) * Math.abs(along.x) + (depth / 2) * Math.abs(outward.x);
  const halfDepth =
    (width / 2) * Math.abs(along.y) + (depth / 2) * Math.abs(outward.y);
  const pad = FIXTURE_STROKE_WIDTH / 2;
  return {
    minX: center.x - halfWidth - pad,
    minY: center.y - halfDepth - pad,
    maxX: center.x + halfWidth + pad,
    maxY: center.y + halfDepth + pad,
  };
}

export function hitFixture(
  point: Point,
  fixture: Fixture,
  wall: Wall | undefined,
  pad: number,
): boolean {
  const frame = getFixtureGeometry(fixture, wall);
  if (!frame) return false;
  const { back, along, outward } = frame;
  const dx = point.x - back.x;
  const dy = point.y - back.y;
  const depth = dx * outward.x + dy * outward.y;
  // Hit tolerance may extend past the sides or front, but never through the wall.
  return (
    Math.abs(dx * along.x + dy * along.y) <= fixtureWidth(fixture) / 2 + pad &&
    depth >= ("wallAttach" in fixture ? 0 : -pad) &&
    depth <= fixture.depth + pad
  );
}

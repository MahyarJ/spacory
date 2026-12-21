import { isValidCabinet } from "@geometry/cabinets";
import {
  fixedToiletSize,
  getFixtureGeometry,
  pickFixtureMount,
  reconcileFixtureMounts,
} from "@geometry/fixtures";
import { isValidOutline } from "@geometry/outlines";
import { isValidStair } from "@geometry/stairs";
import { findDuplicatePlanId } from "./planIds";
import { isPlanLabelText } from "./planLabel";
import {
  type CabinetRun,
  createInitialPlan,
  DEFAULT_PLAN_NAME,
  type Fixture,
  type Item,
  isFixtureType,
  isWallFixture,
  MIN_FIXTURE_DIMENSION,
  type Outline,
  type Plan,
  type PlanLabel,
  type Point,
  type RoomName,
  type Staircase,
  type StairExtension,
  type Wall,
  type WallAttachment,
} from "./schema";

/** Current schema version written by exports. */
export const PLAN_VERSION = "1.3.0" as const;

/** Serialize a plan to a pretty-printed JSON string suitable for download. */
export function serializePlan(plan: Plan): string {
  return JSON.stringify(plan, null, 2);
}

export function exportFilenameBase(name: string): string {
  const title = name.trim();
  if (title === DEFAULT_PLAN_NAME) return "floor-plan";
  const cleaned = title.replace(/[^a-z0-9-_ ]/gi, "").replace(/\s+/g, "-");
  return cleaned || "floor-plan";
}

/** Thrown when an imported file is not a valid Spacory plan. */
export class PlanParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanParseError";
  }
}

export function assertUniquePlanIds(
  plan: Parameters<typeof findDuplicatePlanId>[0],
) {
  const duplicate = findDuplicatePlanId(plan);
  if (duplicate) {
    const { id, kind, location, previous } = duplicate;
    throw new PlanParseError(
      `Duplicate ${kind} ID ${JSON.stringify(id)} at ${location}. It is already used by ${previous}.`,
    );
  }
}

// ---- validation helpers -------------------------------------------------

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

function asPoint(v: unknown, where: string): Point {
  if (!isObject(v) || !isFiniteNumber(v.x) || !isFiniteNumber(v.y)) {
    throw new PlanParseError(`${where} must be a point with numeric x and y`);
  }
  return { x: v.x, y: v.y };
}

function asOutline(v: unknown, i: number): Outline {
  const where = `outdoorOutlines[${i}]`;
  if (
    !isObject(v) ||
    typeof v.id !== "string" ||
    !v.id.trim() ||
    typeof v.closed !== "boolean" ||
    !Array.isArray(v.points)
  ) {
    throw new PlanParseError(
      `${where} must have an id, points array, and boolean closed flag`,
    );
  }
  const points = v.points.map((point, index) =>
    asPoint(point, `${where}.points[${index}]`),
  );
  if (!isValidOutline(points, v.closed)) {
    throw new PlanParseError(
      `${where} needs at least two distinct points if open or three if closed, with no zero-length edges`,
    );
  }
  return { id: v.id, points, closed: v.closed };
}

function asRoomName(v: unknown, i: number): RoomName {
  if (!isObject(v))
    throw new PlanParseError(`roomNames[${i}] must be an object`);
  if (typeof v.name !== "string" || !v.name.trim()) {
    throw new PlanParseError(`roomNames[${i}].name must be a non-blank string`);
  }
  return { anchor: asPoint(v.anchor, `roomNames[${i}].anchor`), name: v.name };
}

function asStairExtensions(raw: unknown, where: string): StairExtension[] {
  if (!Array.isArray(raw))
    throw new PlanParseError(`${where} must be an array`);
  return raw.map((entry, index) => {
    const location = `${where}[${index}]`;
    if (!isObject(entry) || !isFiniteNumber(entry.treadCount))
      throw new PlanParseError(`${location} must have a tread count`);
    const { landing, treadCount } = entry;
    if (landing === undefined) return { treadCount };
    if (
      !isObject(landing) ||
      (landing.side !== -1 && landing.side !== 1) ||
      !isFiniteNumber(landing.depth)
    )
      throw new PlanParseError(`${location} has an invalid landing`);
    const { side, turn, depth } = landing;
    if (turn === 90) return { treadCount, landing: { side, turn, depth } };
    if (turn === 180 && isFiniteNumber(landing.offset))
      return {
        treadCount,
        landing: { side, turn, depth, offset: landing.offset },
      };
    throw new PlanParseError(
      `${location} has an invalid turn or return offset`,
    );
  });
}

function asStair(v: unknown, index: number): Staircase {
  const where = `stairs[${index}]`;
  if (
    !isObject(v) ||
    typeof v.id !== "string" ||
    !v.id.trim() ||
    !isFiniteNumber(v.width) ||
    !isFiniteNumber(v.treadCount) ||
    (v.upTo !== "a" && v.upTo !== "b")
  ) {
    throw new PlanParseError(
      `${where} must have an id, width, tread count and upward endpoint`,
    );
  }
  const stair: Staircase = {
    id: v.id,
    a: asPoint(v.a, `${where}.a`),
    b: asPoint(v.b, `${where}.b`),
    width: v.width,
    treadCount: v.treadCount,
    upTo: v.upTo,
    ...(v.before === undefined
      ? {}
      : { before: asStairExtensions(v.before, `${where}.before`) }),
    ...(v.after === undefined
      ? {}
      : { after: asStairExtensions(v.after, `${where}.after`) }),
  };
  if (!isValidStair(stair))
    throw new PlanParseError(`${where} has invalid staircase geometry`);
  return stair;
}

export function coerceStairs(raw: unknown): Staircase[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw))
    throw new PlanParseError('"stairs" must be an array.');
  return raw.map(asStair);
}

export function coerceCabinets(raw: unknown): CabinetRun[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw))
    throw new PlanParseError('"cabinets" must be an array.');
  return raw.map((entry, index): CabinetRun => {
    const where = `cabinets[${index}]`;
    if (
      !isObject(entry) ||
      typeof entry.id !== "string" ||
      !entry.id.trim() ||
      !isFiniteNumber(entry.depth) ||
      (entry.side !== 1 && entry.side !== -1) ||
      typeof entry.upperCabinets !== "boolean"
    )
      throw new PlanParseError(`${where} has invalid cabinet properties`);
    const run: CabinetRun = {
      id: entry.id,
      a: asPoint(entry.a, `${where}.a`),
      b: asPoint(entry.b, `${where}.b`),
      depth: entry.depth,
      side: entry.side,
      upperCabinets: entry.upperCabinets,
    };
    if (!isValidCabinet(run))
      throw new PlanParseError(`${where} has invalid cabinet geometry`);
    return run;
  });
}

function asLabel(v: unknown, i: number): PlanLabel {
  const where = `labels[${i}]`;
  if (!isObject(v)) throw new PlanParseError(`${where} must be an object`);
  if (typeof v.id !== "string" || !v.id) {
    throw new PlanParseError(`${where}.id must be a non-empty string`);
  }
  if (typeof v.text !== "string" || !isPlanLabelText(v.text)) {
    throw new PlanParseError(`${where}.text must be a non-blank single line`);
  }
  return {
    id: v.id,
    position: asPoint(v.position, `${where}.position`),
    text: v.text,
  };
}

function asFixture(v: unknown, i: number, walls: Wall[]): Fixture | null {
  const where = `fixtures[${i}]`;
  if (!isObject(v)) throw new PlanParseError(`${where} must be an object`);
  if (typeof v.id !== "string" || !v.id.trim()) {
    throw new PlanParseError(`${where}.id must be a non-empty string`);
  }
  if (!isFixtureType(v.type)) {
    throw new PlanParseError(`${where}.type is not a supported fixture type`);
  }
  const { id, type, depth, side, enclosure } = v;
  if (!isFiniteNumber(depth) || depth < MIN_FIXTURE_DIMENSION) {
    throw new PlanParseError(
      `${where}.depth must be at least ${MIN_FIXTURE_DIMENSION} cm`,
    );
  }
  if (
    enclosure !== undefined &&
    (type !== "shower" || typeof enclosure !== "boolean")
  ) {
    throw new PlanParseError(`${where}.enclosure must be a boolean on showers`);
  }
  const base = {
    id,
    type,
    depth,
    ...(enclosure === undefined ? {} : { enclosure }),
  };
  if (v.back !== undefined) {
    if (v.wallAttach !== undefined) {
      throw new PlanParseError(
        `${where} has both a wall attachment and an independent position`,
      );
    }
    if (!isFiniteNumber(v.width) || v.width < MIN_FIXTURE_DIMENSION) {
      throw new PlanParseError(
        `${where}.width must be at least ${MIN_FIXTURE_DIMENSION} cm`,
      );
    }
    if (!isFiniteNumber(v.angle)) {
      throw new PlanParseError(`${where}.angle must be a finite number`);
    }
    return fixedToiletSize({
      ...base,
      width: v.width,
      back: asPoint(v.back, `${where}.back`),
      angle: v.angle,
    });
  }
  // An earlier draft stored free-standing sinks. Reuse their position wherever
  // a wall can host the sink, and keep the rest of the plan in either case.
  if (
    v.type === "sink" &&
    v.wallAttach === undefined &&
    isFiniteNumber(v.rotation) &&
    isFiniteNumber(v.width) &&
    v.width >= MIN_FIXTURE_DIMENSION
  ) {
    const position = asPoint(v.position, `${where}.position`);
    const mount = pickFixtureMount(position, walls, v.width, 30 + depth / 2);
    return mount && { ...base, ...mount };
  }
  const wallAttach = asWallAttachment(v.wallAttach, `${where}.wallAttach`);
  if (wallAttach.offset < 0 || wallAttach.length < MIN_FIXTURE_DIMENSION) {
    throw new PlanParseError(
      `${where} must have a non-negative offset and a width of at least ${MIN_FIXTURE_DIMENSION} cm`,
    );
  }
  if (side !== 1 && side !== -1) {
    throw new PlanParseError(`${where}.side must be 1 or -1`);
  }
  return fixedToiletSize({ ...base, wallAttach, side });
}

export function coerceFixtures(
  fixtures: unknown,
  walls: Wall[],
): Fixture[] | undefined {
  if (fixtures === undefined) return;
  if (!Array.isArray(fixtures)) {
    throw new PlanParseError('"fixtures" must be an array.');
  }
  const parsed = fixtures.flatMap((fixture, index) => {
    const entry = asFixture(fixture, index, walls);
    return entry ? [entry] : [];
  });
  return reconcileFixtureMounts(walls, parsed);
}

function asWall(v: unknown, i: number): Wall {
  if (!isObject(v)) throw new PlanParseError(`walls[${i}] must be an object`);
  if (typeof v.id !== "string" || !v.id) {
    throw new PlanParseError(`walls[${i}].id must be a non-empty string`);
  }
  if (!isFiniteNumber(v.thickness) || v.thickness <= 0) {
    throw new PlanParseError(`walls[${i}].thickness must be a positive number`);
  }
  return {
    id: v.id,
    a: asPoint(v.a, `walls[${i}].a`),
    b: asPoint(v.b, `walls[${i}].b`),
    thickness: v.thickness,
  };
}

function asWallAttachment(v: unknown, where: string): WallAttachment {
  if (!isObject(v)) throw new PlanParseError(`${where} must be an object`);
  if (typeof v.wallId !== "string" || !v.wallId) {
    throw new PlanParseError(`${where}.wallId must be a non-empty string`);
  }
  if (!isFiniteNumber(v.offset) || !isFiniteNumber(v.length)) {
    throw new PlanParseError(`${where}.offset and .length must be numbers`);
  }
  return { wallId: v.wallId, offset: v.offset, length: v.length };
}

function asItem(v: unknown, i: number): Item {
  if (!isObject(v)) throw new PlanParseError(`items[${i}] must be an object`);
  if (typeof v.id !== "string" || !v.id) {
    throw new PlanParseError(`items[${i}].id must be a non-empty string`);
  }
  if (!isFiniteNumber(v.thickness) || v.thickness <= 0) {
    throw new PlanParseError(`items[${i}].thickness must be a positive number`);
  }
  const wallAttach = asWallAttachment(v.wallAttach, `items[${i}].wallAttach`);

  if (v.type === "window") {
    return {
      id: v.id,
      type: "window",
      wallAttach,
      thickness: v.thickness,
      props: {},
    };
  }
  if (v.type === "door") {
    const props = isObject(v.props) ? v.props : {};
    const hingeEdge = props.hingeEdge === "end" ? "end" : "start";
    const swingSide = props.swingSide === "inside" ? "inside" : "outside";
    return {
      id: v.id,
      type: "door",
      wallAttach,
      thickness: v.thickness,
      props: { hingeEdge, swingSide },
    };
  }
  throw new PlanParseError(`items[${i}].type must be "door" or "window"`);
}

/**
 * Parse and validate JSON text into a Plan. Throws PlanParseError with a
 * human-readable message if the file is not a valid Spacory plan.
 *
 * Validation is structural rather than version-strict: a different `version`
 * string is accepted (and normalized) as long as the shape is sound, so older
 * exports keep importing. Entity IDs must be unique across the plan. Items
 * referencing a missing wall are dropped.
 */
export function parsePlan(text: string): Plan {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new PlanParseError("File is not valid JSON.");
  }
  const plan = coercePlan(raw);
  if (
    plan.fixtures?.some(
      (fixture) => fixture.type === "hob" && isWallFixture(fixture),
    )
  ) {
    const wallsById = new Map(plan.walls.map((wall) => [wall.id, wall]));
    // Keep an older cooktop's pose and ID, but make it movable onto a cabinet.
    // Autosave restoration keeps the original shape so existing patches apply.
    plan.fixtures = plan.fixtures.map((fixture) => {
      if (fixture.type !== "hob" || !isWallFixture(fixture)) return fixture;
      const { id, type, depth, wallAttach } = fixture;
      const { back, angle } = getFixtureGeometry(
        fixture,
        wallsById.get(wallAttach.wallId)!,
      );
      return { id, type, depth, width: wallAttach.length, back, angle };
    });
  }
  return plan;
}

/** Validate an already-parsed plan for import or autosave restoration. */
export function coercePlan(raw: unknown): Plan {
  if (!isObject(raw)) throw new PlanParseError("Plan must be a JSON object.");
  if (!Array.isArray(raw.walls)) {
    throw new PlanParseError('Plan is missing a "walls" array.');
  }
  if (!Array.isArray(raw.items)) {
    throw new PlanParseError('Plan is missing an "items" array.');
  }
  // Check identities before legacy migration or missing-host cleanup can
  // discard a record with an ambiguous ID.
  assertUniquePlanIds(raw);
  const { roomNames } = raw;
  if (roomNames !== undefined && !Array.isArray(roomNames)) {
    throw new PlanParseError('"roomNames" must be an array.');
  }

  const walls = raw.walls.map(asWall);
  const wallIds = new Set(walls.map(({ id }) => id));
  const items = raw.items.map(asItem);
  const labels = raw.labels;
  if (labels !== undefined && !Array.isArray(labels)) {
    throw new PlanParseError('"labels" must be an array.');
  }
  const planLabels = labels?.map(asLabel);
  const fixtures = coerceFixtures(raw.fixtures, walls);

  const { outdoorOutlines: rawOutlines } = raw;
  if (rawOutlines !== undefined && !Array.isArray(rawOutlines)) {
    throw new PlanParseError('"outdoorOutlines" must be an array.');
  }
  const outlines = rawOutlines?.map(asOutline);
  const stairs = coerceStairs(raw.stairs);
  const cabinets = coerceCabinets(raw.cabinets);

  // Drop items whose wall no longer exists to keep the renderer safe.
  const validItems = items.filter((it) => wallIds.has(it.wallAttach.wallId));

  const defaults = createInitialPlan();
  const meta = isObject(raw.meta) ? raw.meta : {};
  const measurementSystem =
    meta.measurementSystem === "imperial" ? "imperial" : "metric";

  return {
    version: PLAN_VERSION,
    meta: {
      name: typeof meta.name === "string" ? meta.name : defaults.meta.name,
      createdAt:
        typeof meta.createdAt === "string"
          ? meta.createdAt
          : defaults.meta.createdAt,
      updatedAt: new Date().toISOString(),
      measurementSystem,
      gridSize:
        isFiniteNumber(meta.gridSize) && meta.gridSize > 0
          ? meta.gridSize
          : defaults.meta.gridSize,
    },
    walls,
    items: validItems,
    ...(outlines === undefined ? {} : { outdoorOutlines: outlines }),
    ...(stairs === undefined ? {} : { stairs }),
    ...(cabinets === undefined ? {} : { cabinets }),
    // Keep the field absent for older plans so their saved history still applies.
    ...(roomNames === undefined
      ? {}
      : { roomNames: roomNames.map(asRoomName) }),
    ...(planLabels === undefined ? {} : { labels: planLabels }),
    ...(fixtures === undefined ? {} : { fixtures }),
  };
}

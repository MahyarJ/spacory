export type MeasurementSystem = "metric" | "imperial";

export interface Point {
  x: number;
  y: number;
}

export interface Outline {
  id: string;
  points: Point[];
  closed: boolean;
}

export interface CabinetRun {
  id: string;
  /** Endpoints of the back edge, in cm. */
  a: Point;
  b: Point;
  depth: number;
  /** Which side of the directed back edge the footprint occupies. */
  side: 1 | -1;
  upperCabinets: boolean;
}

export interface StairFlight {
  id: string;
  /** Endpoints of the centerline, in cm. */
  a: Point;
  b: Point;
  width: number;
  treadCount: number;
  upTo: "a" | "b";
}

export type StairLanding = { side: 1 | -1; depth: number } & (
  | { turn: 90 }
  | { turn: 180; offset: number }
);

export interface StairExtension {
  treadCount: number;
  landing?: StairLanding;
}

export interface Staircase extends StairFlight {
  /** Extensions run outward from the original a and b endpoints respectively. */
  before?: StairExtension[];
  after?: StairExtension[];
}

export interface RoomName {
  anchor: Point;
  name: string;
}

export interface PlanLabel {
  id: string;
  /** World coordinates at the start of the text baseline. */
  position: Point;
  text: string;
}

export interface Wall {
  id: string;
  a: Point;
  b: Point;
  thickness: number;
}

export interface WallAttachment {
  wallId: string;
  /** absolute distance from wall.a in same units as coordinates (e.g., cm) */
  offset: number;
  /** width of the opening along the wall direction */
  length: number;
}

interface ItemBase {
  id: string;
  wallAttach: WallAttachment;
  /** visual thickness perpendicular to wall for drawing (e.g., 10cm) */
  thickness: number;
}

// ---- Item types ----
export interface DoorProps {
  hingeEdge: "start" | "end";
  swingSide: "inside" | "outside";
}

// biome-ignore lint/suspicious/noEmptyInterface: placeholder kept as a named type for forthcoming window props (mullions, sill depth, etc.).
export interface WindowProps {
  // add later: mullions, sill depth, etc.
}

export interface DoorItem extends ItemBase {
  type: "door";
  props: DoorProps;
}

export interface WindowItem extends ItemBase {
  type: "window";
  props: WindowProps;
}

export type Item = DoorItem | WindowItem;

export const FIXTURE_TYPES = [
  "sink",
  "toilet",
  "shower",
  "hob",
  "electrical",
] as const;
export type FixtureType = (typeof FIXTURE_TYPES)[number];

export function isFixtureType(value: unknown): value is FixtureType {
  return FIXTURE_TYPES.some((type) => type === value);
}

interface FixtureBase {
  id: string;
  type: FixtureType;
  depth: number;
  /** Show the shower enclosure. An omitted setting leaves it open. */
  enclosure?: boolean;
}

export interface WallFixture extends FixtureBase {
  /** Span of the back edge along the host wall. */
  wallAttach: WallAttachment;
  /** Sign of the perpendicular to the wall's a → b direction. */
  side: 1 | -1;
}

export interface FreeFixture extends FixtureBase {
  /** Midpoint of the back edge in world coordinates. */
  back: Point;
  /** Angle in radians, with local positive y pointing from back to front. */
  angle: number;
  width: number;
}

export type Fixture = WallFixture | FreeFixture;
export type WallMountedObject = Item | WallFixture;

export function isWallFixture(fixture: Fixture): fixture is WallFixture {
  return "wallAttach" in fixture;
}

export const MIN_FIXTURE_DIMENSION = 1;

export interface Plan {
  version: "1.3.0";
  meta: {
    name: string;
    createdAt: string;
    updatedAt: string;
    measurementSystem: MeasurementSystem;
    gridSize: number;
  };
  walls: Wall[];
  items: Item[];
  roomNames?: RoomName[];
  labels?: PlanLabel[];
  fixtures?: Fixture[];
  /** Saved plan field used by JSON exports and autosaved undo patches. */
  outdoorOutlines?: Outline[];
  stairs?: Staircase[];
  cabinets?: CabinetRun[];
}

export const DEFAULT_PLAN_NAME = "Untitled";

export const createInitialPlan = (): Plan => ({
  version: "1.3.0",
  meta: {
    name: DEFAULT_PLAN_NAME,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    measurementSystem: "metric",
    gridSize: 20,
  },
  walls: [],
  items: [],
});

export const isDoor = (i: Item): i is DoorItem => i.type === "door";
export const isWindow = (i: Item): i is WindowItem => i.type === "window";

export function assertNever(x: never): never {
  throw new Error(`Unhandled case: ${String(x)}`);
}

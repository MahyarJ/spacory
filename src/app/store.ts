import { getPlanBounds } from "@geometry/bounds";
import {
  type CabinetFootprint,
  isValidCabinet,
  resizeCabinet,
  translateCabinet,
} from "@geometry/cabinets";
import {
  findConnectedEndpoints,
  getConnectionPoints,
  pointsEqual,
  translateEndpoints,
  translateWallEndpoint,
  type WallEndpointRef,
} from "@geometry/connectivity";
import {
  cooktopCopiesAtCabinetEdges,
  type FixtureConflict,
  type FixtureFootprint,
  type FixtureMount,
  type FixtureMoveConflict,
  findFixtureDuplicateSpan,
  fitFixtureSpan,
  fixedToiletSize,
  fixtureConflictMessage,
  fixtureFitsCabinet,
  fixtureFootprintsOverlap,
  fixtureHost,
  fixtureMountEquals,
  fixtureWidth,
  getFixtureConflict,
  getFixtureGeometry,
  reconcileFixtureMounts,
  replaceMountedFixtures,
  SINK_DEPTH,
  slideFixtureGroup,
  translateFixtureGroup,
  translateFreeFixture,
} from "@geometry/fixtures";
import {
  reconcileItemsToWalls,
  translateWallAttachment,
} from "@geometry/itemGeometry";
import { computeWallGeometry, paintedWallPolygons } from "@geometry/junction";
import {
  DEFAULT_DOOR_PROPS,
  editOpening,
  MIN_OPENING_WIDTH,
  OPENING_PAINT_PADDING,
  type OpeningEdit,
} from "@geometry/opening";
import {
  isValidOutline,
  sameOutlinePoint,
  translateOutlinePoints,
} from "@geometry/outlines";
import type { MeasurePlanLabel } from "@geometry/planLabels";
import { detectRooms, findRoomAt, resolveRoomNames } from "@geometry/rooms";
import {
  ORIGINAL_STAIR_RUN,
  previewStairDraw,
  previewStairEdit,
  type StairDraw,
  type StairEdit,
  type StairRunRef,
  sameStairPoint,
} from "@geometry/stairEdits";
import { isValidStair, stairTerminal } from "@geometry/stairs";
import {
  getPointOnWall,
  getWallDirection,
  getWallLength,
  MIN_WALL_LENGTH,
  type WallResizeAnchor,
} from "@geometry/wall";
import { mergeWallsAtVacatedSeams } from "@geometry/wallMerge";
import { resizeWallInPlan } from "@geometry/wallResize";
import {
  resolveWeldedPoint,
  splitWallsAtTouchingEndpoints,
} from "@geometry/wallSplit";
import { create } from "zustand";
import { throttle } from "../util/throttle";
import {
  commit as commitHistory,
  createHistory,
  type History,
  redo as redoHistory,
  undo as undoHistory,
} from "./history";
import { loadPersistedHistory, savePersistedHistory } from "./persistence";
import { newPlanId, planEntityIds, planIdAllocator } from "./planIds";
import { isPlanLabelText } from "./planLabel";
import { isRoomNameTooLong, MAX_ROOM_NAME_LENGTH } from "./roomName";
import {
  type CabinetRun,
  createInitialPlan,
  type Fixture,
  type FixtureType,
  type FreeFixture,
  type Item,
  isDoor,
  isFixtureType,
  isWallFixture,
  type MeasurementSystem,
  MIN_FIXTURE_DIMENSION,
  type Outline,
  type Plan,
  type PlanLabel,
  type Point,
  type Staircase,
  type Wall,
  type WallFixture,
  type WallMountedObject,
} from "./schema";
import {
  isWallOnlySelection,
  type LabelMove,
  selectionCount,
  selectionUsesDragOrigin,
  translateLabelSelection,
} from "./selection";
import {
  applyThemeAttr,
  initialTheme,
  THEME_KEY,
  type ThemeMode,
} from "./theming";
import {
  drawingThickness,
  MIN_WALL_THICKNESS,
  type ThicknessPreset,
} from "./thickness";
import {
  computeFitView,
  DEFAULT_VIEW,
  FIT_PADDING,
  loadPersistedView,
  savePersistedView,
  type ViewState,
} from "./viewport";

export type Tool =
  | "select"
  | "wall"
  | "outline"
  | "stairs"
  | "cabinets"
  | "window"
  | "door"
  | "label"
  | "pan"
  | FixtureType;

type FixtureResize = { width?: number; depth?: number };
type FixtureEdit = FixtureResize & { enclosure?: boolean };
type FixtureMove = (FixtureMount | Pick<FreeFixture, "back" | "angle">) & {
  id: string;
};
export type PlanObjectCollection =
  | "fixtures"
  | "labels"
  | "cabinets"
  | "stairs"
  | "outdoorOutlines";
type EditResult<T extends object = Record<never, never>> =
  | ({ ok: true } & T)
  | { ok: false; error: string };

type OpeningEditError = { message: string; openingId?: string };

type FixtureResizePreview = ReturnType<typeof previewFixtureResize>;

type WallLengthEdit = {
  wallId: string;
  length: number | null;
  anchor: WallResizeAnchor;
  preview: ReturnType<typeof previewWallResize>;
};

interface AppState {
  plan: Plan;
  /** Changes only when a project is loaded and replaces the undo timeline. */
  projectRevision: number;
  tool: Tool;
  view: ViewState;
  /** Canvas size in CSS pixels, mirrored from the SVG element (FloorPlan). */
  canvasSize: { width: number; height: number };
  hasCanvasPointer: boolean;
  isPanning: boolean;
  setTool: (t: Tool) => void;
  setMeasurementSystem: (system: MeasurementSystem) => void;
  addWall: (
    wall: Omit<Wall, "id"> & { id?: string },
  ) => { ok: true; wallId: string } | { ok: false; error: string };
  moveWall: (id: string, delta: Point, coordinateLimit: number) => EditResult;
  removeWall: (id: string, coordinateLimit: number) => EditResult;
  outlineDraft: Point[];
  selectedOutlines: Set<string>;
  addOutlinePoint: (point: Point) => void;
  finishOutline: (closed: boolean) => void;
  addOutline: (points: Point[], closed: boolean) => EditResult<{ id: string }>;
  selectOutline: (id: string, additive?: boolean) => void;
  commitOutlinePoints: (outline: Outline, points: Point[]) => void;
  updateOutline: (outline: Outline, points: Point[]) => EditResult;
  stairDraw: StairDraw | null;
  setStairDraw: (draw: StairDraw | null) => void;
  pointStairDraw: (point: Point | undefined) => void;
  placeStairAddition: (
    point: Point,
    finish: boolean,
    confirm?: boolean,
  ) => void;
  selectedStairRun: StairRunRef;
  selectStairRun: (ref: StairRunRef) => void;
  selectedStairs: Set<string>;
  selectStair: (id: string, additive?: boolean) => void;
  updateStair: (id: string, edit: StairEdit) => void;
  drawStair: (
    draw: StairDraw,
    target: Point,
    allowAdjustIncoming?: boolean,
  ) => EditResult<{ id: string }>;
  editStair: (id: string, edit: StairEdit) => EditResult;
  selectedCabinets: Set<string>;
  selectCabinet: (id: string, additive?: boolean) => void;
  addCabinet: (run: CabinetFootprint) => void;
  placeCabinet: (
    run: CabinetFootprint,
    select?: boolean,
  ) => EditResult<{ id: string }>;
  transformCabinet: (original: CabinetRun, run: CabinetFootprint) => void;
  updateCabinet: (
    id: string,
    edit: Parameters<typeof resizeCabinet>[1],
  ) => void;
  editCabinet: (
    id: string,
    edit: Parameters<typeof resizeCabinet>[1],
  ) => EditResult;
  placeOpening: (
    host: Wall,
    type: Item["type"],
    offset: number,
    width: number,
  ) => EditResult<{ openingId: string }>;
  updateOpening: (id: string, edit: OpeningEdit) => EditResult;
  removeOpening: (id: string) => EditResult;
  removePlanObject: (
    collection: PlanObjectCollection,
    id: string,
  ) => EditResult;
  placeFixture: (
    placement: FixtureFootprint | FixtureMount,
  ) => FixtureConflict | undefined;
  addFixture: (
    placement: FixtureFootprint | FixtureMount,
    select?: boolean,
  ) =>
    | EditResult<{ id: string }>
    | { ok: false; error: string; conflict: FixtureConflict };
  updateFixture: (id: string, edit: FixtureEdit) => FixtureConflict | undefined;
  fixtureResizePreview: FixtureResizePreview;
  setFixtureResizePreview: (preview: FixtureResizePreview) => void;
  duplicateFixture: (id: string) => void;
  moveFixtureSelection: (
    moves: FixtureMove[],
    labels?: LabelMove,
  ) => FixtureConflict | undefined;
  setView: (fn: (v: ViewState) => ViewState) => void;
  setCanvasSize: (size: { width: number; height: number }) => void;
  /**
   * Frame the whole plan in the canvas with a small margin, or reset to
   * DEFAULT_VIEW when empty. Routed through `setView` so the result autosaves.
   */
  fitView: (measureLabel?: MeasurePlanLabel) => void;
  setHasCanvasPointer: (active: boolean) => void;
  setIsPanning: (p: boolean) => void;
  currentWallThickness: number;
  wallThicknessPreset: ThicknessPreset | null;
  setWallThicknessPreset: (preset: ThicknessPreset) => void;
  setCurrentWallThickness: (t: number) => void;
  selectedWalls: Set<string>;
  selectedItems: Set<string>;
  selectedLabels: Set<string>;
  selectedFixtures: Set<string>;
  selectFixture: (id: string, additive?: boolean) => void;
  labelEditor: { id?: string; position: Point } | null;
  selectLabels: (ids: string[], additive?: boolean) => void;
  setLabelEditor: (editor: AppState["labelEditor"]) => void;
  finishLabelEdit: (text?: string) => void;
  saveLabel: (
    position: Point,
    text: string,
    id?: string,
  ) => EditResult<{ id: string }>;
  selectedRoomPoint: Point | null;
  selectRoom: (point: Point) => void;
  setRoomName: (point: Point, name: string) => EditResult;
  setSelectedRoomName: (name: string) => void;
  /** The single connection point (shared wall-endpoint coordinate) currently selected. */
  selectedConnectionPoint: Point | null;
  /**
   * The wall endpoints that belonged to `selectedConnectionPoint`'s junction at
   * the moment it was selected (grab time), fixed for the life of the
   * selection/gesture. Drag translation moves exactly this set rather than
   * re-deriving membership from the live coordinate on every tick, so merely
   * passing over an unrelated junction's coordinate mid-drag can't weld it in.
   */
  selectedConnectionPointEndpoints: WallEndpointRef[];
  selectNone: () => void;
  selectWall: (id: string, additive?: boolean) => void;
  selectItem: (id: string, additive?: boolean) => void;
  selectConnectionPoint: (point: Point) => void;
  deleteSelected: () => void;
  nudgeSelectedWallThickness: (delta: number) => void;
  /** Transient editor input for canvas feedback. */
  wallLengthEdit: WallLengthEdit | null;
  setWallLengthEdit: (edit: WallLengthEdit | null) => void;
  setSelectedWallLength: (length: number, anchor?: WallResizeAnchor) => void;
  openingEditError: OpeningEditError | null;
  setOpeningEditError: (error: OpeningEditError | null) => void;
  setSelectedOpeningWidth: (width: number) => void;
  toggleSelectedDoorHingeEdge: () => void;
  toggleSelectedDoorSwingSide: () => void;
  themeMode: ThemeMode;
  setThemeMode: (m: ThemeMode) => void;
  undo: () => void;
  redo: () => void;
  marquee?: { x0: number; y0: number; x1: number; y1: number } | null;
  setMarquee: (m: AppState["marquee"]) => void;
  /** Replace the whole plan (e.g. on import); resets undo history and selection. */
  loadPlan: (p: Plan) => void;
  translateSelection: (
    dx: number,
    dy: number,
  ) => FixtureMoveConflict | undefined;
  /** Preview a group move. Groups with outlines or stairs pass the total displacement. */
  translateSelectionLive: (dx: number, dy: number) => void;
  /**
   * Move every wall endpoint at the selected connection point, committing a
   * single undo step (used for arrow-key nudge).
   */
  translateSelectedConnectionPoint: (dx: number, dy: number) => void;
  /** Same, but without writing to history (live drag preview). */
  translateSelectedConnectionPointLive: (dx: number, dy: number) => void;
  /**
   * Move a single wall's endpoint (`a` or `b`) to an absolute target
   * coordinate, without writing history (live drag preview) — the "detach one
   * wall from a junction" gesture. Absolute targeting (rather than an
   * accumulated delta) keeps the preview drift-free and lets the
   * MIN_WALL_LENGTH guard simply reject a tick that would collapse the wall,
   * since the next tick recomputes the delta from the wall's true endpoint.
   * Commit the result via `commitPlan` — the same live-then-commit pattern as
   * the connection-point drag.
   */
  moveWallEndpointLive: (ref: WallEndpointRef, target: Point) => void;
  /**
   * Snapshot of `plan.items` as they stood when a live drag gesture started, or
   * `null` when no gesture is in progress. The `*Live` functions reconcile this
   * pre-drag snapshot against the wall's current live length on every tick —
   * never the previous tick's already-reconciled result — so reversing a drag
   * (regrowing the wall) within the same gesture restores removed items and
   * exact pre-drag offsets, rather than compounding tick-over-tick.
   */
  liveDragItems: Item[] | null;
  /**
   * `selectedConnectionPoint` as it stood when a live drag gesture started, or
   * `null` when nothing was selected / no gesture is in progress. A junction
   * drag advances the selected point on every tick alongside the plan, so
   * abandoning the gesture has to put the selection back too (see
   * `cancelLiveDrag`) or the handle renders away from the junction and the next
   * nudge re-derives an empty endpoint set from the stale coordinate.
   */
  liveDragConnectionPoint: Point | null;
  /** Capture the pre-drag item/selection snapshot at the start of a live drag gesture. */
  beginLiveDrag: () => void;
  /** Clear the pre-drag snapshot when a live drag ends without committing. */
  endLiveDrag: () => void;
  /**
   * Abandon a live drag: roll the plan back to the last committed state, put the
   * connection-point selection back where the drag found it, and drop the
   * snapshot. Unlike `endLiveDrag` (which keeps whatever the preview moved,
   * for a drag that ended where it started), this undoes the preview itself —
   * for a gesture that never gets a chance to finish, e.g. a `pointercancel` or
   * a second finger turning a drag into a pan/pinch. Adds no history entry.
   */
  cancelLiveDrag: () => void;
  /** Push the current plan onto the undo stack as a single history entry. */
  commitPlan: () => void;
}

export function selectOpeningForProperties(state: AppState): Item | undefined {
  const {
    tool,
    labelEditor,
    selectedWalls,
    selectedItems,
    selectedLabels,
    selectedFixtures,
    selectedOutlines,
    selectedStairs,
    selectedCabinets,
  } = state;
  if (
    tool !== "select" ||
    labelEditor ||
    selectedItems.size !== 1 ||
    selectionCount(
      selectedWalls,
      selectedItems,
      selectedLabels,
      selectedFixtures,
      selectedOutlines,
      selectedStairs,
      selectedCabinets,
    ) !== 1
  )
    return;
  return state.plan.items.find(({ id }) => selectedItems.has(id));
}

// Diff-based undo history (see history.ts). Rehydrate the autosaved history on
// startup; else start fresh. Reassigned wholesale on each mutation.
let history: History =
  loadPersistedHistory() ?? createHistory(createInitialPlan());

/** Autosave the whole undo/redo history after every history mutation. */
function persist() {
  savePersistedHistory(history);
}

function mountedObjects(plan: Plan): WallMountedObject[] {
  const mounts = plan.fixtures?.filter(isWallFixture);
  return mounts?.length ? [...plan.items, ...mounts] : plan.items;
}

function separateMountedObjects(objects: WallMountedObject[], plan: Plan) {
  return {
    items: objects.filter((item): item is Item => !isFixtureType(item.type)),
    ...(plan.fixtures === undefined
      ? {}
      : {
          fixtures: replaceMountedFixtures(
            plan.fixtures,
            objects.filter((item): item is WallFixture =>
              isFixtureType(item.type),
            ),
          ),
        }),
  };
}

function normalizeWallEdit<T extends WallMountedObject>(
  before: Wall[],
  next: { walls: Wall[]; items: T[] },
  nextWallId: () => string,
  fixedPoints?: Point[],
) {
  // A vacated seam can still lie inside its host's body. Merge before splitting
  // so the endpoint can be welded back onto a single, continuous wall.
  const merged = mergeWallsAtVacatedSeams(before, next.walls, next.items);
  return splitWallsAtTouchingEndpoints(merged.walls, merged.items, nextWallId, {
    fixedPoints,
  });
}

function prepareWallCommit(next: Plan, fixedPoints?: Point[]) {
  // Wall edits and opening edits both normalize any pending junctions, such
  // as mid-span joins in an imported plan.
  const allocateId = planIdAllocator(planEntityIds(history.present, next));
  const { walls, items, welds } = normalizeWallEdit(
    history.present.walls,
    { walls: next.walls, items: mountedObjects(next) },
    () => allocateId("wall"),
    fixedPoints,
  );
  return {
    plan: {
      ...next,
      walls,
      ...separateMountedObjects(reconcileItemsToWalls(walls, items), next),
    },
    welds,
  };
}

function previewWallIdAllocator(walls: Wall[]) {
  // Splits need distinct IDs even during a preview. They are local to this
  // calculation and never enter the committed plan.
  const existingIds = new Set(walls.map((w) => w.id));
  let index = 0;
  return () => {
    let id: string;
    do {
      id = `preview-wall-${++index}`;
    } while (existingIds.has(id));
    return id;
  };
}

export function previewWallResize(
  plan: Plan,
  wall: Wall,
  length: number,
  anchor: WallResizeAnchor,
): Wall[] | "blocked-junction" | null {
  const nextWallId = previewWallIdAllocator(plan.walls);
  const resize = resizeWallInPlan(
    plan.walls,
    plan.items,
    wall,
    length,
    nextWallId,
    anchor,
  );
  if (!resize || resize === "blocked-junction") return resize;
  return normalizeWallEdit(plan.walls, resize, nextWallId, [
    resize.resized.a,
    resize.resized.b,
  ]).walls;
}

/**
 * Commit `next` as one history entry and return the state patch every action
 * that edits the plan applies: the committed plan, plus the selection brought
 * up to date with it — the held connection point re-pointed at wherever the
 * split welded it (and dropped if the commit left no endpoint on it), its
 * membership re-derived from the committed walls, and any selected wall/item the
 * commit removed pruned out.
 *
 * `heldPoint` defaults to the caller's `selectedConnectionPoint`; actions that
 * move it can supply its new coordinate. Commit and selection are
 * one step on purpose: the split can pull a selected junction onto a host wall's
 * centreline, and the merge can make its coordinate vanish altogether. Either
 * way a stale selection is *invisible but still live* —
 * `ConnectionPointsLayer` only highlights a handle a wall endpoint actually sits
 * at, while an arrow key still routes to the nudge — so the next keypress moves
 * walls the user can't see selected. Committing through a separate step let
 * three actions forget in turn; with one function a new action can't.
 */
function commit(
  next: Plan,
  selection: Pick<
    AppState,
    | "selectedConnectionPoint"
    | "selectedConnectionPointEndpoints"
    | "selectedWalls"
    | "selectedItems"
    | "selectedFixtures"
    | "selectedOutlines"
    | "selectedStairs"
    | "selectedCabinets"
  >,
  heldPoint: Point | null = selection.selectedConnectionPoint,
  options: {
    fixedPoints?: Point[];
    prepared?: ReturnType<typeof prepareWallCommit>;
  } = {},
): Pick<
  AppState,
  | "plan"
  | "selectedConnectionPoint"
  | "selectedConnectionPointEndpoints"
  | "selectedWalls"
  | "selectedItems"
  | "selectedFixtures"
  | "selectedOutlines"
  | "selectedStairs"
  | "selectedCabinets"
> {
  // Metadata edits leave walls and openings alone. Skip normalization so
  // these edits can also preserve the selection during a live drag.
  if (
    next.walls === history.present.walls &&
    next.items === history.present.items
  ) {
    history = commitHistory(history, next);
    persist();
    return {
      plan: history.present,
      selectedConnectionPoint: selection.selectedConnectionPoint,
      selectedConnectionPointEndpoints:
        selection.selectedConnectionPointEndpoints,
      selectedWalls: selection.selectedWalls,
      selectedItems: prunedIds(selection.selectedItems, next.items),
      selectedOutlines: prunedIds(
        selection.selectedOutlines,
        next.outdoorOutlines ?? [],
      ),
      selectedStairs: prunedIds(selection.selectedStairs, next.stairs ?? []),
      selectedCabinets: prunedIds(
        selection.selectedCabinets,
        next.cabinets ?? [],
      ),
      selectedFixtures: prunedIds(
        selection.selectedFixtures,
        next.fixtures ?? [],
      ),
    };
  }
  const { plan: reconciled, welds } =
    options.prepared ?? prepareWallCommit(next, options.fixedPoints);
  history = commitHistory(history, reconciled);
  persist();
  const present = history.present;
  const moved = heldPoint ? resolveWeldedPoint(welds, heldPoint) : null;
  const endpoints = moved ? findConnectedEndpoints(present.walls, moved) : [];
  return {
    plan: present,
    // No endpoint left on the coordinate — the merge collapsed the seam, or the
    // walls that met there are gone — so there is no handle to show and nothing
    // for a nudge to move: drop the selection rather than leave it live.
    selectedConnectionPoint: endpoints.length > 0 ? moved : null,
    selectedConnectionPointEndpoints: endpoints,
    selectedWalls: prunedIds(selection.selectedWalls, present.walls),
    selectedItems: prunedIds(selection.selectedItems, present.items),
    selectedOutlines: prunedIds(
      selection.selectedOutlines,
      present.outdoorOutlines ?? [],
    ),
    selectedStairs: prunedIds(selection.selectedStairs, present.stairs ?? []),
    selectedCabinets: prunedIds(
      selection.selectedCabinets,
      present.cabinets ?? [],
    ),
    selectedFixtures: prunedIds(
      selection.selectedFixtures,
      present.fixtures ?? [],
    ),
  };
}

/**
 * Drop selected ids the committed plan no longer has — the merge removes a wall
 * id, and the item reconcile can remove an opening — so no selection outlives
 * its subject. Returns the same Set when nothing was pruned, so an unaffected
 * commit doesn't re-render every selection-driven layer.
 */
function prunedIds(
  selected: Set<string>,
  present: { id: string }[],
): Set<string> {
  if (selected.size === 0) return selected;
  const live = new Set(
    [...selected].filter((id) => present.some((e) => e.id === id)),
  );
  return live.size === selected.size ? selected : live;
}

function emptySelection() {
  return {
    selectedOutlines: new Set<string>(),
    selectedStairs: new Set<string>(),
    selectedCabinets: new Set<string>(),
    selectedStairRun: ORIGINAL_STAIR_RUN,
    selectedWalls: new Set<string>(),
    selectedItems: new Set<string>(),
    selectedRoomPoint: null,
    selectedLabels: new Set<string>(),
    selectedFixtures: new Set<string>(),
    labelEditor: null,
    selectedConnectionPoint: null,
    selectedConnectionPointEndpoints: [],
  };
}

function resolveOpening(plan: Plan, id: string): EditResult<{ opening: Item }> {
  const opening = plan.items.find((item) => item.id === id);
  return opening
    ? { ok: true, opening }
    : {
        ok: false,
        error: "Read the plan and use an existing door or window ID.",
      };
}

export function resolveOpeningHost(
  plan: Plan,
  id: string,
): EditResult<{ host: Wall }> {
  const host = plan.walls.find((wall) => wall.id === id);
  return host
    ? { ok: true, host }
    : {
        ok: false,
        error: "Choose an existing continuous host wall for the opening.",
      };
}

function prepareOpeningCommit(
  next: Plan,
  openingId?: string,
): EditResult<{ prepared: ReturnType<typeof prepareWallCommit> }> {
  const prepared = prepareWallCommit(next);
  if (openingId && !prepared.plan.items.some(({ id }) => id === openingId))
    return {
      ok: false,
      error:
        "The opening will not fit after the host wall splits at a junction. Choose a span that fits on one segment.",
    };
  // Normalization can move or rebase a mount and can discard mounts that no
  // longer fit. It never creates mounts, so compare against the intended edit.
  if (
    prepared.plan.items.length !== next.items.length ||
    (prepared.plan.fixtures?.length ?? 0) !== (next.fixtures?.length ?? 0)
  )
    return {
      ok: false,
      error:
        "This edit would remove another door, window or fixture at a wall junction. Shorten the affected opening or fixture so it fits on one wall segment, or move the junction, then retry.",
    };
  return { ok: true, prepared };
}

function withoutIds<T extends { id: string }>(entities: T[], ids: Set<string>) {
  return ids.size ? entities.filter(({ id }) => !ids.has(id)) : entities;
}

function withoutWalls(plan: Plan, ids: Set<string>) {
  if (!ids.size) return plan;
  const keepAttachment = ({ wallAttach }: WallMountedObject) =>
    !ids.has(wallAttach.wallId);
  return {
    ...plan,
    walls: withoutIds(plan.walls, ids),
    items: plan.items.filter(keepAttachment),
    ...(plan.fixtures && {
      fixtures: plan.fixtures.filter(
        (fixture) => !("wallAttach" in fixture) || keepAttachment(fixture),
      ),
    }),
  };
}

function checkChangedWalls(
  previous: ReadonlyMap<string, Wall>,
  walls: Wall[],
  coordinateLimit: number,
): EditResult {
  for (const wall of walls) {
    // Imported geometry can already lie outside the drawing range. Check
    // walls this operation changed or created, including splits and welds.
    const before = previous.get(wall.id);
    if (
      before &&
      before.a.x === wall.a.x &&
      before.a.y === wall.a.y &&
      before.b.x === wall.b.x &&
      before.b.y === wall.b.y
    )
      continue;
    if (
      [wall.a, wall.b].some(
        ({ x, y }) =>
          !(Math.abs(x) <= coordinateLimit && Math.abs(y) <= coordinateLimit),
      )
    )
      return {
        ok: false,
        error: `Choose an edit that keeps changed walls within ±${coordinateLimit} cm.`,
      };
    if (getWallLength(wall) < MIN_WALL_LENGTH)
      return {
        ok: false,
        error: `Choose an edit that keeps each changed wall at least ${MIN_WALL_LENGTH} cm long.`,
      };
  }
  return { ok: true };
}

function prepareCheckedWallCommit(
  plan: Plan,
  next: Plan,
  coordinateLimit: number,
): EditResult<{ prepared: ReturnType<typeof prepareWallCommit> }> {
  const previous = new Map(plan.walls.map((wall) => [wall.id, wall]));
  const beforeNormalization = checkChangedWalls(
    previous,
    next.walls,
    coordinateLimit,
  );
  if (!beforeNormalization.ok) return beforeNormalization;

  const prepared = prepareWallCommit(next);
  const afterNormalization = checkChangedWalls(
    previous,
    prepared.plan.walls,
    coordinateLimit,
  );
  if (!afterNormalization.ok) return afterNormalization;

  const surviving = new Set(mountedObjects(prepared.plan).map(({ id }) => id));
  const proposedWalls = new Map(next.walls.map((wall) => [wall.id, wall]));
  for (const { id, wallAttach } of mountedObjects(next)) {
    if (surviving.has(id)) continue;
    // Keep the editor's normal removal when a move shortens a host below its
    // attachment's width. Pending junctions elsewhere must preserve mounts.
    const oldHost = previous.get(wallAttach.wallId);
    const proposedHost = proposedWalls.get(wallAttach.wallId);
    if (
      oldHost &&
      proposedHost &&
      getWallLength(proposedHost) <
        Math.min(getWallLength(oldHost), wallAttach.length)
    )
      continue;
    return {
      ok: false,
      error: `This edit would discard attachment ${JSON.stringify(id)} while resolving wall junctions. Adjust the attachment or its junction and retry.`,
    };
  }
  return { ok: true, prepared };
}

function commitLabels(labels: PlanLabel[], state: AppState) {
  const plan = history.present;
  return commit(
    {
      ...plan,
      labels,
      meta: { ...plan.meta, updatedAt: new Date().toISOString() },
    },
    state,
  );
}

function commitCabinets(cabinets: CabinetRun[], state: AppState) {
  const plan = history.present;
  return commit(
    {
      ...plan,
      cabinets,
      meta: { ...plan.meta, updatedAt: new Date().toISOString() },
    },
    state,
  );
}

function commitFixtures(fixtures: Fixture[], state: AppState) {
  const plan = history.present;
  return commit(
    {
      ...plan,
      fixtures,
      meta: { ...plan.meta, updatedAt: new Date().toISOString() },
    },
    state,
  );
}

function commitStair(next: Staircase, state: AppState, source?: Staircase) {
  const plan = history.present;
  const stairs = plan.stairs ?? [];
  return commit(
    {
      ...plan,
      stairs: source
        ? stairs.map((entry) => (entry === source ? next : entry))
        : [...stairs, next],
      meta: { ...plan.meta, updatedAt: new Date().toISOString() },
    },
    state,
  );
}

function fixtureConflict(
  plan: Plan,
  fixture: FixtureFootprint,
  paintedWalls = paintedWallPolygons(computeWallGeometry(plan.walls)),
) {
  const wall =
    "wallAttach" in fixture
      ? plan.walls.find(({ id }) => id === fixture.wallAttach.wallId)
      : undefined;
  return getFixtureConflict(fixture, wall, plan.items, paintedWalls);
}

function moveFixtureSelectionInPlan(
  plan: Plan,
  moves: FixtureMove[],
  labels?: LabelMove,
): { next: Plan; conflict?: FixtureConflict } {
  if (!plan.fixtures || moves.length === 0) return { next: plan };
  const byId = new Map(moves.map((move) => [move.id, move]));
  const paintedWalls = paintedWallPolygons(computeWallGeometry(plan.walls));
  const fixtures: Fixture[] = [];
  let changed = false;
  for (const fixture of plan.fixtures) {
    const move = byId.get(fixture.id);
    let candidate = fixture;
    if (
      move &&
      fixture.type === "electrical" &&
      "wallAttach" in fixture !== "wallAttach" in move
    ) {
      const { id, type, depth } = fixture;
      candidate =
        "wallAttach" in move
          ? { id, type, depth, wallAttach: move.wallAttach, side: move.side }
          : {
              id,
              type,
              depth,
              width: fixtureWidth(fixture),
              back: move.back,
              angle: move.angle,
            };
    } else if (move && "wallAttach" in fixture && "wallAttach" in move) {
      if (!fixtureMountEquals(fixture, move))
        candidate = fixedToiletSize({
          ...fixture,
          wallAttach: move.wallAttach,
          side: move.side,
        });
    } else if (move && "back" in fixture && "back" in move) {
      if (
        fixture.back.x !== move.back.x ||
        fixture.back.y !== move.back.y ||
        fixture.angle !== move.angle
      )
        candidate = { ...fixture, back: move.back, angle: move.angle };
    }
    if (candidate === fixture) {
      fixtures.push(fixture);
      continue;
    }
    if (
      candidate.type === "hob" &&
      !fixtureFitsCabinet(candidate, plan.cabinets)
    )
      return { next: plan, conflict: "cabinet" };
    const conflict = fixtureConflict(plan, candidate, paintedWalls);
    if (conflict) return { next: plan, conflict };
    changed = true;
    fixtures.push(candidate);
  }
  const movedLabels = labels
    ? plan.labels?.map((label) => {
        if (!labels.ids.has(label.id)) return label;
        const position = labels.movePoint(label.position);
        if (position.x === label.position.x && position.y === label.position.y)
          return label;
        changed = true;
        return { ...label, position };
      })
    : plan.labels;
  return {
    next: changed
      ? { ...plan, fixtures, ...(movedLabels ? { labels: movedLabels } : {}) }
      : plan,
  };
}

export function previewFixtureResize(
  plan: Plan,
  fixture: Fixture,
  edit: FixtureResize,
): { fixture: Fixture; conflict: FixtureConflict | null } | null {
  if (fixture.type === "toilet") return null;
  const length = fixtureWidth(fixture);
  const width = edit.width ?? length;
  const depth = edit.depth ?? fixture.depth;
  if (
    !Number.isFinite(width) ||
    width < MIN_FIXTURE_DIMENSION ||
    !Number.isFinite(depth) ||
    depth < MIN_FIXTURE_DIMENSION ||
    (width === length && depth === fixture.depth)
  )
    return null;

  if ("back" in fixture) {
    const candidate = { ...fixture, width, depth };
    return { fixture: candidate, conflict: fixtureConflict(plan, candidate) };
  }
  const { offset, wallId } = fixture.wallAttach;
  const wall = plan.walls.find((candidate) => candidate.id === wallId);
  if (!wall) return null;

  const center = offset + length / 2;
  const tooWide = width > getWallLength(wall);
  const wallAttach =
    width === length
      ? fixture.wallAttach
      : tooWide
        ? { wallId, offset: center - width / 2, length: width }
        : fitFixtureSpan(wall, width, center);
  const candidate = { ...fixture, wallAttach, depth };
  return {
    fixture: candidate,
    conflict: tooWide ? "width" : fixtureConflict(plan, candidate),
  };
}

function fixturesBeforeWallDrag(moved?: Fixture[]) {
  const { fixtures } = history.present;
  if (!fixtures || !moved) return fixtures;
  const independent = new Map(
    moved
      .filter((fixture) => !isWallFixture(fixture))
      .map((fixture) => [fixture.id, fixture]),
  );
  return fixtures.map((fixture) => independent.get(fixture.id) ?? fixture);
}

function previewMountedFixtures(walls: Wall[], moved?: Fixture[]) {
  const fixtures = fixturesBeforeWallDrag(moved);
  return fixtures ? { fixtures: reconcileFixtureMounts(walls, fixtures) } : {};
}

// Throttle viewport autosave so continuous wheel/drag stays smooth while still
// persisting the resting position. Separate from the history autosave above —
// the viewport is not part of the Plan or the undo history.
const saveView = throttle(savePersistedView, 200);

/**
 * Move the selected walls by (dx, dy), and every other wall endpoint joined to
 * one of their (pre-move) endpoints along with them, so junctions stay intact.
 * Only the immediate endpoint is followed — no cascading further through the
 * connectivity graph.
 */
function translateSelectedWallsFollowing(
  walls: Wall[],
  selectedWalls: Set<string>,
  dx: number,
  dy: number,
): Wall[] {
  const movedPoints = getConnectionPoints(
    walls.filter((w) => selectedWalls.has(w.id)),
  );
  // Decide every wall's new endpoints against the pre-move `walls` array in one
  // pass, rather than reducing wall-by-wall — otherwise an earlier point's move
  // can shift a coordinate onto a later movedPoint (e.g. a wall translated by
  // exactly its own length), causing that point to match and move again.
  return walls.map((w) => {
    const atA = movedPoints.some((p) => pointsEqual(p, w.a));
    const atB = movedPoints.some((p) => pointsEqual(p, w.b));
    if (!atA && !atB) return w;
    return {
      ...w,
      a: atA ? { x: w.a.x + dx, y: w.a.y + dy } : w.a,
      b: atB ? { x: w.b.x + dx, y: w.b.y + dy } : w.b,
    };
  });
}

function translateOutlineSelection(
  plan: Plan,
  selectedOutlines: ReadonlySet<string>,
  delta: Point,
): Plan {
  if (
    !selectedOutlines.size ||
    !plan.outdoorOutlines?.some(({ id }) => selectedOutlines.has(id)) ||
    (delta.x === 0 && delta.y === 0)
  )
    return plan;
  return {
    ...plan,
    outdoorOutlines: plan.outdoorOutlines.map((outline) =>
      selectedOutlines.has(outline.id)
        ? { ...outline, points: translateOutlinePoints(outline.points, delta) }
        : outline,
    ),
  };
}

function translateStairs(
  stairs: Staircase[],
  selection: ReadonlySet<string>,
  { x, y }: Point,
) {
  return stairs.map((stair) =>
    selection.has(stair.id)
      ? {
          ...stair,
          a: { x: stair.a.x + x, y: stair.a.y + y },
          b: { x: stair.b.x + x, y: stair.b.y + y },
        }
      : stair,
  );
}

function wallEditPreservesMounts(
  before: Wall[],
  walls: Wall[],
  items: WallMountedObject[],
  mounts: WallMountedObject[],
) {
  const split = normalizeWallEdit(
    before,
    { walls, items },
    previewWallIdAllocator(walls),
  );
  const mountKey = ({ type, id }: WallMountedObject) => `${type}:${id}`;
  const reconciled = new Map(
    reconcileItemsToWalls(split.walls, split.items).map((item) => [
      mountKey(item),
      item,
    ]),
  );
  const previewWalls = new Map(walls.map((wall) => [wall.id, wall]));
  const normalizedWalls = new Map(split.walls.map((wall) => [wall.id, wall]));
  return mounts.every((mount) => {
    const attachment = mount.wallAttach;
    const saved = reconciled.get(mountKey(mount))?.wallAttach;
    const previewHost = previewWalls.get(attachment.wallId);
    const savedHost = saved && normalizedWalls.get(saved.wallId);
    if (!saved || !previewHost || !savedHost) return false;
    // A split or merge can rebase or reverse a span while preserving its position.
    const a = getPointOnWall(previewHost, attachment.offset);
    const b = getPointOnWall(
      previewHost,
      attachment.offset + attachment.length,
    );
    const start = getPointOnWall(savedHost, saved.offset);
    const end = getPointOnWall(savedHost, saved.offset + saved.length);
    return (
      (pointsEqual(a, start) && pointsEqual(b, end)) ||
      (pointsEqual(a, end) && pointsEqual(b, start))
    );
  });
}

/**
 * A group with cabinets can translate freely until a selected opening or sink
 * on a stationary wall constrains its direction and travel.
 */
function translateCabinetGroupMounts(
  plan: Plan,
  selectedWalls: Set<string>,
  selectedItems: Set<string>,
  selectedFixtures: Set<string>,
  travel: Point,
) {
  const objects = mountedObjects(plan);
  const mounts = objects.filter((object) =>
    isFixtureType(object.type)
      ? selectedFixtures.has(object.id)
      : selectedItems.has(object.id),
  );
  if (!mounts.length) return { plan, delta: travel };
  const wallsById = new Map(plan.walls.map((wall) => [wall.id, wall]));
  const proposedWalls = selectedWalls.size
    ? translateSelectedWallsFollowing(
        plan.walls,
        selectedWalls,
        travel.x,
        travel.y,
      )
    : plan.walls;
  const stationaryWalls = new Map(
    proposedWalls
      .filter((wall) => wallsById.get(wall.id) === wall)
      .map((wall) => [wall.id, wall]),
  );
  const stationaryMounts = mounts.filter(({ wallAttach }) =>
    stationaryWalls.has(wallAttach.wallId),
  );
  const slide = stationaryMounts.length
    ? slideFixtureGroup(stationaryMounts, travel, stationaryWalls, {
        clampToWallSpans: true,
      })
    : undefined;
  const delta = slide?.delta ?? travel;
  const conflict = slide?.conflict;
  if (conflict || (delta.x === 0 && delta.y === 0))
    return { plan, delta, conflict };

  const walls =
    delta === travel || !selectedWalls.size
      ? proposedWalls
      : translateSelectedWallsFollowing(
          plan.walls,
          selectedWalls,
          delta.x,
          delta.y,
        );
  const nextWallsById = new Map(walls.map((wall) => [wall.id, wall]));
  const byOriginal = new Map<WallMountedObject, WallMountedObject>(
    slide &&
      stationaryMounts.map((object, index) => [object, slide.moved[index]]),
  );
  for (const object of mounts) {
    const original = wallsById.get(object.wallAttach.wallId);
    const wall = nextWallsById.get(object.wallAttach.wallId);
    if (!original || !wall) continue;
    const movedA = original.a !== wall.a;
    const movedB = original.b !== wall.b;
    if (movedA === movedB) continue;

    // At a junction one end of the host can move with the selection. Check
    // the final wall, after any stationary mounts have constrained the delta.
    const wallAttach = translateWallAttachment(
      object.wallAttach,
      original,
      wall,
      delta,
    );
    if (!wallAttach)
      return { plan, delta: { x: 0, y: 0 }, conflict: "alignment" as const };
    byOriginal.set(
      object,
      wallAttach === object.wallAttach ? object : { ...object, wallAttach },
    );
  }
  const movedObjects = byOriginal.size
    ? objects.map((object) => byOriginal.get(object) ?? object)
    : objects;
  const next = {
    ...plan,
    walls,
    ...(byOriginal.size ? separateMountedObjects(movedObjects, plan) : {}),
  };
  // Use the same topology pass as commit before accepting either a preview or
  // a release. A new junction can clamp or remove a mount on an edited host.
  if (
    (walls !== plan.walls || next.items !== plan.items) &&
    !wallEditPreservesMounts(
      plan.walls,
      walls,
      movedObjects,
      mounts.map((object) => byOriginal.get(object) ?? object),
    )
  ) {
    return { plan, delta: { x: 0, y: 0 }, conflict: "alignment" as const };
  }
  if (!byOriginal.size) return { plan: next, delta };

  const paintedWalls = paintedWallPolygons(computeWallGeometry(walls));
  for (const object of byOriginal.values()) {
    if (object.type === "door" || object.type === "window") continue;
    const conflict = fixtureConflict(next, object, paintedWalls);
    if (conflict) return { plan, delta: { x: 0, y: 0 }, conflict };
  }
  return { plan: next, delta };
}

function translatePlanSelection(
  state: Pick<
    AppState,
    | "plan"
    | "selectedWalls"
    | "selectedItems"
    | "selectedLabels"
    | "selectedFixtures"
    | "selectedOutlines"
    | "selectedStairs"
    | "selectedCabinets"
  >,
  dx: number,
  dy: number,
): { next: Plan; conflict?: FixtureMoveConflict } {
  const {
    selectedWalls,
    selectedItems,
    selectedLabels,
    selectedFixtures,
    selectedOutlines,
    selectedStairs,
    selectedCabinets,
  } = state;
  const hasFreeGeometry =
    selectedOutlines.size > 0 ||
    selectedStairs.size > 0 ||
    selectedCabinets.size > 0;
  if (
    (dx === 0 && dy === 0) ||
    (!selectedWalls.size &&
      !selectedLabels.size &&
      !selectedFixtures.size &&
      !hasFreeGeometry)
  ) {
    return { next: state.plan };
  }
  const group = selectedCabinets.size
    ? translateCabinetGroupMounts(
        state.plan,
        selectedWalls,
        selectedItems,
        selectedFixtures,
        { x: dx, y: dy },
      )
    : undefined;
  if (group && group.delta.x === 0 && group.delta.y === 0)
    return { next: state.plan, conflict: group.conflict };
  const plan = group?.plan ?? state.plan;
  const delta = group?.delta ?? { x: dx, y: dy };
  const moveDrawnGeometry = (next: Plan, delta: Point) => {
    if (delta.x === 0 && delta.y === 0) return next;
    const withOutlines = translateOutlineSelection(
      next,
      selectedOutlines,
      delta,
    );
    const cabinets =
      selectedCabinets.size && next.cabinets
        ? next.cabinets.map((run) =>
            selectedCabinets.has(run.id) ? translateCabinet(run, delta) : run,
          )
        : undefined;
    if (cabinets && !cabinets.every(isValidCabinet)) return null;
    const withCabinets = cabinets
      ? { ...withOutlines, cabinets }
      : withOutlines;
    if (!selectedStairs.size || !next.stairs) return withCabinets;
    const stairs = translateStairs(next.stairs, selectedStairs, delta);
    return stairs.every(isValidStair) ? { ...withCabinets, stairs } : null;
  };
  // Opening offsets stay fixed when nudging, so selected openings do not
  // affect which sinks and labels move as a group.
  const fixtureGroup =
    !group &&
    !selectedWalls.size &&
    selectedFixtures.size > 0 &&
    (selectedFixtures.size > 1 || selectedLabels.size > 0 || hasFreeGeometry)
      ? plan.fixtures?.filter(({ id }) => selectedFixtures.has(id))
      : undefined;
  if (fixtureGroup?.length) {
    const walls = new Map(plan.walls.map((wall) => [wall.id, wall]));
    const { moved, delta, conflict } = translateFixtureGroup(
      fixtureGroup,
      { x: dx, y: dy },
      walls,
      hasFreeGeometry,
    );
    if (conflict) return { next: plan, conflict };
    const result = moveFixtureSelectionInPlan(
      plan,
      moved,
      selectedLabels.size
        ? translateLabelSelection(selectedLabels, delta)
        : undefined,
    );
    return result.conflict
      ? result
      : {
          next: moveDrawnGeometry(result.next, delta) ?? plan,
        };
  }
  const nextWalls =
    selectedWalls.size && plan.walls === state.plan.walls
      ? translateSelectedWallsFollowing(
          plan.walls,
          selectedWalls,
          delta.x,
          delta.y,
        )
      : plan.walls;
  const moves = plan.fixtures?.flatMap((fixture): FixtureMove[] => {
    if (!selectedFixtures.has(fixture.id)) return [];
    if ("back" in fixture) return [translateFreeFixture(fixture, delta)];
    if (group || selectedWalls.size) return [];
    const { wallId, offset, length } = fixture.wallAttach;
    const wall = plan.walls.find((candidate) => candidate.id === wallId);
    if (!wall) return [];
    const along = getWallDirection(wall);
    const wallAttach = fitFixtureSpan(
      wall,
      length,
      offset + length / 2 + dx * along.x + dy * along.y,
    );
    return [{ ...fixture, wallAttach }];
  });
  const withWalls =
    nextWalls === plan.walls ? plan : { ...plan, walls: nextWalls };
  const withDrawnGeometry = moveDrawnGeometry(withWalls, delta);
  if (!withDrawnGeometry) return { next: state.plan };
  const fixtureMove = moveFixtureSelectionInPlan(
    withDrawnGeometry,
    moves ?? [],
  );
  if (fixtureMove.conflict)
    return { next: state.plan, conflict: fixtureMove.conflict };
  if (!selectedLabels.size || !plan.labels) return { next: fixtureMove.next };
  return {
    next: {
      ...fixtureMove.next,
      labels: plan.labels.map((label) =>
        selectedLabels.has(label.id)
          ? {
              ...label,
              position: {
                x: label.position.x + delta.x,
                y: label.position.y + delta.y,
              },
            }
          : label,
      ),
    },
  };
}

export const useApp = create<AppState>((set, get) => ({
  plan: history.present,
  projectRevision: 0,
  tool: "wall",
  view: loadPersistedView() ?? DEFAULT_VIEW,
  canvasSize: { width: 800, height: 600 },
  hasCanvasPointer: false,
  isPanning: false,
  setTool: (tool) => {
    const { tool: previous, stairDraw, selectedCabinets } = get();
    if (
      tool === previous &&
      (tool === "outline" || tool === "select" || tool === "stairs")
    )
      return;
    // Wall keeps its anchored drawing point when another tool is active.
    const stairReset = {
      stairDraw: stairDraw && {
        ...stairDraw,
        target: undefined,
        confirmation: undefined,
      },
      selectedStairRun: ORIGINAL_STAIR_RUN,
    };
    if (
      tool === "label" ||
      isFixtureType(tool) ||
      tool === "outline" ||
      tool === "stairs" ||
      tool === "cabinets"
    ) {
      set({ ...emptySelection(), ...stairReset, outlineDraft: [], tool });
    } else
      set({
        tool,
        outlineDraft: [],
        ...stairReset,
        selectedOutlines: new Set(),
        selectedStairs: new Set(),
        selectedCabinets:
          tool === "select" && previous === "cabinets"
            ? selectedCabinets
            : new Set(),
        selectedRoomPoint: null,
        selectedLabels: new Set(),
        selectedFixtures: new Set(),
        labelEditor: null,
      });
  },
  outlineDraft: [],
  stairDraw: null,
  setStairDraw: (stairDraw) => set({ stairDraw }),
  pointStairDraw: (point) => {
    const { stairDraw } = get();
    if (!stairDraw) return;
    // Leaving the canvas restores the proposed turn for the Properties controls.
    const target = point ?? stairDraw.confirmation?.point;
    if (target && stairDraw.target && sameStairPoint(target, stairDraw.target))
      return;
    if (target || stairDraw.target)
      set({ stairDraw: { ...stairDraw, target } });
  },
  placeStairAddition: (point, finish, confirm = false) => {
    const state = get();
    const draw = state.stairDraw;
    if (!draw || state.tool !== "stairs" || state.liveDragItems) return;
    const pending = draw.confirmation;
    const atPendingPoint = pending && sameStairPoint(point, pending.point);
    if (confirm && !atPendingPoint) return;

    const plan = history.present;
    const result = previewStairDraw(plan, draw, point);
    if ("error" in result) {
      set({
        stairDraw:
          finish && !confirm
            ? null
            : { ...draw, confirmation: atPendingPoint ? pending : undefined },
      });
      return;
    }
    const { stair, source, changedIncoming } = result;
    if (confirm && pending?.source !== source) {
      set({
        stairDraw: { ...draw, confirmation: undefined, target: undefined },
      });
      return;
    }
    if (changedIncoming && source && !confirm) {
      set({
        stairDraw: {
          ...draw,
          target: point,
          confirmation: { point, source, finish },
        },
      });
      return;
    }
    const next = source ? stair : { ...stair, id: newPlanId(plan, "stair") };
    const end = source ? draw.connection!.end : "b";
    set({
      ...commitStair(next, state, source),
      stairDraw: finish
        ? null
        : {
            point: stairTerminal(next, end).b,
            connection: { id: next.id, end },
          },
    });
  },
  drawStair: (draw, target, allowAdjustIncoming = false) => {
    const state = get();
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    const plan = history.present;
    const result = previewStairDraw(plan, draw, target);
    if ("error" in result) return { ok: false, error: result.error };
    const { stair, source, changedIncoming } = result;
    if (draw.connection && !source)
      return {
        ok: false,
        error: "Read the plan and use an existing staircase terminal.",
      };
    if (changedIncoming && !allowAdjustIncoming)
      return {
        ok: false,
        error:
          "This extension changes the incoming flight. Choose another target or set allowAdjustIncoming to true.",
      };
    const next = source ? stair : { ...stair, id: newPlanId(plan, "stair") };
    set(commitStair(next, state, source));
    return { ok: true, id: next.id };
  },
  selectStairRun: (selectedStairRun) => set({ selectedStairRun }),
  selectStair: (id, additive) =>
    set((state) => ({
      ...emptySelection(),
      selectedWalls: additive ? state.selectedWalls : new Set(),
      selectedItems: additive ? state.selectedItems : new Set(),
      selectedLabels: additive ? state.selectedLabels : new Set(),
      selectedFixtures: additive ? state.selectedFixtures : new Set(),
      selectedOutlines: additive ? state.selectedOutlines : new Set(),
      selectedCabinets: additive ? state.selectedCabinets : new Set(),
      selectedStairs: new Set(additive ? [...state.selectedStairs, id] : [id]),
    })),
  selectCabinet: (id, additive) =>
    set((state) => ({
      ...emptySelection(),
      selectedWalls: additive ? state.selectedWalls : new Set(),
      selectedItems: additive ? state.selectedItems : new Set(),
      selectedLabels: additive ? state.selectedLabels : new Set(),
      selectedFixtures: additive ? state.selectedFixtures : new Set(),
      selectedOutlines: additive ? state.selectedOutlines : new Set(),
      selectedStairs: additive ? state.selectedStairs : new Set(),
      selectedCabinets: new Set(
        additive ? [...state.selectedCabinets, id] : [id],
      ),
    })),
  addCabinet: (footprint) => {
    const { tool, placeCabinet } = get();
    if (tool === "cabinets") placeCabinet(footprint, true);
  },
  placeCabinet: (footprint, select = false) => {
    const state = get();
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    if (!isValidCabinet(footprint))
      return {
        ok: false,
        error: "Use distinct cabinet endpoints and a positive depth.",
      };
    const run = { ...footprint, id: newPlanId(state.plan, "cabinet") };
    set({
      ...commitCabinets([...(state.plan.cabinets ?? []), run], state),
      ...(select ? { selectedCabinets: new Set([run.id]) } : {}),
    });
    return { ok: true, id: run.id };
  },
  transformCabinet: (original, run) => {
    const state = get();
    const cabinets = state.plan.cabinets;
    if (
      (state.tool !== "select" && state.tool !== "cabinets") ||
      state.liveDragItems ||
      !state.selectedCabinets.has(original.id) ||
      !cabinets?.includes(original) ||
      !isValidCabinet(run)
    )
      return;
    if (
      run.side === original.side &&
      sameOutlinePoint(run.a, original.a) &&
      sameOutlinePoint(run.b, original.b)
    )
      return;
    set(
      commitCabinets(
        cabinets.map((entry) =>
          entry === original ? { ...run, id: original.id } : entry,
        ),
        state,
      ),
    );
  },
  updateCabinet: (id, edit) => {
    const { tool, selectedCabinets, editCabinet } = get();
    if ((tool === "select" || tool === "cabinets") && selectedCabinets.has(id))
      editCabinet(id, edit);
  },
  editCabinet: (id, edit) => {
    const state = get();
    const cabinets = state.plan.cabinets ?? [];
    const run = cabinets.find((entry) => entry.id === id);
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    if (!run)
      return {
        ok: false,
        error: "Call get_plan and use an existing cabinet ID.",
      };
    const next = resizeCabinet(run, edit);
    if (next !== run) {
      set(
        commitCabinets(
          cabinets.map((entry) => (entry === run ? next : entry)),
          state,
        ),
      );
    } else if (
      (edit.length !== undefined && edit.length !== getWallLength(run)) ||
      (edit.depth !== undefined && edit.depth !== run.depth) ||
      (edit.upperCabinets !== undefined &&
        edit.upperCabinets !== run.upperCabinets)
    ) {
      return {
        ok: false,
        error: "Use cabinet dimensions that produce a valid footprint.",
      };
    }
    return { ok: true };
  },
  updateStair: (id, edit) => {
    const { tool, selectedStairs, editStair } = get();
    if (tool === "select" && selectedStairs.has(id)) editStair(id, edit);
  },
  editStair: (id, edit) => {
    const state = get();
    const stair = history.present.stairs?.find((stair) => stair.id === id);
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    if (!stair)
      return {
        ok: false,
        error: "Call get_plan and use an existing staircase ID.",
      };
    const result = previewStairEdit(stair, edit);
    if ("error" in result) return { ok: false, error: result.error };
    if (result.stair !== stair) set(commitStair(result.stair, state, stair));
    return { ok: true };
  },
  addOutlinePoint: (point) => {
    const { tool, outlineDraft } = get();
    const last = outlineDraft.at(-1);
    if (
      tool === "outline" &&
      (!last ||
        (!sameOutlinePoint(last, point) &&
          !sameOutlinePoint(outlineDraft[0], point)))
    ) {
      set({ outlineDraft: [...outlineDraft, point] });
    }
  },
  finishOutline: (closed) => {
    const state = get();
    const { tool, outlineDraft: points } = state;
    if (tool !== "outline" || !points.length) return;
    if (!isValidOutline(points, closed)) {
      if (!closed) set({ outlineDraft: [] });
      return;
    }
    const result = state.addOutline(points, closed);
    if (result.ok) set({ outlineDraft: [] });
  },
  addOutline: (points, closed) => {
    const state = get();
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    if (!isValidOutline(points, closed))
      return {
        ok: false,
        error:
          "Use distinct neighboring points and at least two points for an open outline or three for a closed outline.",
      };
    const plan = history.present;
    const id = newPlanId(plan, "outline");
    set(
      commit(
        {
          ...plan,
          outdoorOutlines: [
            ...(plan.outdoorOutlines ?? []),
            { id, points, closed },
          ],
          meta: { ...plan.meta, updatedAt: new Date().toISOString() },
        },
        state,
      ),
    );
    return { ok: true, id };
  },
  selectOutline: (id, additive) =>
    set((state) => ({
      ...emptySelection(),
      selectedWalls: additive ? state.selectedWalls : new Set(),
      selectedItems: additive ? state.selectedItems : new Set(),
      selectedLabels: additive ? state.selectedLabels : new Set(),
      selectedFixtures: additive ? state.selectedFixtures : new Set(),
      selectedStairs: additive ? state.selectedStairs : new Set(),
      selectedCabinets: additive ? state.selectedCabinets : new Set(),
      selectedOutlines: new Set(
        additive ? [...state.selectedOutlines, id] : [id],
      ),
    })),
  commitOutlinePoints: (outline, points) => {
    const { tool, selectedOutlines, updateOutline } = get();
    if (tool === "select" && selectedOutlines.has(outline.id))
      updateOutline(outline, points);
  },
  updateOutline: (outline, points) => {
    const state = get();
    const plan = history.present;
    if (!plan.outdoorOutlines?.includes(outline))
      return {
        ok: false,
        error: "Call get_plan and use an existing outdoor outline ID.",
      };
    if (
      points.length !== outline.points.length ||
      !isValidOutline(points, outline.closed)
    )
      return {
        ok: false,
        error:
          "Keep the same number of vertices and use distinct neighboring points.",
      };
    if (
      points.every((point, index) =>
        sameOutlinePoint(point, outline.points[index]),
      )
    )
      return { ok: true };
    set(
      commit(
        {
          ...plan,
          outdoorOutlines: plan.outdoorOutlines.map((candidate) =>
            candidate === outline ? { ...outline, points } : candidate,
          ),
          meta: { ...plan.meta, updatedAt: new Date().toISOString() },
        },
        state,
      ),
    );
    return { ok: true };
  },
  setMeasurementSystem: (measurementSystem) => {
    const state = get();
    if (state.plan.meta.measurementSystem === measurementSystem) return;
    const committed = commit(
      {
        ...history.present,
        meta: {
          ...history.present.meta,
          measurementSystem,
          updatedAt: new Date().toISOString(),
        },
      },
      state,
    );
    set({
      ...committed,
      // Keep the in-flight preview and drag snapshots intact. Only metadata is
      // shared with history, so either cancel or release still owns the drag.
      plan: { ...state.plan, meta: committed.plan.meta },
      currentWallThickness: drawingThickness(
        measurementSystem,
        state.wallThicknessPreset,
        state.currentWallThickness,
      ),
    });
  },
  wallThicknessPreset: "standard",
  currentWallThickness: drawingThickness(
    history.present.meta.measurementSystem,
    "standard",
    10,
  ),
  setWallThicknessPreset: (wallThicknessPreset) =>
    set({
      wallThicknessPreset,
      currentWallThickness: drawingThickness(
        get().plan.meta.measurementSystem,
        wallThicknessPreset,
        get().currentWallThickness,
      ),
    }),
  setCurrentWallThickness: (t) => {
    if (!Number.isFinite(t)) return;
    set({
      currentWallThickness: Math.max(MIN_WALL_THICKNESS, t),
      wallThicknessPreset: null,
    });
  },
  ...emptySelection(),
  addWall: ({ a, b, thickness, id }) => {
    const state = get();
    if (state.liveDragItems) {
      return { ok: false, error: "Finish the current drag and try again." };
    }
    const length = getWallLength({ a, b });
    if (!Number.isFinite(length) || length < MIN_WALL_LENGTH) {
      return {
        ok: false,
        error: `Use finite endpoints at least ${MIN_WALL_LENGTH} cm apart.`,
      };
    }
    if (!Number.isFinite(thickness) || thickness < MIN_WALL_THICKNESS) {
      return {
        ok: false,
        error: `Use a finite thickness of at least ${MIN_WALL_THICKNESS} cm.`,
      };
    }
    if (id === "") return { ok: false, error: "Use a non-empty wall ID." };
    if (id !== undefined && planEntityIds(state.plan).has(id))
      return {
        ok: false,
        error: `Wall ID ${JSON.stringify(id)} is already in this plan.`,
      };
    const wallId = id ?? newPlanId(state.plan, "wall");
    const next: Plan = {
      ...state.plan,
      walls: [...state.plan.walls, { id: wallId, a, b, thickness }],
      meta: { ...state.plan.meta, updatedAt: new Date().toISOString() },
    };
    // A drawn wall passing within `thickness / 2` of a selected junction welds
    // that junction onto the new wall's centreline, so the selection has to
    // follow it. Neither switching to the wall tool nor drawing clears a
    // connection-point selection, so this is reachable.
    set(commit(next, state));
    return { ok: true, wallId };
  },
  moveWall: (id, delta, coordinateLimit) => {
    const state = get();
    const { plan, selectedConnectionPoint } = state;
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    const wall = plan.walls.find((wall) => wall.id === id);
    if (!wall)
      return { ok: false, error: "Call get_plan and use an existing wall ID." };
    if (delta.x === 0 && delta.y === 0) return { ok: true };

    const walls = translateSelectedWallsFollowing(
      plan.walls,
      new Set([id]),
      delta.x,
      delta.y,
    );
    const next = {
      ...plan,
      walls,
      meta: { ...plan.meta, updatedAt: new Date().toISOString() },
    };
    const result = prepareCheckedWallCommit(plan, next, coordinateLimit);
    if (!result.ok) return result;
    const heldPoint =
      selectedConnectionPoint &&
      [wall.a, wall.b].some((point) =>
        pointsEqual(point, selectedConnectionPoint),
      )
        ? {
            x: selectedConnectionPoint.x + delta.x,
            y: selectedConnectionPoint.y + delta.y,
          }
        : selectedConnectionPoint;
    set(commit(next, state, heldPoint, { prepared: result.prepared }));
    return { ok: true };
  },
  removeWall: (id, coordinateLimit) => {
    const state = get();
    const { plan } = state;
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    if (!plan.walls.some((wall) => wall.id === id))
      return { ok: false, error: "Call get_plan and use an existing wall ID." };
    const next = {
      ...withoutWalls(plan, new Set([id])),
      meta: { ...plan.meta, updatedAt: new Date().toISOString() },
    };
    const result = prepareCheckedWallCommit(plan, next, coordinateLimit);
    if (!result.ok) return result;
    set(commit(next, state, undefined, { prepared: result.prepared }));
    return { ok: true };
  },
  placeOpening: (host, type, offset, width) => {
    const state = get();
    const { plan } = state;
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    if (!plan.walls.includes(host))
      return {
        ok: false,
        error: "Start the opening again on an existing host wall.",
      };
    if (
      !Number.isFinite(offset) ||
      offset < 0 ||
      !Number.isFinite(width) ||
      width < MIN_OPENING_WIDTH ||
      width > getWallLength(host)
    ) {
      return {
        ok: false,
        error: `Use a nonnegative offset and a width of at least ${MIN_OPENING_WIDTH} cm that fits on the host wall.`,
      };
    }
    const id = newPlanId(plan, type);
    const base = {
      id,
      wallAttach: { wallId: host.id, offset, length: width },
      thickness: host.thickness + OPENING_PAINT_PADDING,
    };
    const item: Item =
      type === "door"
        ? { ...base, type, props: { ...DEFAULT_DOOR_PROPS } }
        : { ...base, type, props: {} };
    const next = {
      ...plan,
      items: [...plan.items, item],
      meta: { ...plan.meta, updatedAt: new Date().toISOString() },
    };
    const result = prepareOpeningCommit(next, id);
    if (!result.ok) return result;
    set(commit(next, state, undefined, { prepared: result.prepared }));
    return { ok: true, openingId: id };
  },
  updateOpening: (id, edit) => {
    const state = get();
    const { plan } = state;
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    const result = resolveOpening(plan, id);
    if (!result.ok) return result;
    const { opening: item } = result;
    if (!isDoor(item) && (edit.hingeEdge || edit.swingSide))
      return {
        ok: false,
        error: "Hinge edge and swing side apply only to doors.",
      };
    const target = resolveOpeningHost(plan, item.wallAttach.wallId);
    if (!target.ok) return target;
    const wallLength = getWallLength(target.host);
    if (
      edit.width !== undefined &&
      (!Number.isFinite(edit.width) ||
        edit.width < MIN_OPENING_WIDTH ||
        wallLength < MIN_OPENING_WIDTH)
    ) {
      return {
        ok: false,
        error: `Use a width of at least ${MIN_OPENING_WIDTH} cm on a host wall that can fit it.`,
      };
    }
    const updated = editOpening(item, edit, wallLength);
    if (updated !== item) {
      const next = {
        ...plan,
        items: plan.items.map((entry) => (entry === item ? updated : entry)),
        meta: { ...plan.meta, updatedAt: new Date().toISOString() },
      };
      const change = prepareOpeningCommit(next, id);
      if (!change.ok) return change;
      set(commit(next, state, undefined, { prepared: change.prepared }));
    }
    return { ok: true };
  },
  removeOpening: (id) => {
    const state = get();
    const { plan } = state;
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    const result = resolveOpening(plan, id);
    if (!result.ok) return result;
    const next = {
      ...plan,
      items: plan.items.filter((item) => item !== result.opening),
      meta: { ...plan.meta, updatedAt: new Date().toISOString() },
    };
    const change = prepareOpeningCommit(next);
    if (!change.ok) return change;
    set(commit(next, state, undefined, { prepared: change.prepared }));
    return { ok: true };
  },
  removePlanObject: (collection, id) => {
    const state = get();
    const { plan } = state;
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    const objects = plan[collection];
    if (!objects?.some((entry) => entry.id === id))
      return {
        ok: false,
        error:
          "Call get_plan and use an existing object ID of the specified type.",
      };
    set({
      ...commit(
        {
          ...plan,
          [collection]: objects.filter((entry) => entry.id !== id),
          meta: { ...plan.meta, updatedAt: new Date().toISOString() },
        },
        state,
      ),
      ...(collection === "labels"
        ? {
            selectedLabels: prunedIds(
              state.selectedLabels,
              (plan.labels ?? []).filter((label) => label.id !== id),
            ),
            labelEditor:
              state.labelEditor?.id === id ? null : state.labelEditor,
          }
        : {}),
    });
    return { ok: true };
  },
  placeFixture: (mount) => {
    const result = get().addFixture(mount, true);
    return "conflict" in result ? result.conflict : undefined;
  },
  addFixture: (placement, select = false) => {
    const state = get();
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    const footprint: FixtureFootprint =
      "type" in placement
        ? fixedToiletSize(placement)
        : { ...placement, type: "sink", depth: SINK_DEPTH };
    const conflict = fixtureConflict(state.plan, footprint);
    if (conflict)
      return { ok: false, error: fixtureConflictMessage(conflict), conflict };
    const fixture: Fixture = {
      ...footprint,
      id: newPlanId(state.plan, "fixture"),
    };
    set({
      ...commitFixtures([...(history.present.fixtures ?? []), fixture], state),
      ...(select
        ? {
            ...emptySelection(),
            selectedFixtures: new Set([fixture.id]),
            tool: "select" as const,
          }
        : {}),
    });
    return { ok: true, id: fixture.id };
  },
  fixtureResizePreview: null,
  setFixtureResizePreview: (fixtureResizePreview) =>
    set({ fixtureResizePreview }),
  updateFixture: (id, edit) => {
    const state = get();
    const plan = history.present;
    const { fixtures } = plan;
    const fixture = fixtures?.find((item) => item.id === id);
    if (state.liveDragItems || !fixtures || !fixture) return;
    const { enclosure } = edit;
    if (enclosure !== undefined && fixture.type !== "shower") return;
    const preview = previewFixtureResize(plan, fixture, edit);
    if (preview?.conflict) return preview.conflict;
    const resized = preview?.fixture ?? fixture;
    const next =
      enclosure !== undefined && enclosure !== Boolean(fixture.enclosure)
        ? { ...resized, enclosure }
        : resized;
    if (next === fixture) return;
    set(
      commitFixtures(
        fixtures.map((item) => (item === fixture ? next : item)),
        state,
      ),
    );
  },
  duplicateFixture: (id) => {
    const state = get();
    const { fixtures, items, meta, walls, cabinets } = history.present;
    const fixture = fixtures?.find((item) => item.id === id);
    if (state.liveDragItems || !fixtures || !fixture) return;
    const paintedWalls = paintedWallPolygons(computeWallGeometry(walls));
    let candidate: Fixture | undefined;
    if ("wallAttach" in fixture) {
      const wall = walls.find(({ id }) => id === fixture.wallAttach.wallId);
      if (!wall) return;
      const wallAttach = findFixtureDuplicateSpan(
        fixture,
        wall,
        fixtures,
        items,
        paintedWalls,
        meta.gridSize,
      );
      if (wallAttach) candidate = { ...fixture, wallAttach };
    } else {
      const { along, outward } = getFixtureGeometry(fixture);
      const cooktops =
        fixture.type === "hob"
          ? fixtures.filter(({ type }) => type === "hob")
          : [];
      const wallsById = new Map(walls.map((wall) => [wall.id, wall]));
      const fits = (copy: FreeFixture) =>
        (copy.type !== "hob" ||
          (fixtureFitsCabinet(copy, cabinets) &&
            !cooktops.some((other) =>
              fixtureFootprintsOverlap(
                copy,
                other,
                fixtureHost(other, wallsById),
              ),
            ))) &&
        !fixtureConflict(state.plan, copy, paintedWalls);
      const preferred = (
        [
          [along, fixture.width],
          [outward, fixture.depth],
        ] as const
      ).flatMap(([axis, size]) =>
        [1, -1].map((sign) => {
          const distance = sign * (size + meta.gridSize);
          return translateFreeFixture(fixture, {
            x: axis.x * distance,
            y: axis.y * distance,
          });
        }),
      );
      candidate =
        preferred.find(fits) ??
        (fixture.type === "hob"
          ? cooktopCopiesAtCabinetEdges(fixture, cabinets).find(fits)
          : undefined);
    }
    if (!candidate) return;
    const copy = { ...candidate, id: newPlanId(state.plan, "fixture") };
    set({
      ...commitFixtures([...fixtures, copy], state),
      ...emptySelection(),
      selectedFixtures: new Set([copy.id]),
    });
  },
  moveFixtureSelection: (moves, labels) => {
    const state = get();
    const plan = history.present;
    const { next, conflict } = moveFixtureSelectionInPlan(plan, moves, labels);
    if (next !== plan) {
      set(
        commit(
          {
            ...next,
            meta: { ...next.meta, updatedAt: new Date().toISOString() },
          },
          state,
        ),
      );
    }
    return conflict;
  },
  setView: (fn) =>
    set(({ view }) => {
      const next = fn(view);
      saveView(next);
      return { view: next };
    }),
  setCanvasSize: (size) =>
    set(({ canvasSize }) =>
      size.width === canvasSize.width && size.height === canvasSize.height
        ? {}
        : { canvasSize: size },
    ),
  fitView: (measureLabel) => {
    const { liveDragItems, cancelLiveDrag } = get();
    if (liveDragItems) cancelLiveDrag();
    const { plan, canvasSize, setView } = get();
    const next = computeFitView(
      getPlanBounds(plan, measureLabel),
      canvasSize,
      FIT_PADDING,
      0,
    );
    // Give Fit its own viewport object even when the transform stays the same.
    setView(() => ({ ...next }));
  },
  setHasCanvasPointer: (hasCanvasPointer) => set({ hasCanvasPointer }),
  setIsPanning: (p) => set({ isPanning: p }),
  selectNone: () => set(emptySelection()),
  selectLabels: (ids, additive) =>
    set((state) => ({
      ...emptySelection(),
      selectedOutlines: additive ? state.selectedOutlines : new Set(),
      selectedStairs: additive ? state.selectedStairs : new Set(),
      selectedCabinets: additive ? state.selectedCabinets : new Set(),
      selectedWalls: additive ? state.selectedWalls : new Set(),
      selectedItems: additive ? state.selectedItems : new Set(),
      selectedFixtures: additive ? state.selectedFixtures : new Set(),
      selectedLabels: new Set(
        additive ? [...state.selectedLabels, ...ids] : ids,
      ),
    })),
  setLabelEditor: (labelEditor) => set({ labelEditor }),
  finishLabelEdit: (text) => {
    const state = get();
    const { labelEditor, liveDragItems } = state;
    if (!labelEditor || liveDragItems) return;
    if (text === undefined || !isPlanLabelText(text)) {
      if (labelEditor.id && text !== undefined && !text.trim())
        state.deleteSelected();
      else set({ labelEditor: null });
      return;
    }
    state.saveLabel(labelEditor.position, text, labelEditor.id);
    set({ labelEditor: null });
  },
  saveLabel: (position, text, id) => {
    const state = get();
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    if (!isPlanLabelText(text))
      return { ok: false, error: "Use nonempty single-line label text." };
    const labels = history.present.labels ?? [];
    if (id === undefined) {
      const id = newPlanId(history.present, "label");
      set(commitLabels([...labels, { id, position, text }], state));
      return { ok: true, id };
    }
    const label = labels.find((label) => label.id === id);
    if (!label)
      return {
        ok: false,
        error: "Call get_plan and use an existing label ID.",
      };
    if (label.text !== text || !sameOutlinePoint(label.position, position)) {
      set(
        commitLabels(
          labels.map((entry) =>
            entry === label ? { ...label, position, text } : entry,
          ),
          state,
        ),
      );
    }
    return { ok: true, id };
  },
  selectRoom: (point) =>
    set({
      ...emptySelection(),
      selectedRoomPoint: point,
    }),
  setSelectedRoomName: (value) => {
    const { selectedRoomPoint, setRoomName } = get();
    if (selectedRoomPoint) setRoomName(selectedRoomPoint, value);
  },
  setRoomName: (point, value) => {
    const state = get();
    if (state.liveDragItems)
      return { ok: false, error: "Finish the current drag and try again." };
    if (isRoomNameTooLong(value))
      return {
        ok: false,
        error: `Use a room name of at most ${MAX_ROOM_NAME_LENGTH} graphemes.`,
      };
    const plan = history.present;
    const rooms = detectRooms(plan.walls);
    const room = findRoomAt(rooms, point);
    if (!room)
      return {
        ok: false,
        error:
          "Use a point inside a detected room. Call get_rooms for an interior point.",
      };

    const roomNames = plan.roomNames ?? [];
    const existing = resolveRoomNames(rooms, roomNames).get(room);
    const name = value.trim() ? value : "";
    if (name === (existing?.name ?? "")) return { ok: true };
    const nextNames = [...roomNames];
    if (existing) {
      const index = roomNames.indexOf(existing);
      if (name) nextNames[index] = { ...existing, name };
      else nextNames.splice(index, 1);
    } else {
      nextNames.push({ anchor: room.labelPoint, name });
    }
    set(
      commit(
        {
          ...plan,
          roomNames: nextNames,
          meta: { ...plan.meta, updatedAt: new Date().toISOString() },
        },
        state,
      ),
    );
    return { ok: true };
  },
  selectWall: (id, additive) =>
    set((s) => {
      const ws = additive ? new Set(s.selectedWalls) : new Set<string>();
      ws.add(id);
      return {
        selectedWalls: ws,
        selectedOutlines: additive ? s.selectedOutlines : new Set(),
        selectedStairs: additive ? s.selectedStairs : new Set(),
        selectedCabinets: additive ? s.selectedCabinets : new Set(),
        selectedItems: additive ? s.selectedItems : new Set(),
        selectedRoomPoint: null,
        selectedLabels: additive ? s.selectedLabels : new Set(),
        selectedFixtures: additive ? s.selectedFixtures : new Set(),
        labelEditor: null,
        selectedConnectionPoint: null,
        selectedConnectionPointEndpoints: [],
      };
    }),
  selectItem: (id, additive) =>
    set((s) => {
      const is = additive ? new Set(s.selectedItems) : new Set<string>();
      is.add(id);
      return {
        selectedItems: is,
        selectedOutlines: additive ? s.selectedOutlines : new Set(),
        selectedStairs: additive ? s.selectedStairs : new Set(),
        selectedCabinets: additive ? s.selectedCabinets : new Set(),
        selectedWalls: additive ? s.selectedWalls : new Set(),
        selectedRoomPoint: null,
        selectedLabels: additive ? s.selectedLabels : new Set(),
        selectedFixtures: additive ? s.selectedFixtures : new Set(),
        labelEditor: null,
        selectedConnectionPoint: null,
        selectedConnectionPointEndpoints: [],
      };
    }),
  selectFixture: (id, additive) =>
    set((state) => ({
      ...emptySelection(),
      selectedOutlines: additive ? state.selectedOutlines : new Set(),
      selectedStairs: additive ? state.selectedStairs : new Set(),
      selectedCabinets: additive ? state.selectedCabinets : new Set(),
      selectedWalls: additive ? state.selectedWalls : new Set(),
      selectedItems: additive ? state.selectedItems : new Set(),
      selectedLabels: additive ? state.selectedLabels : new Set(),
      selectedFixtures: new Set(
        additive ? [...state.selectedFixtures, id] : [id],
      ),
    })),
  selectConnectionPoint: (point) =>
    set((s) => ({
      ...emptySelection(),
      selectedConnectionPoint: point,
      // Snapshot the junction's membership once, at grab time — the live drag
      // and nudge translate exactly this set (see `selectedConnectionPointEndpoints`).
      selectedConnectionPointEndpoints: findConnectedEndpoints(
        s.plan.walls,
        point,
      ),
    })),
  deleteSelected: () => {
    const state = get();
    const {
      selectedWalls,
      selectedItems,
      selectedLabels,
      selectedFixtures,
      selectedOutlines,
      selectedStairs,
      selectedCabinets,
      plan,
    } = state;
    if (
      selectionCount(
        selectedWalls,
        selectedItems,
        selectedLabels,
        selectedFixtures,
        selectedOutlines,
        selectedStairs,
        selectedCabinets,
      ) === 0 ||
      ((selectedLabels.size ||
        selectedFixtures.size ||
        selectedOutlines.size ||
        selectedStairs.size ||
        selectedCabinets.size) &&
        state.liveDragItems)
    )
      return;
    const remaining = withoutWalls(plan, selectedWalls);
    const next: Plan = {
      ...remaining,
      items: withoutIds(remaining.items, selectedItems),
      ...(selectedFixtures.size && remaining.fixtures
        ? {
            fixtures: remaining.fixtures.filter(
              ({ id }) => !selectedFixtures.has(id),
            ),
          }
        : {}),
      ...(selectedLabels.size && plan.labels
        ? {
            labels: plan.labels.filter(
              (label) => !selectedLabels.has(label.id),
            ),
          }
        : {}),
      ...(selectedOutlines.size && plan.outdoorOutlines
        ? {
            outdoorOutlines: plan.outdoorOutlines.filter(
              ({ id }) => !selectedOutlines.has(id),
            ),
          }
        : {}),
      ...(selectedCabinets.size && plan.cabinets
        ? {
            cabinets: plan.cabinets.filter(
              ({ id }) => !selectedCabinets.has(id),
            ),
          }
        : {}),
      ...(selectedStairs.size && plan.stairs
        ? { stairs: plan.stairs.filter(({ id }) => !selectedStairs.has(id)) }
        : {}),
      meta: { ...plan.meta, updatedAt: new Date().toISOString() },
    };
    set({
      ...commit(next, state),
      ...emptySelection(),
    });
  },
  nudgeSelectedWallThickness: (delta) => {
    const state = get();
    const {
      selectedWalls,
      selectedItems,
      selectedLabels,
      selectedFixtures,
      selectedOutlines,
      selectedStairs,
      selectedCabinets,
      plan,
    } = state;
    if (
      !isWallOnlySelection(
        selectedWalls,
        selectedItems,
        selectedLabels,
        selectedFixtures,
        selectedOutlines,
        selectedStairs,
        selectedCabinets,
      )
    )
      return;
    const next: Plan = {
      ...plan,
      walls: plan.walls.map((w) =>
        selectedWalls.has(w.id)
          ? {
              ...w,
              thickness: Math.max(1, Math.round(w.thickness + delta)),
            }
          : w,
      ),
      meta: { ...plan.meta, updatedAt: new Date().toISOString() },
    };
    set(commit(next, state));
  },
  wallLengthEdit: null,
  setWallLengthEdit: (wallLengthEdit) => set({ wallLengthEdit }),
  setSelectedWallLength: (length, anchor) => {
    const state = get();
    const { selectedWalls, plan, selectedConnectionPoint } = state;
    if (selectedWalls.size !== 1) return;
    const [id] = selectedWalls;
    const wall = plan.walls.find((w) => w.id === id);
    if (!wall) return;
    const allocateId = planIdAllocator(planEntityIds(plan));
    const resize = resizeWallInPlan(
      plan.walls,
      mountedObjects(plan),
      wall,
      length,
      () => allocateId("wall"),
      anchor,
    );
    if (!resize || resize === "blocked-junction") return;
    const next: Plan = {
      ...plan,
      walls: resize.walls,
      ...separateMountedObjects(resize.items, plan),
      meta: { ...plan.meta, updatedAt: new Date().toISOString() },
    };
    // A nearby wall can split at an exact touch, but snapping to its
    // centreline must not change the entered length or the wall's angle.
    set(
      commit(next, state, resize.followPoint(selectedConnectionPoint), {
        fixedPoints: [resize.resized.a, resize.resized.b],
      }),
    );
  },
  openingEditError: null,
  setOpeningEditError: (openingEditError) => set({ openingEditError }),
  setSelectedOpeningWidth: (width) => {
    const { selectedItems, updateOpening, setOpeningEditError } = get();
    if (selectedItems.size !== 1) return;
    const [id] = selectedItems;
    const result = updateOpening(id, { width });
    setOpeningEditError(
      result.ok ? null : { message: result.error, openingId: id },
    );
  },
  toggleSelectedDoorHingeEdge: () => {
    const state = get();
    const { plan, liveDragItems, selectedItems } = state;
    if (liveDragItems) return;
    const items = plan.items.map((item) =>
      isDoor(item) && selectedItems.has(item.id)
        ? editOpening(
            item,
            { hingeEdge: item.props?.hingeEdge === "end" ? "start" : "end" },
            0,
          )
        : item,
    );
    if (items.every((item, index) => item === plan.items[index])) return;
    set(
      commit(
        {
          ...plan,
          items,
          meta: { ...plan.meta, updatedAt: new Date().toISOString() },
        },
        state,
      ),
    );
  },
  toggleSelectedDoorSwingSide: () => {
    const state = get();
    const { plan, liveDragItems, selectedItems } = state;
    if (liveDragItems) return;
    const items = plan.items.map((item) =>
      isDoor(item) && selectedItems.has(item.id)
        ? editOpening(
            item,
            {
              swingSide:
                item.props?.swingSide === "inside" ? "outside" : "inside",
            },
            0,
          )
        : item,
    );
    if (items.every((item, index) => item === plan.items[index])) return;
    set(
      commit(
        {
          ...plan,
          items,
          meta: { ...plan.meta, updatedAt: new Date().toISOString() },
        },
        state,
      ),
    );
  },
  themeMode: initialTheme,
  setThemeMode: (m) => {
    localStorage.setItem(THEME_KEY, m);
    applyThemeAttr(m);
    set({ themeMode: m });
  },
  undo: () => {
    if (!history.past.length) return;
    history = undoHistory(history);
    persist();
    // A history jump replaces the preview and ends its live drag.
    // A held connection-point selection has no reliable meaning across a
    // history jump (the coordinate it was grabbed at may no longer be a
    // junction, or may now match an unrelated one), so drop it rather than
    // risk a following nudge dragging the wrong walls.
    set({
      plan: history.present,
      selectedOutlines: prunedIds(
        get().selectedOutlines,
        history.present.outdoorOutlines ?? [],
      ),
      selectedCabinets: prunedIds(
        get().selectedCabinets,
        history.present.cabinets ?? [],
      ),
      selectedStairs: prunedIds(
        get().selectedStairs,
        history.present.stairs ?? [],
      ),
      outlineDraft: [],
      stairDraw: get().stairDraw && {
        ...get().stairDraw!,
        confirmation: undefined,
      },
      currentWallThickness: drawingThickness(
        history.present.meta.measurementSystem,
        get().wallThicknessPreset,
        get().currentWallThickness,
      ),
      selectedConnectionPoint: null,
      selectedLabels: new Set(),
      selectedFixtures: prunedIds(
        get().selectedFixtures,
        history.present.fixtures ?? [],
      ),
      labelEditor: null,
      selectedConnectionPointEndpoints: [],
      liveDragItems: null,
      liveDragConnectionPoint: null,
    });
  },
  redo: () => {
    if (!history.future.length) return;
    history = redoHistory(history);
    persist();
    set({
      plan: history.present,
      selectedOutlines: prunedIds(
        get().selectedOutlines,
        history.present.outdoorOutlines ?? [],
      ),
      selectedCabinets: prunedIds(
        get().selectedCabinets,
        history.present.cabinets ?? [],
      ),
      selectedStairs: prunedIds(
        get().selectedStairs,
        history.present.stairs ?? [],
      ),
      outlineDraft: [],
      stairDraw: get().stairDraw && {
        ...get().stairDraw!,
        confirmation: undefined,
      },
      currentWallThickness: drawingThickness(
        history.present.meta.measurementSystem,
        get().wallThicknessPreset,
        get().currentWallThickness,
      ),
      selectedConnectionPoint: null,
      selectedLabels: new Set(),
      selectedFixtures: prunedIds(
        get().selectedFixtures,
        history.present.fixtures ?? [],
      ),
      labelEditor: null,
      selectedConnectionPointEndpoints: [],
      liveDragItems: null,
      liveDragConnectionPoint: null,
    });
  },
  marquee: null,
  setMarquee: (m) => set({ marquee: m }),
  loadPlan: (p) => {
    // Loading a document starts a fresh undo timeline.
    history = createHistory(p);
    persist();
    set({
      plan: history.present,
      openingEditError: null,
      projectRevision: get().projectRevision + 1,
      selectedOutlines: new Set(),
      selectedStairs: new Set(),
      selectedCabinets: new Set(),
      selectedStairRun: ORIGINAL_STAIR_RUN,
      outlineDraft: [],
      stairDraw: null,
      currentWallThickness: drawingThickness(
        history.present.meta.measurementSystem,
        get().wallThicknessPreset,
        get().currentWallThickness,
      ),
      selectedWalls: new Set(),
      selectedItems: new Set(),
      selectedRoomPoint: null,
      selectedLabels: new Set(),
      selectedFixtures: new Set(),
      labelEditor: null,
      marquee: null,
      // Loading a document ends any in-progress drag; drop its pre-drag snapshot
      // so a stale one can't reconcile the new plan against the old doc's items.
      liveDragItems: null,
      liveDragConnectionPoint: null,
      // A held connection-point selection has no reliable meaning against a
      // freshly loaded plan (wall ids may collide with an unrelated junction
      // in the new doc), so drop it rather than risk a following nudge
      // dragging the wrong walls.
      selectedConnectionPoint: null,
      selectedConnectionPointEndpoints: [],
    });
  },
  translateSelection: (dx, dy) => {
    const state = get();
    if (state.liveDragItems) return;
    const { next, conflict } = translatePlanSelection(state, dx, dy);
    if (next === state.plan) return conflict;
    set(
      commit(
        {
          ...next,
          meta: { ...next.meta, updatedAt: new Date().toISOString() },
        },
        state,
      ),
    );
    return conflict;
  },
  translateSelectionLive: (dx, dy) => {
    const state = get();
    const { plan, liveDragItems, selectedCabinets } = state;
    // Apply each proposal to the grab-time plan so a rejected tick cannot
    // change the origin of the next one.
    const from =
      liveDragItems && selectionUsesDragOrigin(state) ? history.present : plan;
    const { next } = translatePlanSelection({ ...state, plan: from }, dx, dy);
    if (next === plan) return;
    if (next === from) {
      set({ plan: from });
      return;
    }
    if (selectedCabinets.size) {
      // The mixed move already accounts for selected mounts. Reconcile other
      // mounts against the live walls without replacing those selection edits.
      set({
        plan:
          next.walls === from.walls
            ? next
            : {
                ...next,
                ...separateMountedObjects(
                  reconcileItemsToWalls(next.walls, mountedObjects(next)),
                  next,
                ),
              },
      });
      return;
    }
    // Reconcile the pre-drag snapshot (if a gesture is in progress) against the
    // current live walls, so a mid-drag regrow restores removed items and exact
    // pre-drag offsets instead of compounding the previous tick's clamp/remove.
    set({
      plan:
        next.walls === plan.walls
          ? next
          : {
              ...next,
              ...previewMountedFixtures(next.walls, next.fixtures),
              items: reconcileItemsToWalls(
                next.walls,
                liveDragItems ?? plan.items,
              ),
            },
    });
  },
  translateSelectedConnectionPoint: (dx, dy) => {
    const { plan, selectedConnectionPoint, selectedConnectionPointEndpoints } =
      get();
    if (!selectedConnectionPoint) return;
    const next: Plan = {
      ...plan,
      walls: translateEndpoints(
        plan.walls,
        selectedConnectionPointEndpoints,
        dx,
        dy,
      ),
      meta: { ...plan.meta, updatedAt: new Date().toISOString() },
    };
    // The nudge may have landed the point on another junction's coordinate,
    // welding them — commit() re-derives membership from the just-committed
    // plan, so a following nudge moves the whole welded junction instead of
    // silently un-welding it. It tracks the nudged coordinate, not the
    // pre-nudge one.
    set(
      commit(next, get(), {
        x: selectedConnectionPoint.x + dx,
        y: selectedConnectionPoint.y + dy,
      }),
    );
  },
  translateSelectedConnectionPointLive: (dx, dy) => {
    const {
      plan,
      selectedConnectionPoint,
      selectedConnectionPointEndpoints,
      liveDragItems,
    } = get();
    if (!selectedConnectionPoint) return;
    const walls = translateEndpoints(
      plan.walls,
      selectedConnectionPointEndpoints,
      dx,
      dy,
    );
    // Reconcile from the pre-drag snapshot (see translateSelectionLive).
    // Note: the drop-to-merge weld is not a separate step here — it falls out
    // of the data model (two walls are connected iff endpoints share a
    // coordinate), so landing the dragged endpoint on another junction's
    // coordinate at the final commit already welds them; only the live-preview
    // membership is fixed to the grab-time set.
    set({
      plan: {
        ...plan,
        walls,
        ...previewMountedFixtures(walls),
        items: reconcileItemsToWalls(walls, liveDragItems ?? plan.items),
      },
      selectedConnectionPoint: {
        x: selectedConnectionPoint.x + dx,
        y: selectedConnectionPoint.y + dy,
      },
    });
  },
  moveWallEndpointLive: (ref, target) => {
    const { plan, liveDragItems } = get();
    const wall = plan.walls.find((w) => w.id === ref.wallId);
    if (!wall) return;
    const cur = wall[ref.end];
    const dx = target.x - cur.x;
    const dy = target.y - cur.y;
    if (dx === 0 && dy === 0) return;
    // Reject a tick that would collapse the wall onto its other endpoint — the
    // same MIN_WALL_LENGTH guard drawing/resize use. Because targeting is
    // absolute, skipping this tick can't drift: the next tick recomputes the
    // delta from the wall's true current endpoint.
    const movedWall: Wall = { ...wall, [ref.end]: target };
    if (getWallLength(movedWall) < MIN_WALL_LENGTH) return;
    const walls = translateWallEndpoint(plan.walls, ref, dx, dy);
    // Reconcile the pre-drag item snapshot (if a gesture is in progress) against
    // the live walls, so attached openings keep their offsets / a mid-drag
    // regrow restores them (see translateSelectedConnectionPointLive).
    set({
      plan: {
        ...plan,
        walls,
        ...previewMountedFixtures(walls),
        items: reconcileItemsToWalls(walls, liveDragItems ?? plan.items),
      },
    });
  },
  liveDragItems: null,
  liveDragConnectionPoint: null,
  beginLiveDrag: () =>
    set({
      liveDragItems: get().plan.items,
      liveDragConnectionPoint: get().selectedConnectionPoint,
    }),
  endLiveDrag: () =>
    set({ liveDragItems: null, liveDragConnectionPoint: null }),
  // The live preview mutated `plan` without touching history, so the committed
  // present *is* the pre-drag plan — restoring it discards the preview. The
  // junction drag also advanced `selectedConnectionPoint`, so put that back from
  // the snapshot and re-derive its membership from the rolled-back walls, or the
  // selection would point at a coordinate the plan no longer has.
  cancelLiveDrag: () => {
    const { liveDragConnectionPoint } = get();
    set({
      plan: history.present,
      liveDragItems: null,
      liveDragConnectionPoint: null,
      selectedConnectionPoint: liveDragConnectionPoint,
      selectedConnectionPointEndpoints: liveDragConnectionPoint
        ? findConnectedEndpoints(history.present.walls, liveDragConnectionPoint)
        : [],
    });
  },
  commitPlan: () => {
    const { plan } = get();
    const committed = history.present;
    if (plan === committed) {
      get().endLiveDrag();
      return;
    }
    const next: Plan = {
      ...plan,
      // Rebase the original fixture attachments when dropping a wall drag. A
      // live clamp must not hide the span from the split or merge that follows.
      ...(plan.walls !== committed.walls && committed.fixtures
        ? { fixtures: fixturesBeforeWallDrag(plan.fixtures) }
        : {}),
      meta: { ...plan.meta, updatedAt: new Date().toISOString() },
    };
    // The gesture is over: the reconciled live items are now committed, so drop
    // the pre-drag snapshot before the next gesture captures a fresh one.
    // If a connection point is still selected (e.g. the drop welded it onto
    // another junction), commit() re-derives its membership from the
    // just-committed plan — otherwise a subsequent nudge would keep moving only
    // the grab-time set and silently un-weld the junction just created.
    set({
      ...commit(next, get()),
      liveDragItems: null,
      liveDragConnectionPoint: null,
    });
  },
}));

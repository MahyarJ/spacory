import {
  assertNever,
  type Fixture,
  type Outline,
  type PlanLabel,
  type Point,
  type Staircase,
  type Wall,
} from "@app/schema";
import {
  getFixtureLabelSelection,
  type LabelMove,
  selectionCount,
  translateLabelSelection,
} from "@app/selection";
import { useApp } from "@app/store";
import {
  type CanvasPoint,
  computePinchView,
  type PinchAnchor,
} from "@app/viewport";
import { ROOM_NAME_FIELD_ID } from "@features/toolbar/properties/RoomNameOptions";
import {
  getCabinetEndHandles,
  getCabinetFaces,
  getCabinetGeometry,
} from "@geometry/cabinets";
import {
  getConnectionPoints,
  pickAnyWallEndpoint,
  pickWallEndpoint,
  pointsEqual,
  type WallEndpointRef,
} from "@geometry/connectivity";
import {
  dragFixtureMount,
  type FixtureFootprint,
  type FixtureMount,
  type FixtureMoveConflict,
  fixturesHaveDifferentWalls,
  getFixtureConflict,
  getFixtureGeometry,
  hitFixture,
  MIN_SINK_TARGET_PX,
  moveFixtureGroup,
  nearestFixtureCenter,
  pickFixtureMount,
  SINK_DEPTH,
  SINK_WIDTH,
  slideFixtureGroup,
} from "@geometry/fixtures";
import { hitConnectionPoint, hitItem, hitWall } from "@geometry/hit";
import {
  computeWallGeometry,
  paintedWallPolygons,
  polygonToPoints,
} from "@geometry/junction";
import {
  MIN_OPENING_WIDTH,
  openingPlacementFromOffsets,
} from "@geometry/opening";
import {
  isValidOutline,
  nearestOutlineStroke,
  OUTLINE_STROKE_WIDTH,
  OUTLINE_VERTEX_RADIUS_PX,
  outlineIntersectsRect,
  pickOutlineVertex,
  sameOutlinePoint,
} from "@geometry/outlines";
import { planLabelRect } from "@geometry/planLabels";
import { pointInPolygon } from "@geometry/polygon";
import {
  pointInRect,
  rectFrom,
  rectsIntersect,
  segmentIntersectsRect,
} from "@geometry/rect";
import { layoutRoomLabels } from "@geometry/roomLabels";
import {
  detectRooms,
  findRoomAt,
  type Room,
  resolveRoomNames,
} from "@geometry/rooms";
import { applyInverseViewTransform, snapToGrid } from "@geometry/snap";
import {
  pickStairDrawStart,
  previewStairDraw,
  previewStairEdit,
  type StairHandleRef,
  sameStairPoint,
  stairHandles,
} from "@geometry/stairEdits";
import {
  getStairRun,
  hitStair,
  stairHandleRadius,
  stairIntersectsRect,
} from "@geometry/stairs";
import {
  findNearestWall,
  getPointOnWall,
  getWallAngle,
  getWallLength,
  MIN_WALL_LENGTH,
} from "@geometry/wall";
import { wallDimensions } from "@geometry/wallDimensions";
import { createPlanLabelMeasurer } from "@ui/planLabelMeasurer";
import { createRoomLabelMeasurer } from "@ui/roomLabelMeasurer";
import clsx from "clsx";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { uid } from "../../util/uid";
import { CabinetHandles, CabinetsLayer } from "./CabinetsLayer";
import {
  CONNECTION_POINT_RADIUS,
  ConnectionPointsLayer,
  connectionPointStrokeWidth,
} from "./ConnectionPointsLayer";
import { DimensionsLayer } from "./DimensionsLayer";
import { FixturesLayer, SinkPreview } from "./FixturesLayer";
import styles from "./FloorPlan.module.css";
import { GridLayer } from "./GridLayer";
import { InlineLabelEditor } from "./InlineLabelEditor";
import { ItemsLayer } from "./ItemsLayer";
import { MarqueeLayer } from "./MarqueeLayer";
import { OutlinePointHandles, OutlinesLayer } from "./OutlinesLayer";
import { PlanLabelsLayer } from "./PlanLabelsLayer";
import { RoomFocusLayer } from "./RoomFocusLayer";
import { RoomsLayer } from "./RoomsLayer";
import { SelectionLayer } from "./SelectionLayer";
import {
  StairContinuationHandles,
  StairDrawMarkers,
  StairEndpointHandles,
  StairSymbol,
  StairsLayer,
} from "./StairsLayer";
import { useCabinetGesture } from "./useCabinetGesture";
import { useCanvasWheel } from "./useCanvasWheel";
import {
  WALL_ENDPOINT_RADIUS,
  WALL_ENDPOINT_STROKE,
  WallEndpointsLayer,
} from "./WallEndpointsLayer";
import { WallResizePreview } from "./WallResizePreview";
import { WallsLayer } from "./WallsLayer";

type Opening = {
  type: "window" | "door";
  wallId: string;
  startOffset: number;
  currentOffset: number;
  thickness: number;
};

type FixtureDrag =
  | { kind: "sinks"; grabbed: Fixture; group: Fixture[] }
  | {
      kind: "mixed";
      selection: NonNullable<ReturnType<typeof getFixtureLabelSelection>>;
      grabbed: Fixture;
      mountGrab?: Point;
      labelOnTap?: string;
    };

type FixtureProposal = {
  placement: FixtureMount | null;
  moved: Fixture[];
  labels?: LabelMove;
  conflict?: FixtureMoveConflict;
};

type OutlinePress = { pointerId: number; client: Point } & (
  | { draft: Point[] }
  | {
      outline: Outline;
      index: number;
      grabWorld: Point;
      snap: boolean;
    }
);

type StairPress = { pointerId: number; client: Point } & (
  | {
      kind: "draw";
      start: Point;
      continuing: boolean;
      shortDragDistance: number;
    }
  | {
      kind: "endpoint";
      stair: Staircase;
      handle: StairHandleRef;
      point: Point;
      grabWorld: Point;
      snap: boolean;
    }
);

function outlineHitTolerance(pointerType: string, scale: number) {
  return (pointerType === "touch" ? 14 : 8) / scale;
}

const TAP_THRESHOLD = 5; // CSS pixels, regardless of zoom
// A snapped stair drag at low zoom can travel less than the usual tap threshold.
const MIN_STAIR_DRAG_DISTANCE = 3; // CSS pixels

function stairPressTravel(
  press: StairPress,
  { clientX, clientY }: React.PointerEvent<SVGSVGElement>,
) {
  return Math.hypot(clientX - press.client.x, clientY - press.client.y);
}

export function FloorPlan() {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const labelDraftLayer = useRef<SVGGElement>(null);
  const addWall = useApp((s) => s.addWall);
  const addItem = useApp((s) => s.addItem);
  const plan = useApp((s) => s.plan);
  const wallsById = useMemo(
    () => new Map(plan.walls.map((wall) => [wall.id, wall])),
    [plan.walls],
  );
  const tool = useApp((s) => s.tool);
  const view = useApp((s) => s.view);
  const setView = useApp((s) => s.setView);
  const isPanning = useApp((s) => s.isPanning);
  const setIsPanning = useApp((s) => s.setIsPanning);
  const [spacePressed, setSpacePressed] = useState(false);
  const usedSpaceToPan = useRef(false);
  const selectedWalls = useApp((s) => s.selectedWalls);
  const selectedItems = useApp((s) => s.selectedItems);
  const selectWall = useApp((s) => s.selectWall);
  const selectItem = useApp((s) => s.selectItem);
  const selectConnectionPoint = useApp((s) => s.selectConnectionPoint);
  const selectNone = useApp((s) => s.selectNone);
  const selectRoom = useApp((s) => s.selectRoom);
  const selectedRoomPoint = useApp((s) => s.selectedRoomPoint);
  const selectedLabels = useApp((s) => s.selectedLabels);
  const selectedFixtures = useApp((s) => s.selectedFixtures);
  const fixtureResizePreview = useApp((s) => s.fixtureResizePreview);
  const selectFixture = useApp((s) => s.selectFixture);
  const labelEditor = useApp((s) => s.labelEditor);
  const selectLabels = useApp((s) => s.selectLabels);
  const setLabelEditor = useApp((s) => s.setLabelEditor);
  const marquee = useApp((s) => s.marquee);
  const setMarquee = useApp((s) => s.setMarquee);
  const canvasSize = useApp((s) => s.canvasSize);
  const hasLiveDrag = useApp((s) => s.liveDragItems !== null);

  const rooms = useMemo(() => detectRooms(plan.walls), [plan.walls]);
  const measurementSystem = plan.meta.measurementSystem;
  const wallGeometry = useMemo(
    () => computeWallGeometry(plan.walls),
    [plan.walls],
  );
  const cabinetFaces = useMemo(
    () => getCabinetFaces(plan.walls, wallGeometry),
    [plan.walls, wallGeometry],
  );
  const cabinets = useCabinetGesture(cabinetFaces, view.scale, TAP_THRESHOLD);
  const cancelCabinetGesture = cabinets.cancel;
  const interruptCabinetGesture = cabinets.interrupt;
  const paintedWalls = useMemo(
    () => paintedWallPolygons(wallGeometry),
    [wallGeometry],
  );
  const roomNames = useMemo(
    () => resolveRoomNames(rooms, plan.roomNames),
    [rooms, plan.roomNames],
  );
  const measureRoomText = useMemo(createRoomLabelMeasurer, []);
  const dimensions = useMemo(
    () => wallDimensions(plan.walls, measurementSystem, view.scale),
    [plan.walls, measurementSystem, view.scale],
  );
  const roomAnnotations = useMemo(
    () =>
      layoutRoomLabels({
        rooms,
        names: roomNames,
        walls: plan.walls,
        items: plan.items,
        system: measurementSystem,
        paintedWalls,
        dimensions,
        dimensionScale: view.scale,
        measure: measureRoomText,
      }),
    [
      rooms,
      roomNames,
      plan.walls,
      plan.items,
      measurementSystem,
      paintedWalls,
      dimensions,
      view.scale,
      measureRoomText,
    ],
  );
  const selectedRoom = selectedRoomPoint
    ? findRoomAt(rooms, selectedRoomPoint)
    : undefined;
  const [focusedRoomOutline, setFocusedRoomOutline] = useState<string | null>(
    null,
  );
  const roomTap = useRef(false);
  const fixturePress = useRef<{
    pointerId: number;
    start: Point;
    drag?: FixtureDrag;
  } | null>(null);
  const [fixturePointer, setFixturePointer] = useState<CanvasPoint | null>(
    null,
  );
  const labelPress = useRef<{
    pointerId: number;
    start: Point;
    label?: PlanLabel;
    editOnTap?: boolean;
    additive?: boolean;
  } | null>(null);
  const measureLabel = useMemo(createPlanLabelMeasurer, []);
  const labelFrames = useMemo(
    () =>
      plan.labels?.map((label) => ({
        label,
        rect: planLabelRect(label, measureLabel),
      })) ?? [],
    [plan.labels, measureLabel],
  );
  const editingLabel = labelEditor?.id
    ? plan.labels?.find((label) => label.id === labelEditor.id)
    : undefined;
  const activateRoom = (room: Room) => {
    if (room !== selectedRoom) {
      // Mount the selected room's properties before moving keyboard focus.
      flushSync(() => selectRoom(room.labelPoint));
    }
    document.getElementById(ROOM_NAME_FIELD_ID)?.focus();
  };

  const outlineDraft = useApp((s) => s.outlineDraft);
  const canCloseOutlineDraft = useMemo(
    () => isValidOutline(outlineDraft, true),
    [outlineDraft],
  );
  const selectedOutlines = useApp((s) => s.selectedOutlines);
  const selectedStairs = useApp((s) => s.selectedStairs);
  const selectedCabinets = useApp((s) => s.selectedCabinets);
  const selectCabinet = useApp((s) => s.selectCabinet);
  const onlyOneSelected =
    tool === "select" &&
    selectionCount(
      selectedWalls,
      selectedItems,
      selectedLabels,
      selectedFixtures,
      selectedOutlines,
      selectedStairs,
      selectedCabinets,
    ) === 1;
  const selectedOutline =
    onlyOneSelected && selectedOutlines.size === 1
      ? plan.outdoorOutlines?.find(({ id }) => selectedOutlines.has(id))
      : undefined;
  const selectedStair =
    onlyOneSelected && selectedStairs.size === 1
      ? plan.stairs?.find(({ id }) => selectedStairs.has(id))
      : undefined;
  const selectedCabinet =
    (onlyOneSelected || tool === "cabinets") && selectedCabinets.size === 1
      ? plan.cabinets?.find(({ id }) => selectedCabinets.has(id))
      : undefined;
  const stairPressRef = useRef<StairPress | null>(null);
  const stairDraw = useApp((s) => s.stairDraw);
  const selectedStairRun = useApp((s) => s.selectedStairRun);
  const setStairDraw = useApp((s) => s.setStairDraw);
  const [stairDrag, setStairDrag] =
    useState<ReturnType<typeof previewStairEdit>>();
  const stairPreview =
    stairDrag && "stair" in stairDrag ? stairDrag.stair : undefined;
  const clearStairPress = useCallback(() => {
    stairPressRef.current = null;
    setStairDrag(undefined);
  }, []);
  const clearStairGesture = useCallback(() => {
    clearStairPress();
    setStairDraw(null);
  }, [clearStairPress, setStairDraw]);
  const outlinePressRef = useRef<OutlinePress | null>(null);
  const [outlinePreview, setOutlinePreview] = useState<Outline>();
  const editedOutline =
    outlinePressRef.current &&
    "outline" in outlinePressRef.current &&
    outlinePressRef.current.outline === selectedOutline
      ? outlinePreview
      : undefined;

  const [drawingWall, setDrawingWall] = useState<Point | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const clearOutlinePress = useCallback(() => {
    outlinePressRef.current = null;
    setOutlinePreview(undefined);
  }, []);
  const [outlineCursor, setOutlineCursor] = useState<Point | null>(null);
  const [opening, setOpening] = useState<Opening | null>(null);
  const [dragging, setDragging] = useState<boolean>(false);
  const selectionDrag = useRef<{
    start: Point;
    applied: Point;
    snap: boolean;
    threshold: number;
    usesTotalDisplacement: boolean;
  } | null>(null);
  const cancelDrawnSelectionDrag = useCallback(() => {
    if (!selectionDrag.current?.usesTotalDisplacement) return;
    selectionDrag.current = null;
    const state = useApp.getState();
    if (state.liveDragItems) state.cancelLiveDrag();
  }, []);
  const [movingPoint, setMovingPoint] = useState<null | {
    start: Point; // pointer position where drag began
    last: Point; // last applied pointer position
    snap: boolean; // snap-to-grid on this drag
  }>(null);
  // Dragging a single wall's endpoint (detach-from-junction). Driven by an
  // absolute target each tick (see moveWallEndpointLive), so we only need the
  // grab-time anchors, not an accumulated `last`.
  const [movingEndpoint, setMovingEndpoint] = useState<null | {
    ref: WallEndpointRef;
    startCoord: Point; // the endpoint's coordinate at grab time
    grabWorld: Point; // pointer world position at grab time
    snap: boolean; // snap-to-grid on this drag
  }>(null);

  // Every contact currently down on the canvas, in canvas-local pixels, keyed by
  // pointerId. Touch means several at once, so we track them instead of assuming
  // a single pointer. Refs, not state: the pointer handlers read and write these
  // on every move and must never be a render behind.
  const pointers = useRef(new Map<number, CanvasPoint>());
  // A native click can also arrive without a pointer gesture. Remember when
  // the pointer handlers already handled the activation so a click runs once.
  const cabinetPointerHandled = useRef<
    | {
        clientX: number;
        clientY: number;
        timeStamp: number;
      }
    | true
  >();
  const panPointer = useRef<number | null>(null);
  useCanvasWheel(svgRef, pointers);
  // The live two-finger gesture: which contacts drive it, and the anchor its
  // pan/zoom is derived from.
  const pinch = useRef<{ ids: [number, number]; anchor: PinchAnchor } | null>(
    null,
  );
  // Set the moment a gesture becomes multi-touch, cleared when the last finger
  // lifts. Keeps a leftover finger from resuming the tool gesture that the
  // second finger abandoned.
  const multiTouch = useRef(false);

  // Tool and viewport changes invalidate the press's world-space origin, even
  // if Fit or a toolbar zoom happens before the pointer moves again.
  useEffect(
    () =>
      useApp.subscribe((state, previous) => {
        const viewportChanged = state.view !== previous.view;
        if (viewportChanged && state.tool === "stairs")
          state.pointStairDraw(undefined);
        if (
          viewportChanged ||
          state.tool !== previous.tool ||
          state.outlineDraft !== previous.outlineDraft ||
          state.selectedOutlines !== previous.selectedOutlines ||
          state.selectedStairs !== previous.selectedStairs ||
          state.selectedCabinets !== previous.selectedCabinets
        ) {
          if (outlinePressRef.current) clearOutlinePress();
          cancelDrawnSelectionDrag();
          if (state.tool === "outline" || previous.tool === "outline")
            setOutlineCursor(null);
        }
        if (
          state.tool !== previous.tool ||
          state.selectedStairs !== previous.selectedStairs ||
          (state.stairDraw === null && previous.stairDraw !== null) ||
          (state.plan.stairs !== previous.plan.stairs &&
            stairPressRef.current?.kind === "draw") ||
          (stairPressRef.current?.kind === "endpoint" &&
            (viewportChanged || state.plan.stairs !== previous.plan.stairs))
        )
          clearStairPress();
      }),
    [cancelDrawnSelectionDrag, clearOutlinePress, clearStairPress],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: Clear the preview when the active tool changes.
  useEffect(() => {
    setFixturePointer(null);
  }, [tool]);

  useEffect(() => {
    const resize = () => {
      const el = svgRef.current;
      if (!el) return;
      useApp.getState().setCanvasSize({
        width: el.clientWidth,
        height: el.clientHeight,
      });
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  useEffect(() => {
    const del = useApp.getState().deleteSelected;
    const nudge = useApp.getState().nudgeSelectedWallThickness;
    const toggleHinge = useApp.getState().toggleSelectedDoorHingeEdge;
    const toggleSwing = useApp.getState().toggleSelectedDoorSwingSide;

    const nudgeSelection = (dx: number, dy: number) => {
      const state = useApp.getState();
      if (state.selectedConnectionPoint) {
        state.translateSelectedConnectionPoint(dx, dy);
      } else {
        state.translateSelection(dx, dy);
      }
    };

    const onKey = (e: KeyboardEvent) => {
      // A disabled dialog button can leave keyboard focus on the document.
      // Keep canvas shortcuts suspended for the entire modal session.
      if (document.querySelector("dialog[open]")) return;

      // Don't hijack keys while typing into a form field.
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      ) {
        return;
      }

      // Platform-aware undo/redo. Treat Cmd (macOS) or Ctrl (Win/Linux) as the
      // trigger modifier. Any other modifier+key combo returns early so the
      // single-letter cases below (h, s, [, ], arrows) don't fire while a
      // modifier is held (e.g. Cmd+S must not toggle a door swing).
      if (e.metaKey || e.ctrlKey) {
        const key = e.key.toLowerCase();
        if (key === "z") {
          if (e.shiftKey) {
            useApp.getState().redo();
          } else {
            useApp.getState().undo();
          }
          e.preventDefault();
        } else if (key === "y") {
          useApp.getState().redo();
          e.preventDefault();
        }
        return;
      }

      if (e.code === "Space" || e.key === " ") {
        if (e.altKey || e.defaultPrevented) return;
        // Arm a possible canvas drag while leaving keyboard activation available.
        setSpacePressed(true);
        if (
          !(
            target instanceof Element &&
            target.matches(
              'button:focus-visible, a[href]:focus-visible, [role="button"]:focus-visible',
            )
          )
        )
          e.preventDefault();
        return;
      }

      // Read grid size lazily so it stays current if the plan changes.
      const grid = useApp.getState().plan.meta.gridSize;
      const base = e.shiftKey ? 10 : 1;
      const step = e.altKey ? 1 : grid; // Alt = raw 1 unit, else snap to grid

      switch (e.key.toLowerCase()) {
        case "escape":
          if (
            useApp.getState().selectedOutlines.size ||
            useApp.getState().selectedStairs.size ||
            useApp.getState().selectedCabinets.size ||
            useApp.getState().selectedRoomPoint ||
            useApp.getState().selectedLabels.size ||
            useApp.getState().selectedFixtures.size ||
            useApp.getState().labelEditor
          )
            useApp.getState().selectNone();
          if (
            (selectionDrag.current || fixturePress.current?.drag) &&
            useApp.getState().liveDragItems
          )
            useApp.getState().cancelLiveDrag();
          useApp.getState().finishOutline(false);
          clearOutlinePress();
          clearStairGesture();
          cancelCabinetGesture();
          setOutlineCursor(null);
          labelPress.current = null;
          fixturePress.current = null;
          setFixturePointer(null);
          selectionDrag.current = null;
          setDrawingWall(null);
          setOpening(null);
          setDragging(false);
          setMovingPoint(null);
          setMovingEndpoint(null);
          break;
        case "delete":
        case "backspace":
          del();
          break;
        case "[":
          nudge(-1);
          break;
        case "]":
          nudge(+1);
          break;
        case "h":
          toggleHinge();
          break;
        case "s":
          toggleSwing();
          break;
        case "arrowup":
          nudgeSelection(0, -base * step);
          break;
        case "arrowdown":
          nudgeSelection(0, base * step);
          break;
        case "arrowleft":
          nudgeSelection(-base * step, 0);
          break;
        case "arrowright":
          nudgeSelection(base * step, 0);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    const releaseSpace = () => {
      usedSpaceToPan.current = false;
      setSpacePressed(false);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space" && e.key !== " ") return;
      if (usedSpaceToPan.current) e.preventDefault();
      releaseSpace();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp, true);
    const onBlur = () => {
      releaseSpace();
      const state = useApp.getState();
      const hadCabinetPress = interruptCabinetGesture();
      if (hadCabinetPress) cabinetPointerHandled.current = true;
      if (
        state.tool === "stairs" ||
        stairPressRef.current?.kind === "endpoint" ||
        state.tool === "cabinets" ||
        hadCabinetPress
      ) {
        const surface = svgRef.current;
        const activePointers = [...pointers.current.keys()];
        pointers.current.clear();
        pinch.current = null;
        multiTouch.current = false;
        panPointer.current = null;
        if (state.isPanning) state.setIsPanning(false);
        for (const id of activePointers) {
          if (surface?.hasPointerCapture(id)) surface.releasePointerCapture(id);
        }
      }
      cancelDrawnSelectionDrag();
      clearOutlinePress();
      clearStairPress();
      if (state.stairDraw?.target)
        state.setStairDraw({
          ...state.stairDraw,
          target: undefined,
          confirmation: undefined,
        });
      setOutlineCursor(null);
    };
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [
    cancelCabinetGesture,
    cancelDrawnSelectionDrag,
    clearOutlinePress,
    clearStairGesture,
    clearStairPress,
    interruptCabinetGesture,
  ]);

  const toWorld = (clientX: number, clientY: number) => {
    return applyInverseViewTransform(
      clientX,
      clientY,
      svgRef.current!,
      view.panX,
      view.panY,
      view.scale,
    );
  };

  // Pointer position in canvas-local pixels — the space `panX`/`panY` and the
  // pinch math work in (see computePinchView).
  const toCanvas = (clientX: number, clientY: number): CanvasPoint => {
    const rect = svgRef.current!.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  // (Re-)anchor the two-finger gesture on the first two contacts at their
  // current positions and the current viewport. Re-anchoring instead of keeping
  // the original anchor is what stops the view jumping when the driving pair
  // changes (a third finger lands, or one of the two lifts while others remain).
  const anchorPinch = () => {
    const [first, second] = [...pointers.current.entries()];
    if (!first || !second) {
      pinch.current = null;
      return;
    }
    pinch.current = {
      ids: [first[0], second[0]],
      anchor: { a: first[1], b: second[1], view: useApp.getState().view },
    };
  };

  // Abandon whatever tool gesture is in flight without committing anything:
  // drop the drafts and roll back a live drag's preview. Shared by
  // `pointercancel` (the browser took the gesture away) and by the second finger
  // landing, which turns the gesture into a pan/pinch. The live-drag check reads
  // the store rather than React state so it holds even when two contacts arrive
  // before a re-render.
  const abortGesture = () => {
    if (useApp.getState().liveDragItems) useApp.getState().cancelLiveDrag();
    roomTap.current = false;
    clearOutlinePress();
    clearStairGesture();
    cancelCabinetGesture();
    setOutlineCursor(null);
    labelPress.current = null;
    fixturePress.current = null;
    setFixturePointer(null);
    selectionDrag.current = null;
    setMovingPoint(null);
    setMovingEndpoint(null);
    setDrawingWall(null);
    setOpening(null);
    setDragging(false);
    setMarquee(null);
    panPointer.current = null;
    setIsPanning(false);
  };

  const startSelectionDrag = (world: Point, snap: boolean, threshold = 0) => {
    const state = useApp.getState();
    selectionDrag.current = {
      start: world,
      applied: { x: 0, y: 0 },
      snap,
      threshold,
      usesTotalDisplacement:
        state.selectedOutlines.size > 0 ||
        state.selectedStairs.size > 0 ||
        state.selectedCabinets.size > 0,
    };
    state.beginLiveDrag();
  };

  const moveSelectionDrag = (world: Point) => {
    const drag = selectionDrag.current;
    const state = useApp.getState();
    if (!drag || !state.liveDragItems) return;
    const delta = {
      x: world.x - drag.start.x,
      y: world.y - drag.start.y,
    };
    const target =
      Math.hypot(delta.x, delta.y) * view.scale <= drag.threshold
        ? { x: 0, y: 0 }
        : drag.snap
          ? snapToGrid(delta, plan.meta.gridSize)
          : delta;
    if (sameOutlinePoint(target, drag.applied)) return;
    state.translateSelectionLive(
      drag.usesTotalDisplacement ? target.x : target.x - drag.applied.x,
      drag.usesTotalDisplacement ? target.y : target.y - drag.applied.y,
    );
    drag.applied = target;
  };

  const finishSelectionDrag = () => {
    const drag = selectionDrag.current;
    selectionDrag.current = null;
    const state = useApp.getState();
    if (!drag || !state.liveDragItems) return false;
    if (
      state.tool !== "select" ||
      (drag.applied.x === 0 && drag.applied.y === 0)
    )
      state.cancelLiveDrag();
    else if (state.selectedCabinets.size) {
      state.cancelLiveDrag();
      state.translateSelection(drag.applied.x, drag.applied.y);
    } else state.commitPlan();
    return true;
  };

  const fixtureProposalAt = (world: Point): FixtureProposal | null => {
    const minTargetSize = MIN_SINK_TARGET_PX / view.scale;
    const press = fixturePress.current;
    if (tool === "sink") {
      const mount = pickFixtureMount(
        world,
        plan.walls,
        SINK_WIDTH,
        SINK_DEPTH,
        minTargetSize,
      );
      return mount && { placement: mount, moved: [] };
    }
    if (
      tool !== "select" ||
      !press?.drag ||
      !hasLiveDrag ||
      Math.hypot(world.x - press.start.x, world.y - press.start.y) *
        view.scale <=
        TAP_THRESHOLD
    )
      return null;
    const drag = press.drag;
    const group = drag.kind === "mixed" ? drag.selection.fixtures : drag.group;
    const travel = { x: world.x - press.start.x, y: world.y - press.start.y };
    const labelGrab = drag.kind === "mixed" ? drag.mountGrab : undefined;
    const targetPoint = labelGrab
      ? { x: labelGrab.x + travel.x, y: labelGrab.y + travel.y }
      : world;
    const differentWalls = fixturesHaveDifferentWalls(group);
    const target = dragFixtureMount(
      targetPoint,
      labelGrab ?? press.start,
      drag.grabbed,
      plan.walls,
      minTargetSize,
    );
    const targetWallId = target?.wallAttach.wallId;
    const hasWallTarget =
      targetWallId !== undefined &&
      (!differentWalls ||
        group.some(({ wallAttach }) => wallAttach.wallId === targetWallId));
    const mount = differentWalls ? null : target;
    const changesFace =
      mount &&
      (mount.wallAttach.wallId !== drag.grabbed.wallAttach.wallId ||
        mount.side !== drag.grabbed.side);
    if (mount && (drag.kind === "sinks" || changesFace)) {
      const move = moveFixtureGroup(group, drag.grabbed, mount, wallsById);
      return (
        move && {
          placement: null,
          moved: move.moved,
          labels:
            drag.kind === "mixed"
              ? { ids: drag.selection.labelIds, movePoint: move.movePoint }
              : undefined,
        }
      );
    }
    const { moved, delta, conflict } = slideFixtureGroup(
      group,
      travel,
      wallsById,
      { clampToWallSpans: !hasWallTarget },
    );
    return {
      placement: null,
      moved,
      labels:
        drag.kind === "mixed"
          ? translateLabelSelection(drag.selection.labelIds, delta)
          : undefined,
      conflict,
    };
  };

  // Build and commit an opening item from a resolved offset/length. Shared by
  // both creation gestures (click-click and drag) so they produce identical
  // items given the same placement.
  const commitOpening = (o: Opening, offset: number, length: number) => {
    switch (o.type) {
      case "window":
        addItem({
          id: uid(o.type),
          type: o.type,
          wallAttach: { wallId: o.wallId, offset, length },
          thickness: o.thickness,
          props: {},
        });
        break;
      case "door":
        addItem({
          id: uid(o.type),
          type: o.type,
          wallAttach: { wallId: o.wallId, offset, length },
          thickness: o.thickness,
          props: { hingeEdge: "start", swingSide: "outside" },
        });
        break;
      default:
        assertNever(o as never); // TS forces to handle new kinds later
    }
  };

  // Arm a single-wall-endpoint drag (detach). Shared by the select-first
  // handle grab and the Cmd/Ctrl accelerator so both produce the same gesture.
  const beginEndpointDrag = (
    ref: WallEndpointRef,
    startCoord: Point,
    grabWorld: Point,
    snap: boolean,
  ) => {
    setMovingEndpoint({ ref, startCoord, grabWorld, snap });
    useApp.getState().beginLiveDrag();
  };

  const outlineDragPoints = (
    press: Extract<OutlinePress, { outline: Outline }>,
    event: React.PointerEvent<SVGSVGElement>,
  ) => {
    if (
      Math.hypot(
        event.clientX - press.client.x,
        event.clientY - press.client.y,
      ) <= TAP_THRESHOLD
    )
      return;
    const world = toWorld(event.clientX, event.clientY);
    const delta = {
      x: world.x - press.grabWorld.x,
      y: world.y - press.grabWorld.y,
    };
    const point = press.outline.points[press.index];
    const target = { x: point.x + delta.x, y: point.y + delta.y };
    const nextPoint = press.snap
      ? snapToGrid(target, plan.meta.gridSize)
      : target;
    if (sameOutlinePoint(point, nextPoint)) return;
    return press.outline.points.with(press.index, nextPoint);
  };

  const moveStairEndpoint = (
    press: Extract<StairPress, { kind: "endpoint" }>,
    event: React.PointerEvent<SVGSVGElement>,
  ) => {
    if (
      Math.hypot(
        event.clientX - press.client.x,
        event.clientY - press.client.y,
      ) <= TAP_THRESHOLD
    )
      return;
    const world = toWorld(event.clientX, event.clientY);
    const endpoint = press.point;
    const target = {
      x: endpoint.x + (world.x - press.grabWorld.x),
      y: endpoint.y + (world.y - press.grabWorld.y),
    };
    return {
      kind: "handle",
      ref: press.handle,
      target: press.snap ? snapToGrid(target, plan.meta.gridSize) : target,
    } as const;
  };

  const onPointerDown: React.PointerEventHandler<SVGSVGElement> = (e) => {
    if (!svgRef.current) return;
    cabinetPointerHandled.current = undefined;
    // macOS trackpad taps can report a primary down without a pressed button.
    // Treat that as a click without waiting for capture or a matching up.
    if (
      tool === "cabinets" &&
      e.pointerType === "mouse" &&
      e.button === 0 &&
      e.buttons === 0 &&
      !spacePressed &&
      !pointers.current.size
    ) {
      const { clientX, clientY, timeStamp } = e;
      cabinetPointerHandled.current = { clientX, clientY, timeStamp };
      cabinets.click(toWorld(clientX, clientY));
      return;
    }
    // Capture on the <svg> itself (currentTarget), not e.target — a clicked
    // child (e.g. a wall <polygon>) can re-render mid-drag and drop the capture.
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, toCanvas(e.clientX, e.clientY));

    // Two or more contacts means pan/pinch, whatever the tool is — so you never
    // have to switch to the Pan tool to move around. The one-finger gesture the
    // first contact started is abandoned rather than committed as a garbage edit.
    if (pointers.current.size >= 2) {
      if (!multiTouch.current) {
        multiTouch.current = true;
        abortGesture();
      }
      anchorPinch();
      return;
    }

    if (
      e.button === 2 ||
      (e.button === 0 && (tool === "pan" || spacePressed))
    ) {
      if (e.button === 0 && spacePressed) usedSpaceToPan.current = true;
      setFixturePointer(null);
      setOutlineCursor(null);
      panPointer.current = e.pointerId;
      setIsPanning(true);
      return;
    }

    const world = toWorld(e.clientX, e.clientY);
    const additive = e.shiftKey;

    if (e.button === 0 && selectedCabinet && !cabinets.anchor) {
      const current = useApp
        .getState()
        .plan.cabinets?.find(({ id }) => id === selectedCabinet.id);
      if (current) {
        const { a, b } = getCabinetEndHandles(current);
        const start = getWallLength({ a: world, b: a });
        const end = getWallLength({ a: world, b });
        if (
          Math.min(start, end) * view.scale <=
          (e.pointerType === "touch" ? 14 : 8)
        ) {
          cabinets.moveDown(
            e.pointerId,
            world,
            current,
            start <= end ? "a" : "b",
          );
          return;
        }
      }
    }

    if (tool === "cabinets") {
      if (e.button === 0) cabinets.drawDown(e.pointerId, world);
      return;
    }

    if (tool === "stairs") {
      if (e.button === 0) {
        const snapped = snapToGrid(world, plan.meta.gridSize);
        const point = e.altKey ? world : snapped;
        const draw =
          stairDraw ??
          pickStairDrawStart(
            plan,
            world,
            point,
            outlineHitTolerance(e.pointerType, view.scale),
          );
        const startsAtAnchor =
          !stairDraw ||
          sameOutlinePoint(snapped, snapToGrid(draw.point, plan.meta.gridSize));
        stairPressRef.current = {
          kind: "draw",
          pointerId: e.pointerId,
          client: { x: e.clientX, y: e.clientY },
          start: point,
          continuing: stairDraw !== null,
          // A short drag can start at the anchor. A click farther along an
          // existing chain gets the full tap tolerance before ending the draw.
          shortDragDistance: startsAtAnchor
            ? Math.max(
                MIN_STAIR_DRAG_DISTANCE,
                (plan.meta.gridSize * view.scale) / 2,
              )
            : Infinity,
        };
        if (!stairDraw) setStairDraw(draw);
        else useApp.getState().pointStairDraw(point);
      }
      return;
    }

    if (tool === "outline" && e.button === 0) {
      outlinePressRef.current = {
        pointerId: e.pointerId,
        client: { x: e.clientX, y: e.clientY },
        draft: outlineDraft,
      };
      return;
    }

    if (tool === "label" && e.button === 0) {
      labelPress.current = { pointerId: e.pointerId, start: world };
      return;
    }

    if (tool === "sink" && e.button === 0) {
      fixturePress.current = { pointerId: e.pointerId, start: world };
      setFixturePointer(toCanvas(e.clientX, e.clientY));
      return;
    }

    if (tool === "select") {
      const currentStairs = useApp.getState().plan.stairs;
      const stair =
        selectedStair &&
        currentStairs?.find(({ id }) => id === selectedStair.id);
      if (e.button === 0 && stair) {
        const handles = stairHandles(stair);
        let nearestDistance = Infinity;
        let handle: (typeof handles)[number] | undefined;
        for (const candidate of handles) {
          const distance = getStairRun({ a: world, b: candidate.point });
          const radius = stairHandleRadius(
            candidate.run,
            view.scale,
            e.pointerType === "touch" ? 14 : undefined,
          );
          if (distance <= radius && distance < nearestDistance) {
            nearestDistance = distance;
            handle = candidate;
          }
        }
        if (handle) {
          if (handle.flight) useApp.getState().selectStairRun(handle.flight);
          stairPressRef.current = {
            kind: "endpoint",
            pointerId: e.pointerId,
            client: { x: e.clientX, y: e.clientY },
            stair,
            handle: handle.ref,
            point: handle.dragFrom ?? handle.point,
            grabWorld: world,
            snap: !e.altKey && !("resize" in handle.ref),
          };
          return;
        }
      }
      const tolerance = outlineHitTolerance(e.pointerType, view.scale);
      const outlines = plan.outdoorOutlines ?? [];
      const overWall =
        e.button === 0 &&
        outlines.length > 0 &&
        paintedWalls.some((wall) => pointInPolygon(world, wall, true));
      const directStrokeReach = Math.max(
        OUTLINE_STROKE_WIDTH / 2,
        1 / view.scale,
      );
      const visibleStroke =
        e.button === 0 && !overWall
          ? nearestOutlineStroke(outlines, world, {
              paintedWalls,
              maxDistance: OUTLINE_STROKE_WIDTH / 2 + tolerance,
            })
          : undefined;
      // The selection highlight is painted above walls. A direct hit on it
      // can grab the outline through the wall, leaving nearby fills hittable.
      const highlightedStroke =
        e.button === 0 && selectedOutlines.size
          ? nearestOutlineStroke(
              outlines.filter(({ id }) => selectedOutlines.has(id)),
              world,
              { maxDistance: directStrokeReach },
            )
          : undefined;
      const hitHighlight =
        highlightedStroke &&
        (!visibleStroke ||
          highlightedStroke.distance <= visibleStroke.distance);
      const nearestStroke = hitHighlight ? highlightedStroke : visibleStroke;
      if (e.button === 0 && selectedOutline) {
        const onStroke =
          nearestStroke && nearestStroke.distance <= directStrokeReach;
        const radius =
          onStroke || overWall
            ? OUTLINE_VERTEX_RADIUS_PX / view.scale
            : tolerance;
        const index = pickOutlineVertex(selectedOutline, world, radius);
        if (index !== undefined) {
          outlinePressRef.current = {
            pointerId: e.pointerId,
            client: { x: e.clientX, y: e.clientY },
            grabWorld: world,
            snap: !e.altKey,
            outline: selectedOutline,
            index,
          };
          return;
        }
      }

      const hitLabel =
        e.button === 0 &&
        labelFrames.findLast(({ rect }) => {
          const pad = (e.pointerType === "touch" ? 10 : 2) / view.scale;
          return pointInRect(world, {
            x: rect.x - pad,
            y: rect.y - pad,
            w: rect.w + 2 * pad,
            h: rect.h + 2 * pad,
          });
        });
      if (hitLabel) {
        const { label } = hitLabel;
        const alreadySelected = selectedLabels.has(label.id);
        const editOnTap =
          alreadySelected &&
          !additive &&
          selectedLabels.size === 1 &&
          selectedWalls.size === 0 &&
          selectedItems.size === 0 &&
          selectedFixtures.size === 0 &&
          selectedOutlines.size === 0 &&
          selectedStairs.size === 0 &&
          selectedCabinets.size === 0;
        if (!alreadySelected) selectLabels([label.id], additive);
        const state = useApp.getState();
        const mixed =
          state.selectedOutlines.size ||
          state.selectedStairs.size ||
          state.selectedCabinets.size
            ? null
            : getFixtureLabelSelection(state);
        const anchor =
          mixed && nearestFixtureCenter(mixed.fixtures, world, wallsById);
        if (mixed && anchor) {
          fixturePress.current = {
            pointerId: e.pointerId,
            start: world,
            drag: {
              kind: "mixed",
              selection: mixed,
              grabbed: anchor.fixture,
              mountGrab: anchor.center,
              labelOnTap: additive ? undefined : label.id,
            },
          };
          state.beginLiveDrag();
          return;
        }
        labelPress.current = {
          pointerId: e.pointerId,
          start: world,
          label,
          editOnTap,
          additive,
        };
        startSelectionDrag(
          world,
          !e.altKey &&
            (state.selectedWalls.size > 0 ||
              state.selectedOutlines.size > 0 ||
              state.selectedStairs.size > 0),
          TAP_THRESHOLD,
        );
        return;
      }

      // Clicking away from a dimension field can commit its draft before the
      // canvas handles the same press. Grab the newly committed footprint.
      const fixture =
        !hitHighlight &&
        e.button === 0 &&
        useApp.getState().plan.fixtures?.findLast((item) => {
          const wall = wallsById.get(item.wallAttach.wallId);
          return (
            wall &&
            hitFixture(
              world,
              item,
              wall,
              (e.pointerType === "touch" ? 10 : 2) / view.scale,
            )
          );
        });
      if (fixture) {
        if (!selectedFixtures.has(fixture.id))
          selectFixture(fixture.id, additive);
        const state = useApp.getState();
        if (
          state.selectedOutlines.size ||
          state.selectedStairs.size ||
          state.selectedCabinets.size
        ) {
          startSelectionDrag(world, !e.altKey, TAP_THRESHOLD);
          return;
        }
        const mixed = getFixtureLabelSelection(state);
        fixturePress.current = {
          pointerId: e.pointerId,
          start: world,
          drag: mixed
            ? { kind: "mixed", selection: mixed, grabbed: fixture }
            : {
                kind: "sinks",
                grabbed: fixture,
                group: state.plan.fixtures?.filter(({ id }) =>
                  state.selectedFixtures.has(id),
                ) ?? [fixture],
              },
        };
        state.beginLiveDrag();
        return;
      }

      // A direct selection highlight sits above the opening geometry.
      const hitI =
        !hitHighlight &&
        plan.items.findLast((i) => {
          const w = plan.walls.find((w) => w.id === i.wallAttach.wallId);
          return w ? hitItem(world, i, w, 6) : false;
        });
      if (hitI) {
        if (!selectedItems.has(hitI.id) || !selectedCabinets.size)
          selectItem(hitI.id, additive);
        if (useApp.getState().selectedCabinets.size)
          startSelectionDrag(world, !e.altKey, TAP_THRESHOLD);
        return;
      }

      const hitCabinet =
        !hitHighlight &&
        e.button === 0 &&
        useApp
          .getState()
          .plan.cabinets?.findLast((run) =>
            pointInPolygon(world, getCabinetGeometry(run).corners, true),
          );
      if (hitCabinet) {
        const state = useApp.getState();
        if (!state.selectedCabinets.has(hitCabinet.id))
          selectCabinet(hitCabinet.id, additive);
        const selection = useApp.getState();
        if (
          selectionCount(
            selection.selectedWalls,
            selection.selectedItems,
            selection.selectedLabels,
            selection.selectedFixtures,
            selection.selectedOutlines,
            selection.selectedStairs,
            selection.selectedCabinets,
          ) === 1
        )
          cabinets.moveDown(e.pointerId, world, hitCabinet);
        else startSelectionDrag(world, !e.altKey, TAP_THRESHOLD);
        return;
      }

      // then, when exactly one wall is selected, its own endpoint handles —
      // grabbing one detaches just that wall's end from any junction. Tested
      // before connection points so an endpoint sitting on a junction grabs the
      // single-wall handle (the reason the wall was selected) over the shared one.
      if (selectedWalls.size === 1) {
        const [selId] = selectedWalls;
        const selWall = plan.walls.find((w) => w.id === selId);
        const radius = hitHighlight
          ? WALL_ENDPOINT_RADIUS + WALL_ENDPOINT_STROKE / (2 * view.scale)
          : 10;
        const end = selWall ? pickWallEndpoint(selWall, world, radius) : null;
        if (selWall && end) {
          beginEndpointDrag(
            { wallId: selWall.id, end },
            selWall[end],
            world,
            !e.altKey,
          );
          return;
        }
      }

      // Cmd/Ctrl accelerator: detach the nearest endpoint of *any* wall without
      // selecting it first. Tested before connection points and walls so it
      // wins over starting a junction/wall drag. At a shared junction it detaches
      // the topmost wall (see `pickAnyWallEndpoint`); only a genuinely ambiguous
      // grab (endpoints equidistant but at different spots) reports a tie and
      // falls through, where the user disambiguates via the select-first handles.
      if (e.metaKey || e.ctrlKey) {
        const pick = pickAnyWallEndpoint(plan.walls, world, 10);
        if (pick.kind === "hit") {
          const wall = plan.walls.find((w) => w.id === pick.ref.wallId);
          if (wall) {
            // Keep the OS/browser out of it (text selection, drag-start, the
            // macOS Ctrl+click menu) now that the gesture is ours.
            e.preventDefault();
            beginEndpointDrag(pick.ref, wall[pick.ref.end], world, !e.altKey);
            return;
          }
        }
      }

      // The visible junction handle sits above the highlight. Its extra hit
      // padding only applies when the press isn't on the highlight itself.
      const { selectedConnectionPoint } = useApp.getState();
      const hitP = getConnectionPoints(plan.walls).find((p) => {
        const isSelected =
          selectedConnectionPoint !== null &&
          pointsEqual(p, selectedConnectionPoint);
        const radius = hitHighlight
          ? CONNECTION_POINT_RADIUS +
            connectionPointStrokeWidth(isSelected) / (2 * view.scale)
          : 10;
        return hitConnectionPoint(world, p, radius);
      });
      if (hitP) {
        selectConnectionPoint(hitP);
        setMovingPoint({
          start: world,
          last: world,
          snap: !e.altKey,
        });
        useApp.getState().beginLiveDrag();
        return;
      }

      const coveringWall = overWall
        ? plan.walls.findLast(({ id }) => {
            const polygon = wallGeometry.walls.get(id);
            return polygon && pointInPolygon(world, polygon, true);
          })
        : undefined;
      const hitW =
        coveringWall ?? plan.walls.findLast((wall) => hitWall(world, wall, 6));
      const hitFlight =
        e.button === 0 &&
        currentStairs?.findLast((flight) => hitStair(flight, world));
      if (
        hitFlight &&
        !hitHighlight &&
        !paintedWalls.some((wall) => pointInPolygon(world, wall, true))
      ) {
        if (!selectedStairs.has(hitFlight.id))
          useApp.getState().selectStair(hitFlight.id, additive);
        startSelectionDrag(world, !e.altKey, TAP_THRESHOLD);
        return;
      }
      if (nearestStroke) {
        const hitOutline = nearestStroke.outline;
        if (!selectedOutlines.has(hitOutline.id))
          useApp.getState().selectOutline(hitOutline.id, additive);
        startSelectionDrag(world, !e.altKey, TAP_THRESHOLD);
        return;
      }

      if (hitW) {
        // Select first, then snapshot: `selectWall` clears any connection-point
        // selection, and `beginLiveDrag` records the selection as it stands so
        // an abandoned drag restores *this* gesture's state — snapshotting first
        // would resurrect the junction on top of the wall selection.
        // (`beginLiveDrag` only reads `plan.items`, which `selectWall` leaves alone.)
        if (!selectedWalls.has(hitW.id)) selectWall(hitW.id, additive);
        startSelectionDrag(world, !e.altKey);
        return;
      }

      // An interior tap selects a room, while a drag can marquee from the same spot.
      roomTap.current = !additive && Boolean(findRoomAt(rooms, world));
      setMarquee({ x0: world.x, y0: world.y, x1: world.x, y1: world.y });

      if (!additive && !roomTap.current) selectNone();
      return;
    }

    if (tool === "wall") {
      const snapped = snapToGrid(world, plan.meta.gridSize);
      if (drawingWall) {
        const w: Wall = {
          id: uid("wall"),
          a: drawingWall,
          b: snapped,
          thickness: useApp.getState().currentWallThickness,
        };
        if (getWallLength(w) >= MIN_WALL_LENGTH) addWall(w);
      }
      // chain wall drawing
      setDrawingWall(snapped);
      return;
    }

    if (tool === "window" || tool === "door") {
      const near = findNearestWall(world, plan.walls, 30); // 30 units tolerance
      if (!near) return; // click ignored if not near any wall
      const startOffset =
        Math.round(near.offset / plan.meta.gridSize) * plan.meta.gridSize;
      if (!opening) {
        setOpening({
          type: tool,
          wallId: near.wall.id,
          startOffset,
          currentOffset: startOffset,
          thickness: near.wall.thickness + 8, // +8cm for visual thickness
        });
      } else {
        // finalize (click-click): clamp up to the minimum width, so a second
        // click at (or near) the start still produces a real opening.
        if (opening.wallId !== near.wall.id) return; // force same wall for now
        const offset = Math.min(opening.startOffset, startOffset);
        const length = Math.max(
          MIN_OPENING_WIDTH,
          Math.abs(startOffset - opening.startOffset),
        );
        commitOpening(opening, offset, length);
        setOpening(null);
      }
      return;
    }
  };

  const onPointerMove: React.PointerEventHandler<SVGSVGElement> = (e) => {
    if (!svgRef.current) return;
    // Track the contact's new position before anything reads it, keeping its
    // previous one to derive a delta from.
    const previous = pointers.current.get(e.pointerId);
    const local = toCanvas(e.clientX, e.clientY);
    if (previous) pointers.current.set(e.pointerId, local);

    if (pinch.current) {
      const [idA, idB] = pinch.current.ids;
      const a = pointers.current.get(idA);
      const b = pointers.current.get(idB);
      const anchor = pinch.current.anchor;
      if (a && b) setView(() => computePinchView(anchor, a, b));
      return;
    }
    // A finger left over from a multi-touch gesture must not start drawing.
    if (multiTouch.current) return;

    if (panPointer.current === e.pointerId && previous) {
      const dx = local.x - previous.x;
      const dy = local.y - previous.y;
      setView((v) => ({ ...v, panX: v.panX + dx, panY: v.panY + dy }));
      return;
    }

    const world = toWorld(e.clientX, e.clientY);
    if (
      (e.pointerType !== "touch" || previous) &&
      cabinets.point(
        e.pointerId,
        world,
        !!previous && (e.pointerType === "touch" || !!(e.buttons & 1)),
      )
    )
      return;
    if (tool === "cabinets") return;
    if (tool === "outline") {
      if (
        (e.pointerType !== "touch" && e.buttons === 0) ||
        outlinePressRef.current?.pointerId === e.pointerId
      ) {
        setOutlineCursor(world);
      }
      return;
    }
    const stairPress = stairPressRef.current;
    if (stairPress?.pointerId === e.pointerId) {
      if (e.pointerType === "mouse" && !(e.buttons & 1)) {
        onPointerCancel(e);
        return;
      }
      if (stairPress.kind === "draw") {
        const travel = stairPressTravel(stairPress, e);
        const previewEnd =
          stairPress.continuing ||
          travel > TAP_THRESHOLD ||
          travel >= stairPress.shortDragDistance;
        useApp
          .getState()
          .pointStairDraw(
            previewEnd
              ? e.altKey
                ? world
                : snapToGrid(world, plan.meta.gridSize)
              : undefined,
          );
      } else if (e.buttons === 1) {
        const edit = moveStairEndpoint(stairPress, e);
        setStairDrag(edit && previewStairEdit(stairPress.stair, edit));
      }
      return;
    }
    if (tool === "stairs") {
      if (e.pointerType !== "touch" && e.buttons === 0)
        useApp
          .getState()
          .pointStairDraw(
            e.altKey ? world : snapToGrid(world, plan.meta.gridSize),
          );
      return;
    }
    setCursor(world);
    const outlinePress = outlinePressRef.current;
    if (outlinePress?.pointerId === e.pointerId && "outline" in outlinePress) {
      if (outlinePress.outline === selectedOutline && e.buttons === 1) {
        const points = outlineDragPoints(outlinePress, e);
        setOutlinePreview(
          points && isValidOutline(points, selectedOutline.closed)
            ? { ...selectedOutline, points }
            : undefined,
        );
      }
      return;
    }
    const basinPress = fixturePress.current;
    if (basinPress?.pointerId === e.pointerId && basinPress.drag) {
      if (e.buttons === 1 && tool === "select") setFixturePointer(local);
      return;
    }
    if (
      tool === "sink" &&
      (e.pointerType !== "touch" || basinPress?.pointerId === e.pointerId)
    ) {
      setFixturePointer(local);
      return;
    }
    const press = labelPress.current;
    if (press?.pointerId === e.pointerId) {
      if (press.label && tool === "select") moveSelectionDrag(world);
      return;
    }
    if (e.buttons === 1 && tool === "select" && selectionDrag.current) {
      moveSelectionDrag(world);
      return;
    }
    if (marquee) {
      setMarquee({ ...marquee, x1: world.x, y1: world.y });
      return;
    }
    // start dragging (wall creation, or opening creation along a wall)
    if (
      e.buttons === 1 &&
      (tool === "wall" || tool === "window" || tool === "door")
    ) {
      setDragging(true);
    }

    // start moving a single wall's endpoint (detach). Drive an absolute target
    // from the grab anchors so the preview is drift-free even if a tick is
    // rejected by the zero-length guard.
    if (e.buttons === 1 && tool === "select" && movingEndpoint) {
      const state = useApp.getState();
      if (!state.liveDragItems) return;
      let tx =
        movingEndpoint.startCoord.x + (world.x - movingEndpoint.grabWorld.x);
      let ty =
        movingEndpoint.startCoord.y + (world.y - movingEndpoint.grabWorld.y);
      if (movingEndpoint.snap) {
        const grid = plan.meta.gridSize;
        tx = Math.round(tx / grid) * grid;
        ty = Math.round(ty / grid) * grid;
      }
      state.moveWallEndpointLive(movingEndpoint.ref, { x: tx, y: ty });
      return;
    }

    // start moving a connection point
    if (e.buttons === 1 && tool === "select" && movingPoint) {
      const state = useApp.getState();
      if (!state.liveDragItems) return;
      const world = toWorld(e.clientX, e.clientY);
      const dx = world.x - movingPoint.last.x;
      const dy = world.y - movingPoint.last.y;

      if (dx !== 0 || dy !== 0) {
        let tdx = dx,
          tdy = dy;

        if (movingPoint.snap) {
          const grid = plan.meta.gridSize;
          const totalDx = world.x - movingPoint.start.x;
          const totalDy = world.y - movingPoint.start.y;
          const snappedDx = Math.round(totalDx / grid) * grid;
          const snappedDy = Math.round(totalDy / grid) * grid;
          tdx = snappedDx - (movingPoint.last.x - movingPoint.start.x);
          tdy = snappedDy - (movingPoint.last.y - movingPoint.start.y);
        }

        state.translateSelectedConnectionPointLive(tdx, tdy);
        setMovingPoint({
          ...movingPoint,
          last: {
            x: movingPoint.last.x + tdx,
            y: movingPoint.last.y + tdy,
          },
        });
      }
      return;
    }

    // update preview for openings
    if (opening && (tool === "window" || tool === "door")) {
      const near = findNearestWall(world, plan.walls, 30);
      if (!near || near.wall.id !== opening.wallId) return;
      const next =
        Math.round(near.offset / plan.meta.gridSize) * plan.meta.gridSize;
      setOpening({ ...opening, currentOffset: next });
    }
  };

  // Forget a lifted/cancelled contact and re-settle the multi-touch state:
  // re-anchor while two contacts remain (so the view doesn't jump when the
  // driving pair changes), otherwise end the pinch. Returns true if the event
  // belonged to a multi-touch gesture, i.e. no tool gesture should act on it.
  const releasePointer = (pointerId: number): boolean => {
    pointers.current.delete(pointerId);
    if (pointers.current.size >= 2) anchorPinch();
    else pinch.current = null;
    const wasMultiTouch = multiTouch.current;
    if (pointers.current.size === 0) multiTouch.current = false;
    return wasMultiTouch;
  };

  const finishPan = (pointerId: number): boolean => {
    if (panPointer.current !== pointerId) return false;
    panPointer.current = null;
    setIsPanning(false);
    return true;
  };

  const onPointerUp: React.PointerEventHandler<SVGSVGElement> = (e) => {
    if (!svgRef.current || !pointers.current.has(e.pointerId)) return;
    const wasMultiTouch = releasePointer(e.pointerId);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (
      wasMultiTouch ||
      finishPan(e.pointerId) ||
      cabinets.release(e.pointerId, toWorld(e.clientX, e.clientY))
    ) {
      if (tool === "cabinets") {
        const { clientX, clientY, timeStamp } = e;
        cabinetPointerHandled.current = { clientX, clientY, timeStamp };
      }
      return;
    }
    const stairPress = stairPressRef.current;
    if (stairPress?.pointerId === e.pointerId) {
      stairPressRef.current = null;
      const state = useApp.getState();
      if (stairPress.kind === "endpoint") {
        setStairDrag(undefined);
        const edit = moveStairEndpoint(stairPress, e);
        if (edit && state.plan.stairs?.includes(stairPress.stair)) {
          state.updateStair(stairPress.stair.id, edit);
        }
      } else {
        const travel = stairPressTravel(stairPress, e);
        const world = toWorld(e.clientX, e.clientY);
        const end = e.altKey ? world : snapToGrid(world, plan.meta.gridSize);
        const dragged =
          travel > TAP_THRESHOLD ||
          (travel >= stairPress.shortDragDistance &&
            !sameOutlinePoint(stairPress.start, end));
        if (stairPress.continuing || dragged) {
          const pending = state.stairDraw?.confirmation;
          const confirms =
            pending &&
            !dragged &&
            sameStairPoint(stairPress.start, pending.point) &&
            sameStairPoint(end, pending.point);
          state.pointStairDraw(end);
          state.placeStairAddition(
            end,
            confirms ? pending.finish : dragged,
            !!confirms,
          );
        } else {
          state.pointStairDraw(undefined);
        }
      }
      return;
    }
    const outlinePress = outlinePressRef.current;
    if (outlinePress?.pointerId === e.pointerId) {
      clearOutlinePress();
      setOutlineCursor(null);
      const state = useApp.getState();
      if ("outline" in outlinePress) {
        const points = outlineDragPoints(outlinePress, e);
        if (points) state.commitOutlinePoints(outlinePress.outline, points);
      } else if (
        state.tool === "outline" &&
        state.outlineDraft === outlinePress.draft &&
        Math.hypot(
          e.clientX - outlinePress.client.x,
          e.clientY - outlinePress.client.y,
        ) <= TAP_THRESHOLD
      ) {
        const world = toWorld(e.clientX, e.clientY);
        const point = snapToGrid(world, plan.meta.gridSize);
        if (canCloseOutlineDraft && sameOutlinePoint(point, outlineDraft[0]))
          state.finishOutline(true);
        else state.addOutlinePoint(point);
      }
      return;
    }
    const basinPress = fixturePress.current;
    if (basinPress?.pointerId === e.pointerId) {
      const world = toWorld(e.clientX, e.clientY);
      const proposal = fixtureProposalAt(world);
      fixturePress.current = null;
      const state = useApp.getState();
      if (basinPress.drag) {
        setFixturePointer(null);
        if (!state.liveDragItems) return;
        state.endLiveDrag();
        if (tool === "select" && proposal) {
          if (!proposal.conflict)
            state.moveFixtureSelection(proposal.moved, proposal.labels);
        } else if (
          tool === "select" &&
          basinPress.drag.kind === "mixed" &&
          basinPress.drag.labelOnTap
        ) {
          selectLabels([basinPress.drag.labelOnTap]);
        }
      } else if (
        tool === "sink" &&
        (e.pointerType === "touch" ||
          Math.hypot(
            world.x - basinPress.start.x,
            world.y - basinPress.start.y,
          ) *
            view.scale <=
            TAP_THRESHOLD)
      ) {
        const conflict =
          proposal?.placement && state.placeFixture(proposal.placement);
        setFixturePointer(conflict ? toCanvas(e.clientX, e.clientY) : null);
      }
      return;
    }
    const press = labelPress.current;
    if (press?.pointerId === e.pointerId) {
      labelPress.current = null;
      const world = toWorld(e.clientX, e.clientY);
      const dx = world.x - press.start.x;
      const dy = world.y - press.start.y;
      const moved = Math.hypot(dx, dy) * view.scale > TAP_THRESHOLD;
      if (press.label) {
        if (tool === "select") moveSelectionDrag(world);
        if (!finishSelectionDrag() || tool !== "select" || moved) return;
        if (press.editOnTap) {
          const { id, position } = press.label;
          // Mount and focus the editor during the pointer gesture.
          flushSync(() => setLabelEditor({ id, position }));
        } else if (!press.additive) {
          selectLabels([press.label.id]);
        }
      } else if (!moved && tool === "label") {
        flushSync(() => setLabelEditor({ position: world }));
      }
      return;
    }
    if (dragging && drawingWall && tool === "wall") {
      const world = toWorld(e.clientX, e.clientY);
      const snapped = snapToGrid(world, plan.meta.gridSize);
      const w: Wall = {
        id: uid("wall"),
        a: drawingWall,
        b: snapped,
        thickness: useApp.getState().currentWallThickness,
      };
      if (getWallLength(w) >= MIN_WALL_LENGTH) addWall(w);
      setDrawingWall(null);
      setDragging(false);
    }
    // Opening drag finalize: press → drag along a wall → release makes one
    // opening in a single gesture. A press-release with no move never sets
    // `dragging`, so it falls through to the click-click path (opening stays
    // "started" for a second click). `currentOffset` already tracks the live
    // preview on the starting wall, so the created opening matches the preview.
    if (dragging && (tool === "window" || tool === "door")) {
      if (opening) {
        const placement = openingPlacementFromOffsets(
          opening.startOffset,
          opening.currentOffset,
        );
        if (placement) {
          commitOpening(opening, placement.offset, placement.length);
        }
        setOpening(null);
      }
      setDragging(false);
      return;
    }
    if (marquee) {
      const canSelectRoom = roomTap.current;
      roomTap.current = false;
      const world = toWorld(e.clientX, e.clientY);
      if (canSelectRoom) {
        const room = findRoomAt(rooms, { x: marquee.x0, y: marquee.y0 });
        if (
          tool === "select" &&
          room &&
          Math.hypot(world.x - marquee.x0, world.y - marquee.y0) * view.scale <=
            5 &&
          findRoomAt(rooms, world) === room
        ) {
          selectRoom(room.labelPoint);
          setMarquee(null);
          return;
        }
        selectNone();
      }
      const r = rectFrom(marquee.x0, marquee.y0, world.x, world.y);
      // select items
      for (const item of plan.items) {
        const wall = plan.walls.find((w) => w.id === item.wallAttach.wallId);
        if (!wall) continue;
        const mid = item.wallAttach.offset + item.wallAttach.length / 2;
        const center = getPointOnWall(wall, mid);
        if (pointInRect(center, r)) selectItem(item.id, true);
      }
      // select walls
      for (const wall of plan.walls) {
        if (segmentIntersectsRect(wall.a, wall.b, r)) selectWall(wall.id, true);
      }
      for (const outline of plan.outdoorOutlines ?? []) {
        if (outlineIntersectsRect(outline, r))
          useApp.getState().selectOutline(outline.id, true);
      }
      for (const stair of plan.stairs ?? []) {
        if (stairIntersectsRect(stair, r))
          useApp.getState().selectStair(stair.id, true);
      }
      for (const run of plan.cabinets ?? []) {
        const { corners } = getCabinetGeometry(run);
        if (
          pointInPolygon({ x: r.x, y: r.y }, corners, true) ||
          corners.some((point, index) =>
            segmentIntersectsRect(
              point,
              corners[(index + 1) % corners.length],
              r,
            ),
          )
        )
          selectCabinet(run.id, true);
      }
      for (const fixture of plan.fixtures ?? []) {
        const wall = wallsById.get(fixture.wallAttach.wallId);
        if (wall && pointInRect(getFixtureGeometry(fixture, wall).center, r))
          selectFixture(fixture.id, true);
      }
      const labels = labelFrames.filter(({ rect }) => rectsIntersect(rect, r));
      if (labels.length)
        selectLabels(
          labels.map(({ label }) => label.id),
          true,
        );
      setMarquee(null);
      return;
    }
    if (selectionDrag.current) {
      if (selectionDrag.current.usesTotalDisplacement)
        moveSelectionDrag(toWorld(e.clientX, e.clientY));
      finishSelectionDrag();
      return;
    }
    if ((movingPoint || movingEndpoint) && !useApp.getState().liveDragItems) {
      setMovingPoint(null);
      setMovingEndpoint(null);
      return;
    }
    if (movingPoint) {
      // Same live-drag-then-commit pattern as whole-wall moves.
      const moved =
        movingPoint.last.x !== movingPoint.start.x ||
        movingPoint.last.y !== movingPoint.start.y;
      if (moved) useApp.getState().commitPlan();
      else useApp.getState().endLiveDrag();
      setMovingPoint(null);
      return;
    }
    if (movingEndpoint) {
      // Same live-drag-then-commit pattern; the endpoint's live coordinate tells
      // us whether it actually moved (a rejected/no-op drag never committed).
      const wall = plan.walls.find((w) => w.id === movingEndpoint.ref.wallId);
      const cur = wall?.[movingEndpoint.ref.end];
      const moved =
        !!cur &&
        (cur.x !== movingEndpoint.startCoord.x ||
          cur.y !== movingEndpoint.startCoord.y);
      if (moved) useApp.getState().commitPlan();
      else useApp.getState().endLiveDrag();
      setMovingEndpoint(null);
      return;
    }
  };

  // The browser took the gesture away mid-drag (a system gesture, the contact
  // going out of range). Nothing is committed: drafts vanish and a live drag is
  // rolled back, so the canvas isn't left half-dragging.
  const onPointerCancel: React.PointerEventHandler<SVGSVGElement> = (e) => {
    if (!svgRef.current || !pointers.current.has(e.pointerId)) return;
    if (tool === "cabinets") cabinetPointerHandled.current = true;
    const wasMultiTouch = releasePointer(e.pointerId);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (wasMultiTouch || finishPan(e.pointerId)) return;
    abortGesture();
  };

  const viewTransform = `translate(${view.panX} ${view.panY}) scale(${view.scale})`;

  const fixtureProposal =
    fixturePointer &&
    fixtureProposalAt({
      x: (fixturePointer.x - view.panX) / view.scale,
      y: (fixturePointer.y - view.panY) / view.scale,
    });
  const resizePreview =
    tool === "select" &&
    !hasLiveDrag &&
    fixtureResizePreview &&
    selectedFixtures.has(fixtureResizePreview.fixture.id)
      ? fixtureResizePreview
      : null;
  const incompatibleWalls = fixtureProposal?.conflict === "alignment";
  const previewFootprints: Array<FixtureFootprint & { id?: string }> =
    incompatibleWalls
      ? []
      : fixtureProposal?.placement
        ? [{ ...fixtureProposal.placement, depth: SINK_DEPTH }]
        : (fixtureProposal?.moved ??
          (resizePreview ? [resizePreview.fixture] : []));
  const fixturePreviews = previewFootprints.flatMap((footprint) => {
    const wall = wallsById.get(footprint.wallAttach.wallId);
    return wall ? [{ footprint, wall }] : [];
  });
  const pointerConflict = fixtureProposal
    ? (fixtureProposal.conflict ??
      fixturePreviews
        .map(({ footprint, wall }) =>
          getFixtureConflict(footprint, wall, plan.items, paintedWalls),
        )
        .find((reason) => reason !== null))
    : null;
  const previewConflict = pointerConflict ?? resizePreview?.conflict;
  const hiddenFixtureIds = new Set(
    fixturePreviews.flatMap(({ footprint }) =>
      footprint.id === undefined ? [] : [footprint.id],
    ),
  );

  const outlineDraftPreview = (() => {
    const last = outlineDraft.at(-1);
    if (tool !== "outline" || !last) return null;
    const next =
      outlineCursor && !isPanning
        ? snapToGrid(outlineCursor, plan.meta.gridSize)
        : null;
    return (
      <g
        data-layer="outline-draft"
        fill="none"
        stroke="var(--sp-accent)"
        pointerEvents="none"
      >
        <polyline
          points={polygonToPoints(outlineDraft)}
          strokeWidth={OUTLINE_STROKE_WIDTH}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {next && !sameOutlinePoint(last, next) && (
          <line
            x1={last.x}
            y1={last.y}
            x2={next.x}
            y2={next.y}
            strokeDasharray="6 4"
            strokeWidth={2}
          />
        )}
        <OutlinePointHandles
          points={outlineDraft}
          scale={view.scale}
          startCellSize={canCloseOutlineDraft ? plan.meta.gridSize : undefined}
        />
      </g>
    );
  })();

  const wallPreview = (() => {
    if (tool !== "wall" || !drawingWall || !cursor) return null;
    const snapped = snapToGrid(cursor, plan.meta.gridSize);
    return (
      <line
        x1={drawingWall.x}
        y1={drawingWall.y}
        x2={snapped.x}
        y2={snapped.y}
        stroke="var(--sp-accent)"
        strokeDasharray="6 4"
        strokeWidth={2}
      />
    );
  })();

  const stairDraft =
    tool === "stairs" && stairDraw?.target && !isPanning
      ? previewStairDraw(plan, stairDraw, stairDraw.target)
      : undefined;
  const shownStairDraft =
    stairDraft && "stair" in stairDraft ? stairDraft : undefined;
  const replacedStairId = shownStairDraft?.changedIncoming
    ? shownStairDraft.source?.id
    : undefined;

  const pendingTurn = stairDraw?.confirmation;
  const stairConfirmPoint =
    shownStairDraft?.changedIncoming &&
    pendingTurn &&
    stairDraw?.target &&
    sameStairPoint(stairDraw.target, pendingTurn.point)
      ? pendingTurn.point
      : undefined;
  const stairStartPoint =
    tool === "stairs" &&
    stairDraw &&
    !isPanning &&
    (!shownStairDraft || shownStairDraft.changedIncoming)
      ? stairDraw.point
      : undefined;

  const openingPreview = (() => {
    if (!opening) return null;
    const wall = plan.walls.find((w) => w.id === opening.wallId);
    if (!wall) return null;
    const a = Math.min(opening.startOffset, opening.currentOffset);
    const b = Math.max(opening.startOffset, opening.currentOffset);
    const mid = (a + b) / 2;
    const c = getPointOnWall(wall, mid);
    const angle = getWallAngle(wall);
    return (
      <rect
        x={c.x - (b - a) / 2}
        y={c.y - opening.thickness / 2}
        width={Math.max(2, b - a)}
        height={opening.thickness}
        transform={`rotate(${(angle * 180) / Math.PI}, ${c.x}, ${c.y})`}
        fill="none"
        stroke="var(--sp-accent)"
        strokeDasharray="6 4"
        strokeWidth={2}
      />
    );
  })();

  return (
    <>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Cabinet placement uses the canvas coordinates of a pointer or click. */}
      <svg
        className={clsx(
          styles.floorplan,
          tool === "select" &&
            (editedOutline ||
            stairPreview ||
            cabinets.movingId ||
            (hasLiveDrag &&
              (selectionDrag.current || fixturePress.current?.drag))
              ? styles.moving
              : styles.select),
          (spacePressed || tool === "pan") && styles.pan,
          isPanning && styles.moving,
        )}
        ref={svgRef}
        aria-label="Floor plan canvas"
        onContextMenu={(e) => e.preventDefault()}
        onClick={(event) => {
          const previous = cabinetPointerHandled.current;
          cabinetPointerHandled.current = undefined;
          const alreadyHandled =
            previous === true ||
            (previous &&
              Math.hypot(
                event.clientX - previous.clientX,
                event.clientY - previous.clientY,
              ) <= 2 &&
              event.timeStamp - previous.timeStamp <= 500);
          if (
            !alreadyHandled &&
            tool === "cabinets" &&
            event.button === 0 &&
            !spacePressed &&
            !pointers.current.size
          ) {
            cabinets.click(toWorld(event.clientX, event.clientY));
          }
        }}
        onPointerDown={onPointerDown}
        onPointerLeave={() => {
          if (!fixturePress.current) setFixturePointer(null);
          cabinets.leave();
          if (tool === "outline") setOutlineCursor(null);
          if (
            tool === "stairs" &&
            (!shownStairDraft?.landing || stairDraw?.confirmation) &&
            !stairPressRef.current
          )
            useApp.getState().pointStairDraw(undefined);
        }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onLostPointerCapture={(e) => {
          const last = pointers.current.get(e.pointerId);
          if (!last) return;
          if (
            tool === "cabinets" &&
            cabinets.finishTapOnCaptureLoss(e.pointerId)
          ) {
            releasePointer(e.pointerId);
            const { left, top } = e.currentTarget.getBoundingClientRect();
            cabinetPointerHandled.current = {
              clientX: left + last.x,
              clientY: top + last.y,
              timeStamp: e.timeStamp,
            };
          } else onPointerCancel(e);
        }}
      >
        <g transform={viewTransform}>
          <GridLayer width={canvasSize.width} height={canvasSize.height} />
          <RoomsLayer
            annotations={roomAnnotations}
            selectedRoom={selectedRoom}
            activateRoom={activateRoom}
            onRoomFocus={setFocusedRoomOutline}
          />
          <OutlinesLayer
            outlines={plan.outdoorOutlines}
            preview={editedOutline}
          />
          <StairsLayer
            stairs={
              replacedStairId
                ? plan.stairs?.filter(({ id }) => id !== replacedStairId)
                : plan.stairs
            }
            selected={selectedStairs}
            activeFlight={selectedStair ? selectedStairRun : undefined}
            preview={stairPreview}
            draftRouteId={shownStairDraft?.source?.id}
            scale={view.scale}
          />
          <WallsLayer geometry={wallGeometry} />
          <ItemsLayer />
          <CabinetsLayer
            cabinets={plan.cabinets}
            selected={selectedCabinets}
            preview={cabinets.run}
            face={cabinets.face}
            movingId={cabinets.movingId}
          />
          <FixturesLayer
            fixtures={plan.fixtures}
            wallsById={wallsById}
            selectedIds={selectedFixtures}
            hiddenIds={hiddenFixtureIds}
          />
          <DimensionsLayer dimensions={dimensions} scale={view.scale} />
          <SelectionLayer outlinePreview={editedOutline} />
          {tool === "select" && focusedRoomOutline && (
            <RoomFocusLayer outline={focusedRoomOutline} />
          )}
          <ConnectionPointsLayer />
          <WallEndpointsLayer />
          <WallResizePreview />
          <PlanLabelsLayer
            frames={labelFrames}
            selectedIds={selectedLabels}
            editingId={editingLabel?.id}
            preview={
              !incompatibleWalls && fixtureProposal?.labels
                ? {
                    ...fixtureProposal.labels,
                    blocked: Boolean(pointerConflict),
                  }
                : undefined
            }
          />
          {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: The SVG preview has no tab stop or pointer events. The editor exposes its text. */}
          <g
            ref={labelDraftLayer}
            data-layer="label-edit-preview"
            pointerEvents="none"
            focusable="false"
            aria-hidden="true"
          />
          <MarqueeLayer />
          {selectedOutline && (
            <OutlinePointHandles
              points={(editedOutline ?? selectedOutline).points}
              closed={selectedOutline.closed}
              scale={view.scale}
            />
          )}
          {selectedStair && (
            <StairEndpointHandles
              stair={stairPreview ?? selectedStair}
              scale={view.scale}
            />
          )}
          {tool === "stairs" && !stairDraw && !isPanning && (
            <StairContinuationHandles stairs={plan.stairs} scale={view.scale} />
          )}
          {shownStairDraft && (
            <StairSymbol
              stair={shownStairDraft.stair}
              additionEnd={
                shownStairDraft.source && !replacedStairId
                  ? stairDraw?.connection?.end
                  : undefined
              }
              scale={view.scale}
              draft
            />
          )}
          <StairDrawMarkers
            start={stairStartPoint}
            confirmation={stairConfirmPoint}
            scale={view.scale}
          />
          <CabinetHandles
            run={
              cabinets.run ?? (cabinets.anchor ? undefined : selectedCabinet)
            }
            anchor={cabinets.anchor}
            scale={view.scale}
          />
          {outlineDraftPreview}
          {wallPreview}
          {openingPreview}
          {fixturePreviews.map(({ footprint, wall }) => (
            <SinkPreview
              key={footprint.id ?? "placement"}
              footprint={footprint}
              wall={wall}
              blocked={Boolean(previewConflict)}
            />
          ))}
        </g>
      </svg>
      {labelEditor && (
        <InlineLabelEditor
          key={editingLabel ? `edit:${editingLabel.id}` : "new"}
          position={labelEditor.position}
          text={editingLabel?.text}
          view={view}
          measure={measureLabel}
          previewLayer={labelDraftLayer.current}
        />
      )}
    </>
  );
}

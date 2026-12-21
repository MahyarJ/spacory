import { type Fixture, MIN_FIXTURE_DIMENSION, type Plan } from "@app/schema";
import {
  type SelectionAction,
  selectionActions,
  selectionCount,
} from "@app/selection";
import {
  previewFixtureResize,
  selectOpeningForProperties,
  useApp,
} from "@app/store";
import { fixtureWidth } from "@geometry/fixtures";
import { MIN_OPENING_WIDTH } from "@geometry/opening";
import { detectRooms, findRoomAt, resolveRoomNames } from "@geometry/rooms";
import { getWallLength, MIN_WALL_LENGTH } from "@geometry/wall";
import { Button } from "@ui/Button";
import { ICON_SIZE } from "@ui/constants";
import { FloatingBar } from "@ui/FloatingBar";
import {
  ArrowLeftRight,
  Copy,
  Pencil,
  SquareCenterlineDashedHorizontal,
  SquareCenterlineDashedVertical,
  Trash2,
} from "lucide-react";
import { Fragment, useLayoutEffect, useMemo } from "react";
import { flushSync } from "react-dom";
import { OpeningEditNotice } from "../OpeningEditNotice";
import { CabinetOptions } from "./CabinetOptions";
import { LengthField } from "./LengthField";
import styles from "./PropertiesPanel.module.css";
import { RoomNameOptions } from "./RoomNameOptions";
import { StairDrawOptions } from "./StairDrawOptions";
import { StairOptions } from "./StairOptions";
import { ThicknessOptions } from "./ThicknessOptions";
import { WallResizeControls } from "./WallResizeControls";

export function PropertiesPanel() {
  const tool = useApp((s) => s.tool);
  const selectedOutlines = useApp((s) => s.selectedOutlines);
  const stairDraw = useApp((s) => s.stairDraw);
  const selectedStairs = useApp((s) => s.selectedStairs);
  const selectedCabinets = useApp((s) => s.selectedCabinets);
  const selectedWalls = useApp((s) => s.selectedWalls);
  const selectedItems = useApp((s) => s.selectedItems);
  const selectedLabels = useApp((s) => s.selectedLabels);
  const selectedRoomPoint = useApp((s) => s.selectedRoomPoint);
  const isEditingLabel = useApp((s) => s.labelEditor !== null);
  const setLabelEditor = useApp((s) => s.setLabelEditor);
  const selectedFixtures = useApp((s) => s.selectedFixtures);
  const plan = useApp((s) => s.plan);
  const { walls } = plan;
  const system = plan.meta.measurementSystem;
  const setWallLength = useApp((s) => s.setSelectedWallLength);
  const setOpeningWidth = useApp((s) => s.setSelectedOpeningWidth);
  const updateFixture = useApp((s) => s.updateFixture);
  const duplicateFixture = useApp((s) => s.duplicateFixture);
  const updateStair = useApp((s) => s.updateStair);

  const count = selectionCount(
    selectedWalls,
    selectedItems,
    selectedLabels,
    selectedFixtures,
    selectedOutlines,
    selectedStairs,
    selectedCabinets,
  );
  const rooms = useMemo(
    () => (selectedRoomPoint ? detectRooms(walls) : []),
    [selectedRoomPoint, walls],
  );
  const room = selectedRoomPoint && findRoomAt(rooms, selectedRoomPoint);
  const canEditSelection = tool === "select" && count === 1;

  const selectedWall =
    canEditSelection && selectedWalls.size === 1
      ? walls.find((w) => selectedWalls.has(w.id))
      : undefined;
  const selectedOpening = useApp(selectOpeningForProperties);
  const openingEditError = useApp((s) => s.openingEditError);
  const widthError =
    selectedOpening && openingEditError?.openingId === selectedOpening.id
      ? openingEditError.message
      : null;
  const selectedFixture =
    canEditSelection && selectedFixtures.size === 1
      ? plan.fixtures?.find((fixture) => selectedFixtures.has(fixture.id))
      : undefined;
  const selectedLabel =
    canEditSelection && selectedLabels.size === 1
      ? plan.labels?.find((label) => selectedLabels.has(label.id))
      : undefined;
  const selectedStair =
    canEditSelection && selectedStairs.size === 1
      ? plan.stairs?.find(({ id }) => selectedStairs.has(id))
      : undefined;
  const selectedCabinet =
    (tool === "select" || tool === "cabinets") &&
    count === 1 &&
    selectedCabinets.size === 1
      ? plan.cabinets?.find(({ id }) => selectedCabinets.has(id))
      : undefined;
  const actions =
    tool === "select"
      ? selectionActions(
          plan,
          selectedWalls,
          selectedItems,
          selectedLabels,
          selectedFixtures,
          selectedOutlines,
          selectedStairs,
          selectedCabinets,
        )
      : [];

  if (
    tool !== "wall" &&
    !(tool === "stairs" && stairDraw?.connection) &&
    !(tool === "cabinets" && selectedCabinet) &&
    (tool !== "select" || isEditingLabel || (!room && !count))
  ) {
    return null;
  }

  return (
    <FloatingBar aria-label="Properties" className={styles.properties}>
      <section aria-label="Properties" className={styles.fields}>
        <div className={styles.bar}>
          {tool === "wall" && <ThicknessOptions />}
          {tool === "stairs" && <StairDrawOptions />}
          {selectedCabinet && (
            <CabinetOptions
              key={selectedCabinet.id}
              run={selectedCabinet}
              system={system}
            />
          )}
          {selectedStair && (
            <StairOptions
              key={selectedStair.id}
              stair={selectedStair}
              system={system}
            />
          )}
          {room && tool === "select" && (
            <RoomNameOptions
              key={`${room.labelPoint.x},${room.labelPoint.y}`}
              name={
                resolveRoomNames(rooms, plan.roomNames).get(room)?.name ?? ""
              }
            />
          )}
          {selectedLabel && (
            <Button
              onClick={() =>
                flushSync(() =>
                  setLabelEditor({
                    id: selectedLabel.id,
                    position: selectedLabel.position,
                  }),
                )
              }
            >
              <Pencil size={ICON_SIZE} aria-hidden="true" />
              Edit text
            </Button>
          )}

          {selectedWall && (
            // Key by id so a different selection resets the field's local draft.
            <LengthField
              key={selectedWall.id}
              id="wall-length-input"
              label="Length"
              lengthCm={getWallLength(selectedWall)}
              minCm={MIN_WALL_LENGTH}
              system={system}
              onCommit={(length) =>
                setWallLength(length, useApp.getState().wallLengthEdit?.anchor)
              }
              renderControls={(length) => (
                <WallResizeControls wall={selectedWall} length={length} />
              )}
            />
          )}

          {selectedOpening && (
            // Key by id so switching selection resets the field's local draft.
            <Fragment key={selectedOpening.id}>
              <LengthField
                id="opening-width-input"
                label="Width"
                lengthCm={selectedOpening.wallAttach.length}
                minCm={MIN_OPENING_WIDTH}
                system={system}
                onCommit={setOpeningWidth}
                describedBy={widthError ? "opening-width-error" : undefined}
              />
              {widthError && (
                <OpeningEditNotice
                  id="opening-width-error"
                  message={widthError}
                />
              )}
            </Fragment>
          )}

          {selectedFixture && selectedFixture.type !== "toilet" && (
            <Fragment key={selectedFixture.id}>
              <LengthField
                id="fixture-width-input"
                label="Width"
                lengthCm={fixtureWidth(selectedFixture)}
                minCm={MIN_FIXTURE_DIMENSION}
                system={system}
                precise
                onCommit={(width) =>
                  updateFixture(selectedFixture.id, { width })
                }
                renderDraft={(length) => (
                  <FixtureResizeDraft
                    plan={plan}
                    fixture={selectedFixture}
                    dimension="width"
                    length={length}
                  />
                )}
              />
              <LengthField
                id="fixture-depth-input"
                label="Depth"
                lengthCm={selectedFixture.depth}
                minCm={MIN_FIXTURE_DIMENSION}
                system={system}
                precise
                onCommit={(depth) =>
                  updateFixture(selectedFixture.id, { depth })
                }
                renderDraft={(length) => (
                  <FixtureResizeDraft
                    plan={plan}
                    fixture={selectedFixture}
                    dimension="depth"
                    length={length}
                  />
                )}
              />
            </Fragment>
          )}
          {selectedFixture?.type === "shower" && (
            <label className={styles.optionSwitch}>
              <input
                type="checkbox"
                role="switch"
                aria-checked={selectedFixture.enclosure ?? false}
                checked={selectedFixture.enclosure ?? false}
                onChange={(event) =>
                  updateFixture(selectedFixture.id, {
                    enclosure: event.target.checked,
                  })
                }
              />
              Enclosure
            </label>
          )}
          {actions.length > 0 && (
            <SelectionActionButtons
              actions={actions}
              onDuplicate={
                selectedFixture && (() => duplicateFixture(selectedFixture.id))
              }
              onReverseStair={
                selectedStair &&
                (() =>
                  updateStair(selectedStair.id, {
                    kind: "reverse",
                  }))
              }
            />
          )}
        </div>
      </section>
    </FloatingBar>
  );
}

function FixtureResizeDraft({
  plan,
  fixture,
  dimension,
  length,
}: {
  plan: Plan;
  fixture: Fixture;
  dimension: "width" | "depth";
  length: number | null;
}) {
  const setPreview = useApp((s) => s.setFixtureResizePreview);
  const preview = useMemo(
    () =>
      length === null
        ? null
        : previewFixtureResize(plan, fixture, { [dimension]: length }),
    [plan, fixture, dimension, length],
  );
  useLayoutEffect(() => {
    if (!preview) return;
    setPreview(preview);
    return () => {
      if (useApp.getState().fixtureResizePreview === preview) setPreview(null);
    };
  }, [preview, setPreview]);
  return null;
}

/**
 * Selection controls for mouse and touch. Actions with keyboard shortcuts
 * share the same store commands, so either input creates one undo step.
 */
function SelectionActionButtons({
  actions,
  onDuplicate,
  onReverseStair,
}: {
  actions: SelectionAction[];
  onDuplicate?: () => void;
  onReverseStair?: () => void;
}) {
  const deleteSelected = useApp((s) => s.deleteSelected);
  const toggleHinge = useApp((s) => s.toggleSelectedDoorHingeEdge);
  const toggleSwing = useApp((s) => s.toggleSelectedDoorSwingSide);

  // Icon-only, so each needs an explicit accessible name; the tooltip names the
  // accelerator too, so the bar teaches the shortcut instead of replacing it.
  const config: Record<
    SelectionAction,
    {
      label: string;
      title: string;
      icon: React.ReactNode;
      onClick?: () => void;
    }
  > = {
    remove: {
      label: "Remove",
      title: "Remove (Delete)",
      icon: <Trash2 size={ICON_SIZE} />,
      onClick: deleteSelected,
    },
    // The hinge moves along the wall, the swing flips across it — hence one
    // glyph mirrored on two axes. Both families name the *split*, not the line
    // they draw: `…Horizontal` splits the square left/right about a vertical
    // dashed centerline (along the wall), `…Vertical` splits it top/bottom
    // about a horizontal one (across the wall), exactly as `FlipHorizontal2` /
    // `FlipVertical2` read before them. Keep them a pair — that axis contrast
    // is the only thing telling two 18px icon-only buttons apart.
    hinge: {
      label: "Toggle hinge",
      title: "Toggle hinge (H)",
      icon: <SquareCenterlineDashedHorizontal size={ICON_SIZE} />,
      onClick: toggleHinge,
    },
    swing: {
      label: "Toggle swing",
      title: "Toggle swing (S)",
      icon: <SquareCenterlineDashedVertical size={ICON_SIZE} />,
      onClick: toggleSwing,
    },
    duplicate: {
      label: "Duplicate",
      title: "Duplicate",
      icon: <Copy size={ICON_SIZE} />,
      onClick: onDuplicate,
    },
    "reverse-stair": {
      label: "Reverse direction",
      title: "Reverse direction",
      icon: <ArrowLeftRight size={ICON_SIZE} aria-hidden="true" />,
      onClick: onReverseStair,
    },
  };

  return (
    <div className={styles.actions}>
      {actions.map((action) => {
        const { label, title, icon, onClick } = config[action];
        return (
          <button
            key={action}
            type="button"
            className={styles.actionButton}
            aria-label={label}
            title={title}
            onClick={onClick}
          >
            {icon}
          </button>
        );
      })}
    </div>
  );
}

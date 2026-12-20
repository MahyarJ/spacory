import {
  hasSelectedDoor,
  isWallOnlySelection,
  selectionCount,
} from "@app/selection";
import { selectOpeningForProperties, useApp } from "@app/store";
import { isValidOutline } from "@geometry/outlines";
import { Button } from "@ui/Button";
import styles from "./HintBar.module.css";
import { OpeningEditNotice } from "./OpeningEditNotice";

export function HintBar() {
  const tool = useApp((s) => s.tool);
  const outlineDraft = useApp((s) => s.outlineDraft);
  const finishOutline = useApp((s) => s.finishOutline);
  const selectedOutlines = useApp((s) => s.selectedOutlines);
  const stairDraw = useApp((s) => s.stairDraw);
  const selectedStairs = useApp((s) => s.selectedStairs);
  const selectedCabinets = useApp((s) => s.selectedCabinets);
  const selW = useApp((s) => s.selectedWalls);
  const selI = useApp((s) => s.selectedItems);
  const selectedLabels = useApp((s) => s.selectedLabels);
  const selectedFixtures = useApp((s) => s.selectedFixtures);
  const labelEditor = useApp((s) => s.labelEditor);
  const plan = useApp((s) => s.plan);

  const openingEditError = useApp((s) => s.openingEditError);
  const widthTargetId = useApp((s) => selectOpeningForProperties(s)?.id);
  const toolbarError =
    openingEditError &&
    (openingEditError.openingId === undefined ||
      openingEditError.openingId !== widthTargetId)
      ? openingEditError
      : null;

  const count = selectionCount(
    selW,
    selI,
    selectedLabels,
    selectedFixtures,
    selectedOutlines,
    selectedStairs,
    selectedCabinets,
  );
  const labelsOnly = count === selectedLabels.size;
  const fixturesOnly =
    selectedFixtures.size > 0 && count === selectedFixtures.size;
  const wallsOnly = isWallOnlySelection(
    selW,
    selI,
    selectedLabels,
    selectedFixtures,
    selectedOutlines,
    selectedStairs,
    selectedCabinets,
  );
  const isDoorSelected = hasSelectedDoor(plan, selI);

  let text: React.ReactNode = null;

  if (labelEditor?.id) {
    text = (
      <span>
        Press <kbd>Enter</kbd> or tap away to finish. Clear the text to remove
        the label.
      </span>
    );
  } else if (tool === "select") {
    if (count === 1 && selectedOutlines.size) {
      text = (
        <span>
          Drag a segment or use <kbd>Arrows</kbd> to move. Drag a handle to move
          a point.
        </span>
      );
    } else if (count === 1 && selectedStairs.size) {
      text = (
        <span>
          Drag the stair or use <kbd>Arrows</kbd> to move. Drag an endpoint or a
          landing handle to adjust it.
        </span>
      );
    } else if (count > 0) {
      text = (
        <span>
          {labelsOnly && (
            <>
              Drag to move. {count === 1 && "Click or tap again to edit. "}
              Choose <strong>Remove</strong> or press{" "}
            </>
          )}
          {fixturesOnly && (
            <>
              Drag or use <kbd>Arrows</kbd> to move{" · "}
            </>
          )}
          {wallsOnly && (
            <>
              <kbd>[</kbd> <kbd>]</kbd> adjust wall thickness{" · "}
            </>
          )}
          {(selectedOutlines.size > 0 ||
            selectedStairs.size > 0 ||
            selectedCabinets.size > 0) && (
            <>
              Drag or use <kbd>Arrows</kbd> to move{" · "}
            </>
          )}
          {isDoorSelected && (
            <>
              <kbd>H</kbd> toggle hinge{" · "}
              <kbd>S</kbd> toggle swing{" · "}
            </>
          )}
          <kbd>Delete</kbd>
          {labelsOnly ? "." : fixturesOnly ? " to remove" : " remove selection"}
        </span>
      );
    }
  } else if (tool === "sink") {
    text = (
      <span>
        Click or tap near a wall face to place a sink, or place it inside
        cabinets.
      </span>
    );
  } else if (tool === "toilet" || tool === "shower") {
    text = <span>Click or tap near a wall face to place the fixture.</span>;
  } else if (tool === "hob") {
    text = <span>Click or tap inside a cabinet run to place the cooktop.</span>;
  } else if (tool === "electrical") {
    text = (
      <span>
        Click or tap inside cabinets, near a wall face, or in open space.
      </span>
    );
  } else if (tool === "label") {
    text = (
      <span>
        Tap the canvas to place a label. Press <kbd>Enter</kbd> to save, tap
        another spot to save and place another, or choose{" "}
        <strong>Select</strong> to finish.
      </span>
    );
  } else if (tool === "outline") {
    const canClose = isValidOutline(outlineDraft, true);
    text = outlineDraft.length ? (
      <>
        <span>
          {canClose && "Return to the first point to close. "}
          Press <kbd>Esc</kbd> or choose <strong>Outline</strong> again to
          finish open.
        </span>
        {canClose && (
          <Button
            className={styles.closeOutline}
            onClick={() => finishOutline(true)}
          >
            Close outline
          </Button>
        )}
      </>
    ) : (
      <span>Click or tap to start an outline.</span>
    );
  } else if (tool === "stairs") {
    text = stairDraw?.connection ? (
      <span>
        Place the next point ahead to continue or to the side to turn. Press{" "}
        <kbd>Esc</kbd> to finish.
      </span>
    ) : (
      <span>
        Click, tap or drag to draw. Start at a marked stair end to continue it.
      </span>
    );
  } else if (tool === "cabinets") {
    text = (
      <span>
        Click or tap both ends of a back edge, or drag to draw. Press{" "}
        <kbd>Esc</kbd> to cancel.
      </span>
    );
  } else if (tool === "wall") {
    text = (
      <span>Click to start, click again to end a wall. Use grid snapping.</span>
    );
  } else if (tool === "window" || tool === "door") {
    text = <span>Click start and end along a wall to add a {tool}.</span>;
  }

  return (
    <>
      {text && <div className={styles.hintbar}>{text}</div>}
      {toolbarError && <OpeningEditNotice message={toolbarError.message} />}
    </>
  );
}

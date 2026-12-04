import {
  hasSelectedDoor,
  isWallOnlySelection,
  selectionCount,
} from "@app/selection";
import { useApp } from "@app/store";
import { isValidOutline } from "@geometry/outlines";
import { Button } from "@ui/Button";
import styles from "./HintBar.module.css";

export function HintBar() {
  const tool = useApp((s) => s.tool);
  const outlineDraft = useApp((s) => s.outlineDraft);
  const finishOutline = useApp((s) => s.finishOutline);
  const selectedOutlines = useApp((s) => s.selectedOutlines);
  const stairDraw = useApp((s) => s.stairDraw);
  const selectedStairs = useApp((s) => s.selectedStairs);
  const selW = useApp((s) => s.selectedWalls);
  const selI = useApp((s) => s.selectedItems);
  const selectedLabels = useApp((s) => s.selectedLabels);
  const selectedFixtures = useApp((s) => s.selectedFixtures);
  const labelEditor = useApp((s) => s.labelEditor);
  const plan = useApp((s) => s.plan);

  const count = selectionCount(
    selW,
    selI,
    selectedLabels,
    selectedFixtures,
    selectedOutlines,
    selectedStairs,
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
          {(selectedOutlines.size > 0 || selectedStairs.size > 0) && (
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
    text = <span>Click or tap near a wall face to place a sink.</span>;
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
    text = stairDraw?.turn ? (
      <span>Draw the outgoing flight on either side of the stair.</span>
    ) : stairDraw?.connection ? (
      <span>
        Continue straight or choose a landing. Press <kbd>Esc</kbd> to finish.
      </span>
    ) : (
      <span>
        Click, tap or drag to draw. Start at a marked stair end to continue it.
      </span>
    );
  } else if (tool === "wall") {
    text = (
      <span>Click to start, click again to end a wall. Use grid snapping.</span>
    );
  } else if (tool === "window" || tool === "door") {
    text = <span>Click start and end along a wall to add a {tool}.</span>;
  }

  return text ? <div className={styles.hintbar}>{text}</div> : null;
}

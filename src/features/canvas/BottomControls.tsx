import { useApp } from "@app/store";
import {
  type CanvasViewport,
  MAX_SCALE,
  MIN_SCALE,
  zoomView,
} from "@app/viewport";
import { Button, IconButton } from "@ui/Button";
import { ICON_SIZE } from "@ui/constants";
import { FloatingBar } from "@ui/FloatingBar";
import { createPlanLabelMeasurer } from "@ui/planLabelMeasurer";
import { Maximize, Minus, Plus, Redo2, Undo2 } from "lucide-react";
import styles from "./BottomControls.module.css";

const ZOOM_STEP = 1.25;

export function BottomControls({
  getClearViewport,
}: {
  getClearViewport?: () => CanvasViewport | undefined;
}) {
  const view = useApp((s) => s.view);
  const undo = useApp((s) => s.undo);
  const redo = useApp((s) => s.redo);

  const zoom = (factor: number) => {
    const { canvasSize, setView } = useApp.getState();
    setView((current) =>
      zoomView(current, factor, {
        x: canvasSize.width / 2,
        y: canvasSize.height / 2,
      }),
    );
  };

  const fit = () => {
    useApp.getState().fitView(createPlanLabelMeasurer(), getClearViewport?.());
  };

  return (
    <div className={styles.bottomControls}>
      <FloatingBar aria-label="Canvas view">
        <IconButton
          className={styles.zoomOut}
          label="Zoom out"
          disabled={view.scale <= (view.minScale ?? MIN_SCALE)}
          onClick={() => zoom(1 / ZOOM_STEP)}
        >
          <Minus size={ICON_SIZE} aria-hidden="true" />
        </IconButton>
        <span className={styles.zoomLevel} title="Zoom level">
          {view.scale < 0.01 ? "<1" : Math.round(view.scale * 100)}%
        </span>
        <IconButton
          className={styles.zoomIn}
          label="Zoom in"
          disabled={view.scale >= MAX_SCALE}
          onClick={() => zoom(ZOOM_STEP)}
        >
          <Plus size={ICON_SIZE} aria-hidden="true" />
        </IconButton>
        <Button
          variant="text"
          className={styles.fit}
          aria-label="Fit plan in view"
          title="Fit plan in view"
          onClick={fit}
        >
          <Maximize size={ICON_SIZE} aria-hidden="true" />
          <span className={styles.fitLabel}>Fit</span>
        </Button>
      </FloatingBar>
      <FloatingBar aria-label="Edit history">
        <IconButton label="Undo" onClick={undo}>
          <Undo2 size={ICON_SIZE} aria-hidden="true" />
        </IconButton>
        <IconButton label="Redo" onClick={redo}>
          <Redo2 size={ICON_SIZE} aria-hidden="true" />
        </IconButton>
      </FloatingBar>
    </div>
  );
}

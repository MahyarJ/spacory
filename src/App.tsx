import type { CanvasViewport } from "@app/viewport";
import { BottomControls } from "@features/canvas/BottomControls";
import { FloorPlan } from "@features/canvas/FloorPlan";
import { ProjectActions } from "@features/toolbar/ProjectActions";
import { PropertiesPanel } from "@features/toolbar/properties/PropertiesPanel";
import { Toolbar } from "@features/toolbar/Toolbar";
import { useCallback, useRef } from "react";
import styles from "./App.module.css";

export default function App() {
  const app = useRef<HTMLDivElement>(null);
  const clearArea = useRef<HTMLDivElement>(null);
  const getClearViewport = useCallback((): CanvasViewport | undefined => {
    const canvas = app.current?.getBoundingClientRect();
    const area = clearArea.current?.getBoundingClientRect();
    if (!canvas || !area || area.height <= 0) return;
    return {
      width: canvas.width,
      height: area.height,
      top: area.top - canvas.top,
    };
  }, []);

  return (
    <div className={styles.app} ref={app}>
      <Toolbar />
      <div className={styles.clearArea} ref={clearArea}>
        <div className={styles.canvas}>
          <FloorPlan getClearViewport={getClearViewport} />
        </div>
      </div>
      <div className={styles.footer}>
        <div className={styles.footerActions}>
          <BottomControls getClearViewport={getClearViewport} />
          <ProjectActions />
        </div>
        <PropertiesPanel />
      </div>
    </div>
  );
}

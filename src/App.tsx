import { BottomControls } from "@features/canvas/BottomControls";
import { FloorPlan } from "@features/canvas/FloorPlan";
import { Toolbar } from "@features/toolbar/Toolbar";
import styles from "./App.module.css";

export default function App() {
  return (
    <div className={styles.app}>
      <div className={styles.topControls} data-canvas-top-controls>
        <Toolbar />
      </div>
      <FloorPlan />
      <BottomControls />
    </div>
  );
}

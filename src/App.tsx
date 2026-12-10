import { BottomControls } from "@features/canvas/BottomControls";
import { FloorPlan } from "@features/canvas/FloorPlan";
import { ProjectActions } from "@features/toolbar/ProjectActions";
import { PropertiesPanel } from "@features/toolbar/properties/PropertiesPanel";
import { Toolbar } from "@features/toolbar/Toolbar";
import styles from "./App.module.css";

export default function App() {
  return (
    <div className={styles.app}>
      <Toolbar />
      <ProjectActions />
      <PropertiesPanel />
      <FloorPlan />
      <BottomControls />
    </div>
  );
}

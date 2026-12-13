import { useApp } from "@app/store";
import { CanvasControls } from "@features/canvas/CanvasControls";
import { FloorPlan } from "@features/canvas/FloorPlan";
import { DrawingTools } from "@features/toolbar/DrawingTools";
import { ProjectActions } from "@features/toolbar/ProjectActions";
import { PropertiesPanel } from "@features/toolbar/properties/PropertiesPanel";
import { registerPlanTools } from "@features/webmcp/planTools";
import { useEffect } from "react";
import styles from "./App.module.css";

export default function App() {
  const projectRevision = useApp((s) => s.projectRevision);
  useEffect(() => registerPlanTools(projectRevision), [projectRevision]);

  return (
    <div className={styles.app}>
      <DrawingTools />
      <ProjectActions />
      <PropertiesPanel />
      <FloorPlan />
      <CanvasControls />
    </div>
  );
}

import { DrawingTools } from "./DrawingTools";
import { HintBar } from "./HintBar";
import styles from "./Toolbar.module.css";

export function Toolbar() {
  return (
    <div className={styles.toolbar}>
      <div className={styles.editorTools}>
        <h1 className={styles.wordmark} aria-label="Spacory">
          S
        </h1>
        <div className={styles.drawing}>
          <DrawingTools className={styles.tools} />
          <div className={styles.hint}>
            <HintBar />
          </div>
        </div>
      </div>
    </div>
  );
}

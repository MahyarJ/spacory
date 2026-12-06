import type { CabinetRun, MeasurementSystem } from "@app/schema";
import { useApp } from "@app/store";
import { getWallLength } from "@geometry/wall";
import { LengthField } from "./LengthField";
import styles from "./PropertiesPanel.module.css";

export function CabinetOptions({
  run,
  system,
}: {
  run: CabinetRun;
  system: MeasurementSystem;
}) {
  const updateCabinet = useApp((s) => s.updateCabinet);
  return (
    <>
      <LengthField
        id="cabinet-length"
        label="Length"
        lengthCm={getWallLength(run)}
        minCm={0}
        system={system}
        precise
        onCommit={(length) => updateCabinet(run.id, { length })}
      />
      <LengthField
        id="cabinet-depth"
        label="Depth"
        lengthCm={run.depth}
        minCm={0}
        system={system}
        precise
        onCommit={(depth) => updateCabinet(run.id, { depth })}
      />
      <label className={styles.cabinetSwitch}>
        <input
          type="checkbox"
          role="switch"
          aria-checked={run.upperCabinets}
          checked={run.upperCabinets}
          onChange={(event) =>
            updateCabinet(run.id, { upperCabinets: event.target.checked })
          }
        />
        Upper cabinets
      </label>
    </>
  );
}

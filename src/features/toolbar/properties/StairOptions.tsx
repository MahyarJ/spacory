import type { MeasurementSystem, StairFlight } from "@app/schema";
import { useApp } from "@app/store";
import {
  getStairRun,
  isValidTreadCount,
  MAX_STAIR_TREADS,
  MIN_STAIR_DIMENSION,
} from "@geometry/stairs";
import { useRef, useState } from "react";
import { parseDraft } from "./draftField";
import { LengthField } from "./LengthField";
import styles from "./PropertiesPanel.module.css";
import { useCommitOnClickAway } from "./useCommitOnClickAway";

export function StairOptions({
  stair,
  system,
}: {
  stair: StairFlight;
  system: MeasurementSystem;
}) {
  const update = useApp((s) => s.updateStair);
  return (
    <>
      <LengthField
        id="stair-width-input"
        label="Flight width"
        lengthCm={stair.width}
        minCm={MIN_STAIR_DIMENSION}
        system={system}
        onCommit={(width) => update(stair.id, { width })}
      />
      <LengthField
        id="stair-run-input"
        label="Run length"
        lengthCm={getStairRun(stair)}
        minCm={MIN_STAIR_DIMENSION}
        system={system}
        onCommit={(run) => update(stair.id, { run })}
      />
      <TreadCountField
        count={stair.treadCount}
        onCommit={(treadCount) => update(stair.id, { treadCount })}
      />
    </>
  );
}

function TreadCountField({
  count,
  onCommit,
}: {
  count: number;
  onCommit: (count: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const dirty = useRef(false);
  const finish = () => {
    dirty.current = false;
    setDraft(null);
  };
  const commit = () => {
    if (!dirty.current) return;
    const value = parseDraft(draft ?? "", 1);
    finish();
    if (value !== null && value !== count && isValidTreadCount(value))
      onCommit(value);
  };
  const fieldRef = useCommitOnClickAway(commit);

  return (
    <form
      className={styles.optionGroup}
      ref={fieldRef}
      noValidate
      onBlur={commit}
      onSubmit={(event) => {
        event.preventDefault();
        commit();
      }}
    >
      <label htmlFor="stair-treads-input">Tread count</label>
      <input
        id="stair-treads-input"
        className={styles.lengthInput}
        type="number"
        inputMode="numeric"
        min={1}
        max={MAX_STAIR_TREADS}
        step={1}
        value={draft ?? count}
        onChange={(event) => {
          dirty.current = true;
          setDraft(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
          if (event.key === "Escape") finish();
        }}
      />
    </form>
  );
}

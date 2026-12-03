import type { MeasurementSystem, StairFlight } from "@app/schema";
import { useApp } from "@app/store";
import {
  getStairRun,
  isValidTreadCount,
  MAX_STAIR_TREADS,
  MIN_STAIR_DIMENSION,
} from "@geometry/stairs";
import { Button } from "@ui/Button";
import { useRef, useState } from "react";
import { parseDraft } from "./draftField";
import { LengthField } from "./LengthField";
import styles from "./PropertiesPanel.module.css";
import { useCommitOnClickAway } from "./useCommitOnClickAway";

export function StairOptions({
  stair,
  system,
}: {
  stair?: StairFlight;
  system: MeasurementSystem;
}) {
  const defaults = useApp((s) => s.stairDefaults);
  const setDefaults = useApp((s) => s.setStairDefaults);
  const update = useApp((s) => s.updateStair);
  const { width, treadCount } = stair ?? defaults;
  return (
    <>
      <LengthField
        id="stair-width-input"
        label="Flight width"
        lengthCm={width}
        minCm={MIN_STAIR_DIMENSION}
        system={system}
        onCommit={(width) =>
          stair ? update(stair.id, { width }) : setDefaults({ width })
        }
      />
      {stair && (
        <LengthField
          id="stair-run-input"
          label="Run length"
          lengthCm={getStairRun(stair)}
          minCm={MIN_STAIR_DIMENSION}
          system={system}
          onCommit={(run) => update(stair.id, { run })}
        />
      )}
      <TreadCountField
        count={treadCount}
        onCommit={(treadCount) =>
          stair ? update(stair.id, { treadCount }) : setDefaults({ treadCount })
        }
      />
      {stair && (
        <Button
          onClick={() =>
            update(stair.id, { upTo: stair.upTo === "a" ? "b" : "a" })
          }
        >
          Reverse direction
        </Button>
      )}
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

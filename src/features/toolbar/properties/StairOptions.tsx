import { formatSystemLength } from "@app/format";
import type { MeasurementSystem, Staircase } from "@app/schema";
import { useApp } from "@app/store";
import {
  canResizeStairRun,
  fitStairTreads,
  type StairEdit,
  stairTreadCountRange,
} from "@geometry/stairEdits";
import {
  getStairRun,
  isValidTreadCount,
  MAX_STAIR_TREADS,
  MIN_STAIR_DIMENSION,
  stairBranch,
  stairTreadDepth,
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
  stair: Staircase;
  system: MeasurementSystem;
}) {
  const update = useApp((s) => s.updateStair);
  const clearMessage = useApp((s) => s.clearStairMessage);
  const [pickedRun, setPickedRun] = useState("original");
  const runs = [
    ...stairBranch(stair, "a")
      .map(({ run, extension }, index) => ({
        key: `a-${index}`,
        ref: { end: "a" as const, index },
        run,
        landing: extension.landing,
      }))
      .reverse(),
    {
      key: "original",
      ref: { end: "b" as const, index: undefined },
      run: stair,
      landing: undefined,
    },
    ...stairBranch(stair, "b").map(({ run, extension }, index) => ({
      key: `b-${index}`,
      ref: { end: "b" as const, index },
      run,
      landing: extension.landing,
    })),
  ];
  if (stair.upTo === "a") runs.reverse();
  const selected =
    runs.find(({ key }) => key === pickedRun) ??
    runs.find(({ key }) => key === "original")!;
  const { run, ref, landing } = selected;
  const countRange = stairTreadCountRange(stair, run.treadCount);
  const sharedDepth = stairTreadDepth(stair);
  const displayedDepth =
    system === "metric"
      ? `${Number(sharedDepth.toFixed(2))} cm`
      : formatSystemLength(sharedDepth, system);
  const nudgeRun = canResizeStairRun(stair, ref)
    ? (length: number, direction: 1 | -1) =>
        Math.max(
          fitStairTreads(MIN_STAIR_DIMENSION, sharedDepth),
          Math.min(
            MAX_STAIR_TREADS,
            fitStairTreads(length, sharedDepth) + direction,
          ),
        ) * sharedDepth
    : undefined;
  const field = (
    id: string,
    label: string,
    lengthCm: number,
    minCm: number,
    toEdit: (value: number) => StairEdit,
    nudge?: typeof nudgeRun,
  ) => (
    <LengthField
      key={id}
      id={id}
      label={label}
      lengthCm={Number(lengthCm.toFixed(4))}
      minCm={minCm}
      system={system}
      precise
      nudge={nudge}
      onCommit={(value) => update(stair.id, toEdit(value))}
    />
  );
  return (
    <>
      {field(
        "stair-width-input",
        "Flight width",
        stair.width,
        MIN_STAIR_DIMENSION,
        (value) => ({ kind: "width", value }),
      )}
      {runs.length > 1 && (
        <div className={styles.optionGroup}>
          <label htmlFor="stair-flight">Flight</label>
          <select
            id="stair-flight"
            className={styles.flightInput}
            value={selected.key}
            onChange={(event) => {
              setPickedRun(event.target.value);
              clearMessage();
            }}
          >
            {runs.map(({ key }, index) => (
              <option key={key} value={key}>
                Flight {index + 1}
              </option>
            ))}
          </select>
        </div>
      )}
      {field(
        `stair-run-${selected.key}`,
        "Run length",
        getStairRun(run),
        MIN_STAIR_DIMENSION,
        (value) => ({ kind: "run", ref, value }),
        nudgeRun,
      )}
      <TreadCountField
        key={selected.key}
        count={run.treadCount}
        step={countRange.step}
        max={countRange.step * countRange.maxMultiplier}
        onCommit={(value) => update(stair.id, { kind: "count", ref, value })}
      />
      <div className={styles.optionGroup}>
        <span>Tread depth</span>
        <span data-stair-tread-depth>{displayedDepth}</span>
      </div>
      {landing && ref.index !== undefined && (
        <>
          {field(
            `stair-landing-depth-${selected.key}`,
            "Landing depth",
            landing.depth,
            MIN_STAIR_DIMENSION,
            (value) => ({
              kind: "landing",
              ref: { end: ref.end, index: ref.index! },
              dimension: "depth",
              value,
            }),
          )}
          {landing.turn === 180 &&
            field(
              `stair-landing-offset-${selected.key}`,
              "Return offset",
              landing.offset,
              MIN_STAIR_DIMENSION,
              (value) => ({
                kind: "landing",
                ref: { end: ref.end, index: ref.index! },
                dimension: "offset",
                value,
              }),
            )}
        </>
      )}
    </>
  );
}

function TreadCountField({
  count,
  step,
  max,
  onCommit,
}: {
  count: number;
  step: number;
  max: number;
  onCommit: (count: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const dirty = useRef(false);
  const finish = () => {
    dirty.current = false;
    setDraft(null);
  };
  const commit = () => {
    if (!dirty.current || draft === null) return;
    const next = parseDraft(draft, 1);
    finish();
    if (next !== null && next !== count && isValidTreadCount(next))
      onCommit(next);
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
        min={step}
        max={max}
        step={step}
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

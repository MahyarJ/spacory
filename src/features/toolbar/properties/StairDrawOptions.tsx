import { formatSystemLength } from "@app/format";
import { useApp } from "@app/store";
import { SegmentedControl } from "@features/toolbar/SegmentedControl";
import {
  previewStairDraw,
  resolveStairConnection,
  sameStairPoint,
} from "@geometry/stairEdits";
import {
  getStairRun,
  MIN_STAIR_DIMENSION,
  stairExtensionKey,
  stairTerminal,
} from "@geometry/stairs";
import { LengthField } from "./LengthField";
import styles from "./PropertiesPanel.module.css";

export function StairDrawOptions() {
  const draw = useApp((s) => s.stairDraw);
  const plan = useApp((s) => s.plan);
  const message = useApp((s) => s.stairMessage);
  const setDraw = useApp((s) => s.setStairDraw);
  const place = useApp((s) => s.placeStairAddition);
  if (!draw) return null;
  const connection = resolveStairConnection(plan, draw);
  const result =
    draw.target && !sameStairPoint(draw.point, draw.target)
      ? previewStairDraw(plan, draw, draw.target)
      : undefined;
  const addition = result && "stair" in result ? result : undefined;
  const end = connection?.end ?? "b";
  const run = addition && stairTerminal(addition.stair, end);
  const landing = addition?.stair[stairExtensionKey(end)]?.at(-1)?.landing;
  const width = connection?.stair.width;
  const system = plan.meta.measurementSystem;
  let status = result && "error" in result ? result.error : message;
  if (!status) {
    if (draw.connection && !connection)
      status =
        "The stair end changed. Drawing from this point starts a new stair.";
    else if (addition?.changedIncoming)
      status =
        "This landing shortens the incoming flight. Confirm to apply the change.";
    else if (run)
      status = `${run.treadCount} treads · ${formatSystemLength(getStairRun(run), system)}`;
  }

  return (
    <>
      {connection && (
        <SegmentedControl
          label="Continue staircase"
          options={[
            { value: "straight", label: "Straight" },
            { value: "90", label: "90° landing" },
            { value: "180", label: "180° landing" },
          ]}
          value={draw.turn ? String(draw.turn) : "straight"}
          onChange={(value) =>
            setDraw({
              point: draw.point,
              connection: draw.connection,
              target: draw.target,
              turn:
                value === "straight" ? undefined : value === "90" ? 90 : 180,
            })
          }
        />
      )}
      {draw.turn && width !== undefined && (
        <>
          <LengthField
            id="stair-draw-landing-depth"
            label="Landing depth"
            system={system}
            minCm={MIN_STAIR_DIMENSION}
            lengthCm={draw.depth ?? landing?.depth ?? width}
            onCommit={(depth) => setDraw({ ...draw, depth })}
          />
          {draw.turn === 180 && (
            <LengthField
              id="stair-draw-return-offset"
              label="Return offset"
              system={system}
              minCm={MIN_STAIR_DIMENSION}
              lengthCm={
                draw.offset ?? (landing?.turn === 180 ? landing.offset : width)
              }
              onCommit={(offset) => setDraw({ ...draw, offset })}
            />
          )}
        </>
      )}
      {status && <span role="status">{status}</span>}
      {draw.confirmation && (
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.actionButton}
            disabled={!addition}
            onClick={() => place(draw.target!, draw.confirmation!.finish, true)}
          >
            Confirm landing
          </button>
          <button
            type="button"
            className={styles.actionButton}
            onClick={() =>
              setDraw({ point: draw.point, connection: draw.connection })
            }
          >
            Cancel turn
          </button>
        </div>
      )}
      <button
        type="button"
        className={styles.actionButton}
        onClick={() => setDraw(null)}
      >
        Finish stair
      </button>
    </>
  );
}

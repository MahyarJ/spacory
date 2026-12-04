import { formatSystemLength } from "@app/format";
import { useApp } from "@app/store";
import {
  previewStairDraw,
  resolveStairConnection,
  sameStairPoint,
} from "@geometry/stairEdits";
import {
  getStairRun,
  MIN_STAIR_DIMENSION,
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
  if (!draw) return message && <span role="status">{message}</span>;
  const connection = resolveStairConnection(plan, draw);
  const result =
    draw.target && !sameStairPoint(draw.point, draw.target)
      ? previewStairDraw(plan, draw, draw.target)
      : undefined;
  const addition = result && "stair" in result ? result : undefined;
  const end = connection?.end ?? "b";
  const run = addition && stairTerminal(addition.stair, end);
  const natural =
    !addition && draw.target && draw.landingDimensions
      ? previewStairDraw(
          plan,
          { ...draw, landingDimensions: undefined },
          draw.target,
        )
      : undefined;
  const landing =
    addition?.landing ??
    (natural && "stair" in natural ? natural.landing : undefined);
  const dimensions =
    draw.landingDimensions?.turn === landing?.turn
      ? draw.landingDimensions
      : undefined;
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
      status = [
        landing && `${landing.turn}° landing`,
        `${run.treadCount} treads`,
        formatSystemLength(getStairRun(run), system),
      ]
        .filter(Boolean)
        .join(" · ");
  }

  return (
    <>
      {landing && (
        <>
          <LengthField
            id="stair-draw-landing-depth"
            label="Landing depth"
            system={system}
            minCm={MIN_STAIR_DIMENSION}
            lengthCm={dimensions?.depth ?? landing.depth}
            onCommit={(depth) =>
              setDraw({
                ...draw,
                landingDimensions: {
                  turn: landing.turn,
                  depth,
                  offset: dimensions?.offset,
                },
              })
            }
          />
          {landing.turn === 180 && (
            <LengthField
              id="stair-draw-return-offset"
              label="Return offset"
              system={system}
              minCm={MIN_STAIR_DIMENSION}
              lengthCm={dimensions?.offset ?? landing.offset}
              onCommit={(offset) =>
                setDraw({
                  ...draw,
                  landingDimensions: {
                    turn: landing.turn,
                    depth: landing.depth,
                    offset,
                  },
                })
              }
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

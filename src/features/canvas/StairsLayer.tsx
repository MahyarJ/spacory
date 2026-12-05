import type { Point, Staircase } from "@app/schema";
import { polygonToPoints } from "@geometry/junction";
import {
  type StairRunRef,
  stairHandles,
  stairRunAt,
} from "@geometry/stairEdits";
import {
  getStairFootprint,
  getStairGeometry,
  STAIR_TREAD_STROKE_WIDTH,
  type StairEnd,
  stairHandleRadius,
  stairTerminal,
} from "@geometry/stairs";

function StairLines({ lines }: { lines: Point[][] }) {
  return lines.map((line) => {
    const points = polygonToPoints(line);
    return <polyline key={points} points={points} />;
  });
}

export function StairSymbol({
  stair,
  selected = false,
  activeFlight,
  draft = false,
  additionEnd,
  showDirection = true,
  scale,
}: {
  stair: Staircase;
  selected?: boolean;
  activeFlight?: StairRunRef;
  draft?: boolean;
  additionEnd?: StairEnd;
  showDirection?: boolean;
  scale: number;
}) {
  const { footprint, boundary, treads, joins, arrow } = getStairGeometry(
    stair,
    additionEnd,
  );
  const narrow = Math.max(STAIR_TREAD_STROKE_WIDTH, 0.65 / scale);
  const highlightedRun =
    activeFlight && (stair.before?.length || stair.after?.length)
      ? (stairRunAt(stair, activeFlight) ?? stair)
      : undefined;
  return (
    <g
      data-stair-id={draft ? undefined : stair.id}
      data-stair-draft={draft || undefined}
      data-stair-selected={selected || undefined}
      fill="none"
      stroke={selected || draft ? "var(--sp-accent)" : "var(--sp-wall)"}
      strokeWidth={2 * narrow}
      strokeLinecap="round"
      strokeLinejoin="round"
      pointerEvents="none"
    >
      {highlightedRun && (
        <polygon
          data-stair-part="active-flight"
          points={polygonToPoints(
            getStairFootprint({ ...highlightedRun, width: stair.width }),
          )}
          fill="var(--sp-accent)"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      {boundary.length ? (
        <g data-stair-part="footprint">
          <StairLines lines={boundary} />
        </g>
      ) : (
        <polygon
          data-stair-part="footprint"
          points={polygonToPoints(footprint)}
        />
      )}
      <g data-stair-part="treads" strokeWidth={narrow}>
        <StairLines lines={treads} />
      </g>
      {joins.length > 0 && (
        <g data-stair-part="joins" strokeWidth={narrow}>
          <StairLines lines={joins} />
        </g>
      )}
      {showDirection && (
        <g
          data-stair-part="direction"
          strokeWidth={Math.min(narrow, arrow.radius)}
        >
          <circle cx={arrow.tail.x} cy={arrow.tail.y} r={arrow.radius} />
          <polyline points={polygonToPoints(arrow.shaft)} />
          <polyline points={polygonToPoints(arrow.head)} />
        </g>
      )}
    </g>
  );
}

export function StairsLayer({
  stairs,
  selected,
  activeFlight,
  preview,
  draftRouteId,
  scale,
}: {
  stairs?: Staircase[];
  selected: ReadonlySet<string>;
  activeFlight?: StairRunRef;
  preview?: Staircase;
  draftRouteId?: string;
  scale: number;
}) {
  if (!stairs?.length) return null;
  return (
    <g data-layer="stairs">
      {stairs.map((stair) => (
        <StairSymbol
          key={stair.id}
          scale={scale}
          stair={preview?.id === stair.id ? preview : stair}
          selected={selected.has(stair.id)}
          activeFlight={selected.has(stair.id) ? activeFlight : undefined}
          showDirection={stair.id !== draftRouteId}
        />
      ))}
    </g>
  );
}

export function StairEndpointHandles({
  stair,
  scale,
}: {
  stair: Staircase;
  scale: number;
}) {
  return (
    <g data-layer="stair-endpoint-handles" pointerEvents="none">
      {stairHandles(stair).map(({ ref, run, point }) => {
        const radius = stairHandleRadius(run, scale);
        if ("join" in ref && ref.join !== undefined) {
          const half = (radius * 2) / 3;
          return (
            <rect
              key={`${ref.end}-join-${ref.join}`}
              data-stair-handle="join"
              x={point.x - half}
              y={point.y - half}
              width={half * 2}
              height={half * 2}
              fill="var(--sp-bg)"
              stroke="var(--sp-accent)"
              strokeWidth={radius / 3}
            />
          );
        }
        const key =
          "resize" in ref
            ? `${ref.resize.end}-resize-${ref.resize.index ?? "original"}`
            : `${ref.end}-end`;
        return (
          <circle
            key={key}
            data-stair-handle={"resize" in ref ? "resize" : "endpoint"}
            cx={point.x}
            cy={point.y}
            r={(5 * radius) / 6}
            fill="var(--sp-bg)"
            stroke="var(--sp-accent)"
            strokeWidth={radius / 3}
          />
        );
      })}
    </g>
  );
}

export function StairContinuationHandles({
  stairs,
  scale,
}: {
  stairs?: readonly Staircase[];
  scale: number;
}) {
  return (
    <g data-layer="stair-continuation-points" pointerEvents="none">
      {stairs?.flatMap((stair) =>
        (["a", "b"] as const).map((end) => {
          const point = stairTerminal(stair, end).b;
          return (
            <circle
              key={`${stair.id}-${end}`}
              cx={point.x}
              cy={point.y}
              r={4 / scale}
              fill="var(--sp-bg)"
              stroke="var(--sp-accent)"
              strokeWidth={1.5 / scale}
            />
          );
        }),
      )}
    </g>
  );
}

export function StairDrawMarkers({
  start,
  confirmation,
  scale,
}: {
  start?: Point;
  confirmation?: Point;
  scale: number;
}) {
  return (
    <>
      {confirmation && (
        <circle
          data-stair-confirm-point
          cx={confirmation.x}
          cy={confirmation.y}
          r={5 / scale}
          stroke="var(--sp-accent)"
          strokeWidth={2 / scale}
          fill="var(--sp-bg)"
          pointerEvents="none"
        />
      )}
      {start && (
        <circle
          data-stair-start
          cx={start.x}
          cy={start.y}
          r={4 / scale}
          fill="var(--sp-accent)"
          pointerEvents="none"
        />
      )}
    </>
  );
}

import type { Point, Staircase } from "@app/schema";
import { polygonToPoints } from "@geometry/junction";
import { type StairRunRef, stairHandles } from "@geometry/stairEdits";
import {
  getStairGeometry,
  STAIR_TREAD_STROKE_WIDTH,
  type StairEnd,
  stairHandleRadius,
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
  draft = false,
  additionEnd,
  showDirection = true,
  scale,
}: {
  stair: Staircase;
  selected?: boolean;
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
  preview,
  draftRouteId,
  scale,
}: {
  stairs?: Staircase[];
  selected: ReadonlySet<string>;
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
          showDirection={stair.id !== draftRouteId}
        />
      ))}
    </g>
  );
}

export function StairEndpointHandles({
  stair,
  selectedRun,
  scale,
}: {
  stair: Staircase;
  selectedRun: StairRunRef;
  scale: number;
}) {
  return (
    <g data-layer="stair-endpoint-handles" pointerEvents="none">
      {stairHandles(stair, selectedRun).map(({ ref, run, point }) => {
        const radius = stairHandleRadius(run, scale);
        if ("resize" in ref) {
          const half = (radius * 2) / 3;
          return (
            <rect
              key="resize"
              data-stair-handle="resize"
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
        return (
          <circle
            key={`${ref.end}-${ref.join ?? "end"}`}
            data-stair-handle={ref.join === undefined ? "endpoint" : "join"}
            cx={point.x}
            cy={point.y}
            r={(5 * radius) / 6}
            fill={ref.join === undefined ? "var(--sp-bg)" : "var(--sp-accent)"}
            stroke="var(--sp-accent)"
            strokeWidth={radius / 3}
          />
        );
      })}
    </g>
  );
}

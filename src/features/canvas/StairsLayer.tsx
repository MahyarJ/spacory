import type { StairFlight } from "@app/schema";
import { polygonToPoints } from "@geometry/junction";
import {
  getStairGeometry,
  STAIR_STROKE_WIDTH,
  STAIR_TREAD_STROKE_WIDTH,
  stairHandleRadius,
} from "@geometry/stairs";

export function StairSymbol({
  stair,
  selected = false,
  draft = false,
}: {
  stair: StairFlight;
  selected?: boolean;
  draft?: boolean;
}) {
  const { footprint, treads, arrow } = getStairGeometry(stair);
  return (
    <g
      data-stair-id={draft ? undefined : stair.id}
      data-stair-draft={draft || undefined}
      data-stair-selected={selected || undefined}
      fill="none"
      stroke={selected || draft ? "var(--sp-accent)" : "var(--sp-wall)"}
      strokeWidth={STAIR_STROKE_WIDTH}
      strokeLinecap="round"
      strokeLinejoin="round"
      pointerEvents="none"
    >
      <polygon
        data-stair-part="footprint"
        points={polygonToPoints(footprint)}
      />
      <g data-stair-part="treads" strokeWidth={STAIR_TREAD_STROKE_WIDTH}>
        {treads.map((line) => {
          const points = polygonToPoints(line);
          return <polyline key={points} points={points} />;
        })}
      </g>
      <g data-stair-part="direction" strokeWidth={arrow.strokeWidth}>
        <circle cx={arrow.tail.x} cy={arrow.tail.y} r={arrow.radius} />
        <polyline points={polygonToPoints(arrow.shaft)} />
        <polyline points={polygonToPoints(arrow.head)} />
      </g>
    </g>
  );
}

export function StairsLayer({
  stairs,
  selected,
  preview,
}: {
  stairs?: StairFlight[];
  selected: ReadonlySet<string>;
  preview?: StairFlight;
}) {
  if (!stairs?.length) return null;
  return (
    <g data-layer="stairs">
      {stairs.map((stair) => (
        <StairSymbol
          key={stair.id}
          stair={preview?.id === stair.id ? preview : stair}
          selected={selected.has(stair.id)}
        />
      ))}
    </g>
  );
}

export function StairEndpointHandles({
  stair,
  scale,
}: {
  stair: StairFlight;
  scale: number;
}) {
  const radius = stairHandleRadius(stair, scale);
  return (
    <g data-layer="stair-endpoint-handles" pointerEvents="none">
      {(["a", "b"] as const).map((end) => (
        <circle
          key={end}
          cx={stair[end].x}
          cy={stair[end].y}
          r={(5 * radius) / 6}
          fill="var(--sp-bg)"
          stroke="var(--sp-accent)"
          strokeWidth={radius / 3}
        />
      ))}
    </g>
  );
}

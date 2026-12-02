import type { OutdoorOutline, Point } from "@app/schema";
import { polygonToPoints } from "@geometry/junction";
import {
  OUTDOOR_STROKE_WIDTH,
  OUTDOOR_VERTEX_RADIUS_PX,
  outdoorVertexRadius,
} from "@geometry/outdoorOutlines";

export function OutdoorOutlinesLayer({
  outlines,
  selectedIds,
  preview,
}: {
  outlines?: OutdoorOutline[];
  selectedIds: ReadonlySet<string>;
  preview?: OutdoorOutline;
}) {
  if (!outlines?.length) return null;

  return (
    <g
      data-layer="outdoor-outlines"
      fill="none"
      stroke="color-mix(in srgb, var(--sp-wall) 65%, var(--sp-bg))"
      strokeWidth={OUTDOOR_STROKE_WIDTH}
      strokeLinecap="round"
      strokeLinejoin="round"
      pointerEvents="none"
    >
      {outlines.map((outline) => {
        const { id, closed, points } =
          preview?.id === outline.id ? preview : outline;
        const Shape = closed ? "polygon" : "polyline";
        return (
          <Shape
            key={id}
            data-outline-id={id}
            points={polygonToPoints(points)}
            stroke={selectedIds.has(id) ? "var(--sp-accent)" : undefined}
          />
        );
      })}
    </g>
  );
}

export function OutdoorPointHandles({
  points,
  closed = false,
  scale,
  highlightedIndex,
}: {
  points: Point[];
  closed?: boolean;
  scale: number;
  highlightedIndex?: number;
}) {
  return (
    <g data-layer="outdoor-point-handles" pointerEvents="none">
      {points.map(({ x, y }, index) => {
        const radius = outdoorVertexRadius(
          points,
          index,
          closed,
          OUTDOOR_VERTEX_RADIUS_PX / scale,
        );
        return (
          <circle
            // Point indices stay stable through a drag, including in the preview.
            // biome-ignore lint/suspicious/noArrayIndexKey: Vertices are edited in place.
            key={index}
            cx={x}
            cy={y}
            r={(5 * radius) / 6}
            fill={
              index === highlightedIndex ? "var(--sp-accent)" : "var(--sp-bg)"
            }
            stroke="var(--sp-accent)"
            strokeWidth={radius / 3}
          />
        );
      })}
    </g>
  );
}

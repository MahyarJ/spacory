import type { OutdoorOutline, Point } from "@app/schema";
import { polygonToPoints } from "@geometry/junction";
import {
  OUTDOOR_STROKE_WIDTH,
  OUTDOOR_VERTEX_RADIUS_PX,
  outdoorVertexRadius,
} from "@geometry/outdoorOutlines";

export function OutlineStroke({
  outline,
  highlighted = false,
}: {
  outline: OutdoorOutline;
  highlighted?: boolean;
}) {
  const { id, closed, points } = outline;
  const Shape = closed ? "polygon" : "polyline";
  return (
    <Shape
      data-outline-id={highlighted ? undefined : id}
      data-selected-outline-id={highlighted ? id : undefined}
      points={polygonToPoints(points)}
      fill="none"
      stroke={
        highlighted
          ? "var(--sp-accent)"
          : "color-mix(in srgb, var(--sp-wall) 65%, var(--sp-bg))"
      }
      strokeWidth={OUTDOOR_STROKE_WIDTH}
      strokeLinecap="round"
      strokeLinejoin="round"
      pointerEvents="none"
    />
  );
}

export function OutdoorOutlinesLayer({
  outlines,
  preview,
}: {
  outlines?: OutdoorOutline[];
  preview?: OutdoorOutline;
}) {
  if (!outlines?.length) return null;

  return (
    <g data-layer="outdoor-outlines">
      {outlines.map((outline) => (
        <OutlineStroke
          key={outline.id}
          outline={preview?.id === outline.id ? preview : outline}
        />
      ))}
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

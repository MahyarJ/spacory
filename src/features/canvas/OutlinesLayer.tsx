import type { Outline, Point } from "@app/schema";
import { polygonToPoints } from "@geometry/junction";
import {
  OUTLINE_STROKE_WIDTH,
  OUTLINE_VERTEX_RADIUS_PX,
  outlineVertexRadius,
} from "@geometry/outlines";

export function OutlineStroke({
  outline,
  highlighted = false,
}: {
  outline: Outline;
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
      strokeWidth={OUTLINE_STROKE_WIDTH}
      strokeLinecap="round"
      strokeLinejoin="round"
      pointerEvents="none"
    />
  );
}

export function OutlinesLayer({
  outlines,
  preview,
}: {
  outlines?: Outline[];
  preview?: Outline;
}) {
  if (!outlines?.length) return null;

  return (
    <g data-layer="outlines">
      {outlines.map((outline) => (
        <OutlineStroke
          key={outline.id}
          outline={preview?.id === outline.id ? preview : outline}
        />
      ))}
    </g>
  );
}

export function OutlinePointHandles({
  points,
  closed = false,
  scale,
  startCellSize,
}: {
  points: Point[];
  closed?: boolean;
  scale: number;
  startCellSize?: number;
}) {
  return (
    <g data-layer="outline-point-handles" pointerEvents="none">
      {points.map(({ x, y }, index) => {
        // Keep the entire highlighted start marker within its snap cell.
        const cellRadius =
          index === 0 && startCellSize !== undefined
            ? startCellSize / 2
            : undefined;
        const radius = outlineVertexRadius(
          points,
          index,
          closed,
          Math.min(OUTLINE_VERTEX_RADIUS_PX / scale, cellRadius ?? Infinity),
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
              cellRadius !== undefined ? "var(--sp-accent)" : "var(--sp-bg)"
            }
            stroke="var(--sp-accent)"
            strokeWidth={radius / 3}
          />
        );
      })}
    </g>
  );
}

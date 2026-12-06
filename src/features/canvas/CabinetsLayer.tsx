import type { CabinetRun, Point } from "@app/schema";
import {
  CABINET_STROKE_WIDTH,
  CABINET_UPPER_DASH,
  type CabinetFace,
  type CabinetFootprint,
  cabinetHandleRadius,
  getCabinetEndHandles,
  getCabinetGeometry,
} from "@geometry/cabinets";
import { polygonToPoints } from "@geometry/junction";

export function CabinetsLayer({
  cabinets,
  selected,
  preview,
  face,
  movingId,
}: {
  cabinets?: CabinetRun[];
  selected: ReadonlySet<string>;
  preview?: CabinetFootprint;
  face?: CabinetFace | null;
  movingId?: string;
}) {
  return (
    <g data-layer="cabinets" fill="none" pointerEvents="none">
      {cabinets?.map((run) =>
        run.id === movingId ? null : (
          <CabinetSymbol key={run.id} run={run} active={selected.has(run.id)} />
        ),
      )}
      {face && (
        <polyline
          data-cabinet-face=""
          points={polygonToPoints([face.a, face.b])}
          stroke="var(--sp-accent)"
          strokeWidth={4}
          vectorEffect="non-scaling-stroke"
        />
      )}
      {preview && <CabinetSymbol run={preview} active preview />}
    </g>
  );
}

export function CabinetHandles({
  run,
  anchor,
  scale,
}: {
  run?: CabinetFootprint;
  anchor?: Point;
  scale: number;
}) {
  const ends = run && getCabinetEndHandles(run);
  const radius = run ? cabinetHandleRadius(run, scale, 6) : 6 / scale;
  const strokeWidth = Math.min(2 / scale, radius / 3);
  const circleRadius = radius - strokeWidth / 2;
  return (
    <g
      data-layer="cabinet-handles"
      pointerEvents="none"
      fill="var(--sp-bg)"
      stroke="var(--sp-accent)"
      strokeWidth={strokeWidth}
    >
      {ends ? (
        <>
          <circle
            data-cabinet-handle="start"
            cx={ends.a.x}
            cy={ends.a.y}
            r={circleRadius}
          />
          <circle
            data-cabinet-handle="end"
            cx={ends.b.x}
            cy={ends.b.y}
            r={circleRadius}
          />
        </>
      ) : (
        anchor && (
          <circle
            data-cabinet-anchor=""
            cx={anchor.x}
            cy={anchor.y}
            r={circleRadius}
          />
        )
      )}
    </g>
  );
}

function CabinetSymbol({
  run,
  active,
  preview = false,
}: {
  run: CabinetFootprint;
  active: boolean;
  preview?: boolean;
}) {
  const { corners, upper } = getCabinetGeometry(run);
  return (
    <g
      data-cabinet={preview ? "preview" : active ? "selected" : "placed"}
      stroke={active ? "var(--sp-accent)" : "var(--sp-wall)"}
      strokeWidth={CABINET_STROKE_WIDTH}
      strokeLinejoin="round"
    >
      <polygon
        points={polygonToPoints(corners)}
        fill={preview ? "var(--sp-accent)" : undefined}
        fillOpacity={preview ? 0.12 : undefined}
        strokeWidth={active ? 2 : undefined}
        vectorEffect={active ? "non-scaling-stroke" : undefined}
      />
      {upper && (
        <polyline
          data-cabinet-upper=""
          points={polygonToPoints(upper)}
          strokeDasharray={CABINET_UPPER_DASH}
        />
      )}
    </g>
  );
}

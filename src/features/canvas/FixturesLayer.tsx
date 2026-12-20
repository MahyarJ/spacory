import type { Fixture, Wall } from "@app/schema";
import { fixtureOutline } from "@geometry/fixtureSymbols";
import {
  FIXTURE_STROKE_WIDTH,
  type FixtureFootprint,
  fixtureHost,
  fixtureWidth,
  getFixtureGeometry,
} from "@geometry/fixtures";
import { FixtureSymbol } from "@ui/FixtureSymbol";

export function FixturePreview({
  footprint,
  wall,
  blocked,
}: {
  footprint: FixtureFootprint;
  wall?: Wall;
  blocked: boolean;
}) {
  const geometry = getFixtureGeometry(footprint, wall);
  if (!geometry) return null;
  const color = blocked ? "var(--sp-preview-blocked)" : "var(--sp-accent)";
  const width = fixtureWidth(footprint);
  return (
    <g
      data-fixture-preview={blocked ? "blocked" : "valid"}
      transform={geometry.transform}
      fill="none"
      stroke={color}
      strokeWidth={FIXTURE_STROKE_WIDTH}
      strokeLinecap="round"
      strokeLinejoin="round"
      pointerEvents="none"
    >
      <FixtureSymbol
        type={footprint.type}
        width={width}
        depth={footprint.depth}
        enclosure={footprint.enclosure}
      />
      <rect
        {...fixtureOutline(width, footprint.depth)}
        strokeDasharray={footprint.type === "shower" ? "5 4" : undefined}
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
    </g>
  );
}

export function FixturesLayer({
  fixtures,
  wallsById,
  selectedIds,
  hiddenIds,
}: {
  fixtures?: Fixture[];
  wallsById: ReadonlyMap<string, Wall>;
  selectedIds: ReadonlySet<string>;
  hiddenIds: ReadonlySet<string>;
}) {
  return (
    <g data-layer="fixtures" pointerEvents="none">
      {fixtures?.map((fixture) => {
        if (hiddenIds.has(fixture.id)) return null;
        const geometry = getFixtureGeometry(
          fixture,
          fixtureHost(fixture, wallsById),
        );
        if (!geometry) return null;
        const width = fixtureWidth(fixture);
        return (
          <g
            key={fixture.id}
            data-fixture={fixture.type}
            transform={geometry.transform}
            fill="none"
            stroke="var(--sp-wall)"
            strokeWidth={FIXTURE_STROKE_WIDTH}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <FixtureSymbol
              type={fixture.type}
              width={width}
              depth={fixture.depth}
              enclosure={fixture.enclosure}
            />
            {selectedIds.has(fixture.id) && (
              <rect
                {...fixtureOutline(width, fixture.depth)}
                data-fixture-selection=""
                stroke="var(--sp-accent)"
                strokeDasharray={fixture.type === "shower" ? "5 4" : undefined}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
            )}
          </g>
        );
      })}
    </g>
  );
}

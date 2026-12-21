import { MIN_FIXTURE_DIMENSION } from "@app/schema";
import { useApp } from "@app/store";
import {
  type FixtureMount,
  fitFixtureSpan,
  fixtureConflictMessage,
  fixtureWidth,
  SINK_WIDTH,
} from "@geometry/fixtures";
import { getWallLength } from "@geometry/wall";
import { objectResult } from "./objectResult";
import {
  dimensionSchema,
  editTool,
  hasOnlyKeys,
  idSchema,
  isDimension,
  isId,
  isObject,
} from "./toolContract";

const mountFields = {
  wallId: { ...idSchema, description: "Existing host wall ID from get_plan." },
  offset: {
    ...dimensionSchema,
    description: "Start of the back edge in cm from wall endpoint a toward b.",
  },
  side: {
    type: "integer",
    enum: [1, -1],
    description:
      "1 is toward the normal (-dy, dx) of the directed wall a to b. -1 is the opposite.",
  },
};

function readMount(
  input: Record<string, unknown>,
  width: number,
): FixtureMount | undefined {
  const { wallId, offset, side } = input;
  if (!isId(wallId) || !isDimension(offset) || (side !== 1 && side !== -1))
    return;
  const wall = useApp.getState().plan.walls.find(({ id }) => id === wallId);
  if (!wall || offset + width > getWallLength(wall)) return;
  return { wallAttach: fitFixtureSpan(wall, width, offset + width / 2), side };
}

const dimension = { ...dimensionSchema, minimum: MIN_FIXTURE_DIMENSION };

export const fixtureTools = [
  editTool(
    {
      name: "add_fixture",
      description:
        "Place a wall-backed sink basin. Use a current host wall ID, an offset in cm, and a side relative to the directed host. Width defaults to the editor's 60 cm and can be supplied for placement on a shorter host. The fixture uses the editor's door-swing and wall checks.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["wallId", "offset", "side", "width"]) ||
          (input.width !== undefined &&
            !isDimension(input.width, MIN_FIXTURE_DIMENSION))
        )
          return {
            ok: false,
            error:
              "Provide wallId, offset in cm, side 1 or -1, and optionally a positive width in cm.",
          };
        const mount = readMount(input, input.width ?? SINK_WIDTH);
        if (!mount)
          return {
            ok: false,
            error:
              "Use an existing host and a nonnegative offset and width that fit on it. Specify side 1 or -1.",
          };
        const result = useApp.getState().addFixture(mount);
        return result.ok ? objectResult("fixtures", result.id) : result;
      },
    },
    { ...mountFields, width: dimension },
    ["wallId", "offset", "side"],
  ),
  editTool(
    {
      name: "update_fixture",
      description:
        "Resize a fixture other than a toilet using width and/or depth in cm, set a shower's enclosure, or move a wall-backed fixture by supplying a new host mount. Supply a mount separately from dimensions or enclosure.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, [
            "fixtureId",
            "width",
            "depth",
            "enclosure",
            "mount",
          ]) ||
          !isId(input.fixtureId)
        )
          return {
            ok: false,
            error:
              "Provide a fixtureId and dimensions, a shower enclosure setting, or a host mount.",
          };
        const { plan, updateFixture, moveFixtureSelection } = useApp.getState();
        const fixture = plan.fixtures?.find(({ id }) => id === input.fixtureId);
        if (!fixture)
          return {
            ok: false,
            error: "Call get_plan and use an existing fixture ID.",
          };
        const { mount, width, depth, enclosure } = input;
        if (mount !== undefined) {
          if (!("wallAttach" in fixture))
            return {
              ok: false,
              error: "Use the editor to move an independent fixture.",
            };
          if (
            !isObject(mount) ||
            !hasOnlyKeys(mount, Object.keys(mountFields)) ||
            width !== undefined ||
            depth !== undefined ||
            enclosure !== undefined
          )
            return {
              ok: false,
              error:
                "To move the fixture, supply only its ID and mount {wallId, offset, side}.",
            };
          const placement = readMount(mount, fixtureWidth(fixture));
          if (!placement)
            return {
              ok: false,
              error:
                "Choose an existing host wall and an offset and side that fit the fixture.",
            };
          const conflict = moveFixtureSelection([
            { id: fixture.id, ...placement },
          ]);
          if (conflict)
            return { ok: false, error: fixtureConflictMessage(conflict) };
        } else {
          if (
            fixture.type === "toilet" &&
            (width !== undefined || depth !== undefined)
          )
            return { ok: false, error: "Toilets have a fixed footprint." };
          if (
            enclosure !== undefined &&
            (fixture.type !== "shower" || typeof enclosure !== "boolean")
          )
            return {
              ok: false,
              error: "Supply a boolean enclosure setting for a shower.",
            };
          if (
            (width === undefined &&
              depth === undefined &&
              enclosure === undefined) ||
            (width !== undefined &&
              !isDimension(width, MIN_FIXTURE_DIMENSION)) ||
            (depth !== undefined && !isDimension(depth, MIN_FIXTURE_DIMENSION))
          )
            return {
              ok: false,
              error:
                "Supply a width or depth of at least 1 cm, or a shower enclosure setting.",
            };
          if (
            "wallAttach" in fixture &&
            !plan.walls.some(({ id }) => id === fixture.wallAttach.wallId)
          )
            return {
              ok: false,
              error:
                "Move this fixture onto an existing host wall before editing.",
            };
          const conflict = updateFixture(fixture.id, {
            width,
            depth,
            enclosure,
          });
          if (conflict)
            return { ok: false, error: fixtureConflictMessage(conflict) };
        }
        return objectResult("fixtures", fixture.id);
      },
    },
    {
      fixtureId: idSchema,
      width: dimension,
      depth: dimension,
      enclosure: {
        type: "boolean",
        description: "Draw the enclosure around a shower.",
      },
      mount: {
        type: "object",
        properties: mountFields,
        required: Object.keys(mountFields),
        additionalProperties: false,
      },
    },
    ["fixtureId"],
  ),
];

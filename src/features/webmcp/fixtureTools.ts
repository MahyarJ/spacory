import {
  FIXTURE_TYPES,
  type FixtureType,
  isFixtureType,
  MIN_FIXTURE_DIMENSION,
  type Plan,
} from "@app/schema";
import { useApp } from "@app/store";
import {
  FIXTURES,
  type FixtureFootprint,
  fitFixtureSpan,
  fixtureConflictMessage,
  fixtureInCabinet,
  fixtureWidth,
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
  isPoint,
  pointSchema,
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
const cabinetFields = {
  cabinetId: { ...idSchema, description: "Existing cabinet run or island ID." },
  offset: {
    ...dimensionSchema,
    description:
      "Fixture midpoint along the run, measured in cm from endpoint a toward b. The fixture is centered across the depth.",
  },
};
const freeFields = {
  back: {
    ...pointSchema,
    description: "World-space midpoint of the back edge, in cm.",
  },
  angle: {
    type: "number",
    description:
      "Angle in radians. The local positive y axis points toward the front. Angles outside ±2π are saved as equivalent angles within ±π.",
  },
};

function placementShape(kind: string, fields: Record<string, object>) {
  return {
    type: "object",
    properties: { kind: { type: "string", enum: [kind] }, ...fields },
    required: ["kind", ...Object.keys(fields)],
    additionalProperties: false,
  };
}

const placementSchema = {
  type: "object",
  description:
    "Wall: sink, toilet, shower or electrical. Cabinet: sink, hob or electrical. Free: electrical.",
  oneOf: [
    placementShape("wall", mountFields),
    placementShape("cabinet", cabinetFields),
    placementShape("free", freeFields),
  ],
};

const dimension = { ...dimensionSchema, minimum: MIN_FIXTURE_DIMENSION };
const editFields = {
  width: dimension,
  depth: dimension,
  enclosure: {
    type: "boolean",
    description: "Draw the enclosure around a shower. Defaults to open.",
  },
};

function readFixtureEdit(
  type: FixtureType,
  { width, depth, enclosure }: Record<string, unknown>,
) {
  if (type === "toilet" && (width !== undefined || depth !== undefined))
    return { error: "Toilets have a fixed 40 × 70 cm footprint." };
  if (
    enclosure !== undefined &&
    (type !== "shower" || typeof enclosure !== "boolean")
  )
    return { error: "Supply a boolean enclosure setting for a shower." };
  if (
    (width !== undefined && !isDimension(width, MIN_FIXTURE_DIMENSION)) ||
    (depth !== undefined && !isDimension(depth, MIN_FIXTURE_DIMENSION))
  )
    return {
      error: `Width and depth must each be at least ${MIN_FIXTURE_DIMENSION} cm when supplied.`,
    };
  return { width, depth, enclosure };
}

function readPlacement(
  plan: Plan,
  type: FixtureType,
  { width, depth }: { width: number; depth: number },
  placement: unknown,
): FixtureFootprint | { error: string } {
  if (!isObject(placement))
    return { error: "Supply a placement with kind wall, cabinet, or free." };
  const { kind, ...fields } = placement;
  switch (kind) {
    case "wall": {
      if (type === "hob")
        return { error: "Place a cooktop in a cabinet run that fits it." };
      const { wallId, offset, side } = fields;
      if (
        !hasOnlyKeys(fields, Object.keys(mountFields)) ||
        !isId(wallId) ||
        !isDimension(offset) ||
        (side !== 1 && side !== -1)
      )
        return {
          error: "Supply a wallId, nonnegative offset in cm, and side 1 or -1.",
        };
      const wall = plan.walls.find(({ id }) => id === wallId);
      if (!wall || offset + width > getWallLength(wall))
        return { error: fixtureConflictMessage("width") };
      return {
        type,
        depth,
        wallAttach: fitFixtureSpan(wall, width, offset + width / 2),
        side,
      };
    }
    case "cabinet": {
      if (type === "toilet" || type === "shower")
        return { error: "Toilets and showers require a wall face." };
      const { cabinetId, offset } = fields;
      if (
        !hasOnlyKeys(fields, Object.keys(cabinetFields)) ||
        !isId(cabinetId) ||
        !isDimension(offset)
      )
        return {
          error: "Supply a cabinetId and a nonnegative midpoint offset in cm.",
        };
      const run = plan.cabinets?.find(({ id }) => id === cabinetId);
      if (!run)
        return { error: "Call get_plan and use an existing cabinet ID." };
      return (
        fixtureInCabinet(run, offset, type, { width, depth }) ?? {
          error:
            "Choose a cabinet and midpoint offset that fit the fixture's width and depth.",
        }
      );
    }
    case "free": {
      if (type !== "electrical")
        return {
          error: "Open-space placement is available for electrical units.",
        };
      const { back, angle } = fields;
      if (
        !hasOnlyKeys(fields, Object.keys(freeFields)) ||
        !isPoint(back) ||
        typeof angle !== "number" ||
        !Number.isFinite(angle)
      )
        return {
          error:
            "Supply a world-space back point in cm and a finite angle in radians.",
        };
      // Reduce large angles using their direction before converting to SVG degrees.
      const savedAngle =
        Math.abs(angle) <= 2 * Math.PI
          ? angle
          : Math.atan2(Math.sin(angle), Math.cos(angle));
      return { type, width, depth, back, angle: savedAngle };
    }
    default:
      return { error: "Set placement.kind to wall, cabinet, or free." };
  }
}

export const fixtureTools = [
  editTool(
    {
      name: "add_fixture",
      description:
        "Create a sink, toilet, shower, cooktop (hob), or electrical unit using a wall face, cabinet run, or open-space placement as supported by its type. Supply placement or the legacy wallId, offset, and side fields. Type defaults to sink and dimensions default to the editor's size for that type. Toilets measure 40 × 70 cm. Enclosure is for showers.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, [
            "type",
            "placement",
            ...Object.keys(editFields),
            ...Object.keys(mountFields),
          ])
        )
          return {
            ok: false,
            error:
              "Supply a fixture type, placement, and optional dimensions or enclosure.",
          };
        const { type = "sink", placement, wallId, offset, side } = input;
        if (!isFixtureType(type))
          return {
            ok: false,
            error: "Use type sink, toilet, shower, hob, or electrical.",
          };
        if (
          placement !== undefined &&
          (wallId !== undefined || offset !== undefined || side !== undefined)
        )
          return {
            ok: false,
            error: "Use placement or the top-level wall fields, separately.",
          };
        const edit = readFixtureEdit(type, input);
        if (edit.error !== undefined) return { ok: false, error: edit.error };
        const { plan, addFixture } = useApp.getState();
        const footprint = readPlacement(
          plan,
          type,
          {
            width: edit.width ?? FIXTURES[type].width,
            depth: edit.depth ?? FIXTURES[type].depth,
          },
          placement === undefined
            ? { kind: "wall", wallId, offset, side }
            : placement,
        );
        if ("error" in footprint) return { ok: false, error: footprint.error };
        const result = addFixture(
          edit.enclosure === undefined
            ? footprint
            : { ...footprint, enclosure: edit.enclosure },
        );
        return result.ok ? objectResult("fixtures", result.id) : result;
      },
    },
    {
      type: { type: "string", enum: FIXTURE_TYPES, default: "sink" },
      placement: placementSchema,
      ...editFields,
      ...mountFields,
    },
    [],
  ),
  editTool(
    {
      name: "update_fixture",
      description:
        "Move a fixture with placement or the legacy wall mount. Electrical units can move between wall, cabinet, and open space. Move a cooktop or cabinet sink to a fitting cabinet, and a wall-backed sink, toilet, or shower to a wall face. In a separate call, resize a non-toilet fixture or set a shower's enclosure.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, [
            "fixtureId",
            "placement",
            "mount",
            ...Object.keys(editFields),
          ]) ||
          !isId(input.fixtureId)
        )
          return {
            ok: false,
            error:
              "Provide a fixtureId and a placement, dimensions, or shower enclosure setting.",
          };
        const { plan, updateFixture, moveFixtureSelection } = useApp.getState();
        const fixture = plan.fixtures?.find(({ id }) => id === input.fixtureId);
        if (!fixture)
          return {
            ok: false,
            error: "Call get_plan and use an existing fixture ID.",
          };
        const { mount, placement, width, depth, enclosure } = input;
        if (mount !== undefined || placement !== undefined) {
          if (
            (mount !== undefined && placement !== undefined) ||
            width !== undefined ||
            depth !== undefined ||
            enclosure !== undefined
          )
            return {
              ok: false,
              error:
                "Move a fixture separately from changing its dimensions or enclosure. Use one placement or mount.",
            };
          if (
            mount !== undefined &&
            (!isObject(mount) || !hasOnlyKeys(mount, Object.keys(mountFields)))
          )
            return {
              ok: false,
              error: "Supply mount {wallId, offset, side} for a wall move.",
            };
          const footprint = readPlacement(
            plan,
            fixture.type,
            { width: fixtureWidth(fixture), depth: fixture.depth },
            mount === undefined ? placement : { ...mount, kind: "wall" },
          );
          if ("error" in footprint)
            return { ok: false, error: footprint.error };
          if (
            fixture.type !== "electrical" &&
            fixture.type !== "hob" &&
            "wallAttach" in footprint !== "wallAttach" in fixture
          )
            return {
              ok: false,
              error:
                "Choose a destination with the fixture's existing placement mode.",
            };
          const conflict = moveFixtureSelection([
            { ...footprint, id: fixture.id },
          ]);
          if (conflict)
            return { ok: false, error: fixtureConflictMessage(conflict) };
        } else {
          const edit = readFixtureEdit(fixture.type, input);
          if (edit.error !== undefined) return { ok: false, error: edit.error };
          if (
            width === undefined &&
            depth === undefined &&
            enclosure === undefined
          )
            return {
              ok: false,
              error: "Supply width, depth, enclosure, or a placement.",
            };
          if (
            "wallAttach" in fixture &&
            !plan.walls.some(({ id }) => id === fixture.wallAttach.wallId)
          )
            return {
              ok: false,
              error: "Move this fixture onto an existing host before editing.",
            };
          const conflict = updateFixture(fixture.id, edit);
          if (conflict)
            return { ok: false, error: fixtureConflictMessage(conflict) };
        }
        return objectResult("fixtures", fixture.id);
      },
    },
    {
      fixtureId: idSchema,
      ...editFields,
      placement: placementSchema,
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

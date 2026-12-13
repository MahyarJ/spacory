import { MAX_ROOM_NAME_LENGTH } from "@app/roomName";
import type { Plan } from "@app/schema";
import { useApp } from "@app/store";
import { MIN_WALL_THICKNESS } from "@app/thickness";
import {
  detectRooms,
  findRoomAt,
  type Room,
  resolveRoomNames,
} from "@geometry/rooms";
import { drawingTools } from "./drawingTools";
import { fixtureTools } from "./fixtureTools";
import { openingTools } from "./openingTools";
import { stairTools } from "./stairTools";
import {
  coordinateSchema,
  editTool,
  finitePointSchema,
  hasOnlyKeys,
  isFinitePoint,
  isObject,
  isPoint,
  isWorldNumber,
  MAX_WORLD_CM,
  type PlanTool,
  pointSchema,
  type WebMcpTool,
} from "./toolContract";
import { wallTools } from "./wallTools";
import { workflowTools } from "./workflowTools";

type WebMcpDocument = Document & {
  modelContext?: {
    registerTool: (
      tool: WebMcpTool,
      options: { signal: AbortSignal },
    ) => Promise<void> | void;
  };
};

function readRooms(plan: Plan) {
  const rooms = detectRooms(plan.walls);
  const names = resolveRoomNames(rooms, plan.roomNames);
  const describeRoom = (room: Room) =>
    structuredClone({
      polygon: room.polygon,
      holes: room.nested,
      areaCm2: room.area,
      labelPoint: room.labelPoint,
      name: names.get(room)?.name ?? null,
    });
  return { rooms, describeRoom };
}

const tools: PlanTool[] = [
  {
    name: "get_plan",
    description:
      "Read the active Spacory floor plan, including wall endpoints, dimensions and entity IDs.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute(input = {}) {
      if (!isObject(input) || Object.keys(input).length !== 0) {
        return { ok: false, error: "Call get_plan with an empty object." };
      }
      return {
        ok: true,
        units: "cm",
        coordinates: {
          origin: "fixed plan origin (0, 0)",
          positiveX: "right",
          positiveY: "down",
          wallEndpoints: "centerline",
        },
        plan: structuredClone(useApp.getState().plan),
      };
    },
  },
  {
    name: "add_wall",
    description:
      "Draw a wall in the active Spacory floor plan. Use world-space centerline endpoints (x right, y down) and overall thickness in centimeters.",
    inputSchema: {
      type: "object",
      properties: {
        a: { ...pointSchema, description: "Start of the centerline in cm." },
        b: { ...pointSchema, description: "End of the centerline in cm." },
        thickness: {
          ...coordinateSchema,
          minimum: MIN_WALL_THICKNESS,
          description: "Overall wall thickness in cm.",
        },
      },
      required: ["a", "b", "thickness"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
    execute(input) {
      if (
        !isObject(input) ||
        Object.keys(input).length !== 3 ||
        !isPoint(input.a) ||
        !isPoint(input.b) ||
        !isWorldNumber(input.thickness)
      ) {
        return {
          ok: false,
          error: `Provide a and b as {x, y} and thickness as a number, all in cm with magnitude at most ${MAX_WORLD_CM}.`,
        };
      }
      const { plan, addWall } = useApp.getState();
      const result = addWall({
        a: { x: input.a.x, y: input.a.y },
        b: { x: input.b.x, y: input.b.y },
        thickness: input.thickness,
      });
      if (!result.ok) return result;

      const previousIds = new Set(plan.walls.map(({ id }) => id));
      const createdWalls = useApp
        .getState()
        .plan.walls.filter(({ id }) => !previousIds.has(id));
      return { ...result, createdWalls: structuredClone(createdWalls) };
    },
  },
  ...openingTools,
  ...wallTools,
  ...fixtureTools,
  ...drawingTools,
  ...stairTools,
  ...workflowTools,
  {
    name: "get_rooms",
    description:
      "Inspect detected enclosed rooms. Returns closed wall-centerline polygons, nested holes, areas in square centimeters, interior label points (x right, y down, in cm) and assigned names. Rooms are derived from wall geometry and have no persistent ID.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute(input = {}) {
      if (!isObject(input) || Object.keys(input).length !== 0) {
        return { ok: false, error: "Call get_rooms with an empty object." };
      }
      const { rooms, describeRoom } = readRooms(useApp.getState().plan);
      return { ok: true, units: "cm", rooms: rooms.map(describeRoom) };
    },
  },
  editTool(
    {
      name: "set_room_name",
      description:
        "Set or clear a detected room's name, using its interior labelPoint in world-space centimeters from get_rooms. A blank name clears the current name. The editor stores a name by its interior anchor.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["point", "name"]) ||
          !isFinitePoint(input.point) ||
          typeof input.name !== "string"
        ) {
          return {
            ok: false,
            error:
              "Provide a point {x, y} inside a detected room and a name string.",
          };
        }
        const result = useApp.getState().setRoomName(input.point, input.name);
        if (!result.ok) return result;
        const { rooms, describeRoom } = readRooms(useApp.getState().plan);
        const room = findRoomAt(rooms, input.point)!;
        return { ...result, units: "cm", room: describeRoom(room) };
      },
    },
    {
      point: {
        ...finitePointSchema,
        description:
          "Interior labelPoint from get_rooms, in cm. Positive x is right and positive y is down.",
      },
      name: {
        type: "string",
        description: `At most ${MAX_ROOM_NAME_LENGTH} graphemes. Empty or whitespace-only clears the current name.`,
      },
    },
    ["point", "name"],
  ),
];

export function registerPlanTools(projectRevision: number) {
  const context = (document as WebMcpDocument).modelContext;
  if (typeof context?.registerTool !== "function") return;

  const controller = new AbortController();
  const { signal } = controller;
  let observedPlan: Plan | undefined;
  let version: string;
  function planVersion(plan: Plan) {
    if (observedPlan !== plan) {
      observedPlan = plan;
      version = crypto.randomUUID();
    }
    return version;
  }
  void Promise.all(
    tools.map(async ({ execute, requiresPlanVersion, ...tool }) =>
      context.registerTool(
        {
          ...tool,
          execute(input, options) {
            // A call can arrive after import and before the effect cleans up.
            const state = useApp.getState();
            if (state.projectRevision !== projectRevision) {
              return {
                ok: false,
                error:
                  "The active plan was replaced. Rediscover the tools and read the new plan.",
              };
            }
            if (signal.aborted || options?.signal.aborted) {
              return { ok: false, error: "The tool call was cancelled." };
            }
            if (!tool.annotations.readOnlyHint && state.liveDragItems) {
              return {
                ok: false,
                error: "Finish the current drag and try again.",
              };
            }
            if (requiresPlanVersion) {
              if (
                !isObject(input) ||
                input.planVersion !== planVersion(state.plan)
              ) {
                return {
                  ok: false,
                  error:
                    "The plan changed or planVersion is missing. Call get_plan or get_rooms and retry with the current planVersion.",
                };
              }
              const { planVersion: _, ...edit } = input;
              input = edit;
            }
            const result = execute(input);
            return result.ok
              ? { ...result, planVersion: planVersion(useApp.getState().plan) }
              : result;
          },
        },
        { signal },
      ),
    ),
  ).catch((error) => {
    if (signal.aborted) return;
    controller.abort();
    console.warn("Could not register Spacory WebMCP tools", error);
  });
  return () => controller.abort();
}

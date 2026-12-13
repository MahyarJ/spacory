import type { Point } from "@app/schema";
import { useApp } from "@app/store";
import { MIN_WALL_THICKNESS } from "@app/thickness";

// Keep the experimental browser types local to this adapter.
type WebMcpTool = {
  name: string;
  description: string;
  inputSchema: object;
  annotations: { readOnlyHint: boolean; untrustedContentHint?: boolean };
  execute: (input: unknown, options?: { signal: AbortSignal }) => unknown;
};

type WebMcpDocument = Document & {
  modelContext?: {
    registerTool: (
      tool: WebMcpTool,
      options: { signal: AbortSignal },
    ) => Promise<void> | void;
  };
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Keep sub-centimeter precision for SVG wall faces and junction calculations.
const MAX_WORLD_CM = 1_000_000;

const isWorldNumber = (value: unknown): value is number =>
  typeof value === "number" && Math.abs(value) <= MAX_WORLD_CM;

const isPoint = (value: unknown): value is Point =>
  isObject(value) &&
  Object.keys(value).length === 2 &&
  isWorldNumber(value.x) &&
  isWorldNumber(value.y);

const coordinateSchema = {
  type: "number",
  minimum: -MAX_WORLD_CM,
  maximum: MAX_WORLD_CM,
};

const pointSchema = {
  type: "object",
  properties: { x: coordinateSchema, y: coordinateSchema },
  required: ["x", "y"],
  additionalProperties: false,
};

const tools: WebMcpTool[] = [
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
];

export function registerPlanTools(projectRevision: number) {
  const context = (document as WebMcpDocument).modelContext;
  if (typeof context?.registerTool !== "function") return;

  const controller = new AbortController();
  const { signal } = controller;
  void Promise.all(
    tools.map(async ({ execute, ...tool }) =>
      context.registerTool(
        {
          ...tool,
          execute(input, options) {
            // A call can arrive after import and before the effect cleans up.
            if (useApp.getState().projectRevision !== projectRevision) {
              return {
                ok: false,
                error:
                  "The active plan was replaced. Rediscover the tools and read the new plan.",
              };
            }
            if (signal.aborted || options?.signal.aborted) {
              return { ok: false, error: "The tool call was cancelled." };
            }
            return execute(input);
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

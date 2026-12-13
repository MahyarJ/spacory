import type { Point } from "@app/schema";

// Keep the experimental browser types local to this adapter.
type ToolResult =
  | { ok: true; [key: string]: unknown }
  | { ok: false; error: string };

export type WebMcpTool = {
  name: string;
  description: string;
  inputSchema: object;
  annotations: { readOnlyHint: boolean; untrustedContentHint?: boolean };
  execute: (input: unknown, options?: { signal: AbortSignal }) => ToolResult;
};

export type PlanTool = WebMcpTool & { requiresPlanVersion?: true };

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Keep sub-centimeter precision for SVG wall faces and junction calculations.
export const MAX_WORLD_CM = 1_000_000;

export const isWorldNumber = (value: unknown): value is number =>
  typeof value === "number" && Math.abs(value) <= MAX_WORLD_CM;

export const isPoint = (value: unknown): value is Point =>
  isObject(value) &&
  Object.keys(value).length === 2 &&
  isWorldNumber(value.x) &&
  isWorldNumber(value.y);

export const coordinateSchema = {
  type: "number",
  minimum: -MAX_WORLD_CM,
  maximum: MAX_WORLD_CM,
};

export const pointSchema = {
  type: "object",
  properties: { x: coordinateSchema, y: coordinateSchema },
  required: ["x", "y"],
  additionalProperties: false,
};

export const idSchema = { type: "string", minLength: 1 };

export const isId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

export function hasOnlyKeys(
  input: Record<string, unknown>,
  keys: readonly string[],
) {
  return Object.keys(input).every((key) => keys.includes(key));
}

export function editTool(
  tool: Pick<PlanTool, "name" | "description" | "execute">,
  properties: Record<string, object>,
  required: string[],
): PlanTool {
  return {
    ...tool,
    inputSchema: {
      type: "object",
      properties: {
        ...properties,
        planVersion: {
          type: "string",
          description:
            "Latest planVersion from get_plan, get_rooms or a successful edit.",
        },
      },
      required: [...required, "planVersion"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
    requiresPlanVersion: true,
  };
}

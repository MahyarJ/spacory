import { useApp } from "@app/store";
import type { StairEdit } from "@geometry/stairEdits";
import {
  isValidTreadCount,
  MAX_STAIR_TREADS,
  MIN_STAIR_DIMENSION,
  stairExtensionKey,
  stairTerminal,
} from "@geometry/stairs";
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

const endSchema = {
  type: "string",
  enum: ["a", "b"],
  description: "Branch extending from end a or b of the original flight.",
};
const isEnd = (value: unknown): value is "a" | "b" =>
  value === "a" || value === "b";
const isIndex = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const dimension = { ...dimensionSchema, minimum: MIN_STAIR_DIMENSION };

function readStairEdit(input: Record<string, unknown>): StairEdit | undefined {
  const { kind, value, end, index, dimension } = input;
  if (kind === "reverse" && hasOnlyKeys(input, ["stairId", "kind"]))
    return { kind };
  if (
    kind === "width" &&
    hasOnlyKeys(input, ["stairId", "kind", "value"]) &&
    isDimension(value, MIN_STAIR_DIMENSION)
  )
    return { kind, value };
  if (!isEnd(end) || (index !== undefined && !isIndex(index))) return;
  const ref = { end, index };
  switch (kind) {
    case "count":
      if (
        dimension === undefined &&
        (value === null ||
          (typeof value === "number" && isValidTreadCount(value)))
      )
        return { kind, ref, value };
      return;
    case "run":
      if (dimension === undefined && isDimension(value, MIN_STAIR_DIMENSION))
        return { kind, ref, value };
      return;
    case "landing":
      if (
        index !== undefined &&
        (dimension === "depth" || dimension === "offset") &&
        isDimension(value, MIN_STAIR_DIMENSION)
      )
        return { kind, ref: { end, index }, dimension, value };
  }
}

export const stairTools = [
  editTool(
    {
      name: "add_stair",
      description:
        "Draw a straight stair flight from its start centerline point toward a target in world-space cm (x right, y down). The editor fits whole treads to the run and returns the actual endpoint, width and tread count.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["a", "target"]) ||
          !isPoint(input.a) ||
          !isPoint(input.target)
        )
          return {
            ok: false,
            error: "Provide start a and target as world-space points in cm.",
          };
        const result = useApp
          .getState()
          .drawStair({ point: input.a }, input.target);
        return result.ok ? objectResult("stairs", result.id) : result;
      },
    },
    { a: pointSchema, target: pointSchema },
    ["a", "target"],
  ),
  editTool(
    {
      name: "extend_stair",
      description:
        "Extend a staircase from the terminal of branch a or b toward a world-space target in cm. The editor fits the continuous flight or landing geometry. If the extension requires changing the preceding flight, use allowAdjustIncoming to confirm that change.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, [
            "stairId",
            "end",
            "target",
            "allowAdjustIncoming",
            "landingDepth",
            "landingOffset",
          ]) ||
          !isId(input.stairId) ||
          !isEnd(input.end) ||
          !isPoint(input.target) ||
          (input.allowAdjustIncoming !== undefined &&
            typeof input.allowAdjustIncoming !== "boolean") ||
          (input.landingDepth !== undefined &&
            !isDimension(input.landingDepth, MIN_STAIR_DIMENSION)) ||
          (input.landingOffset !== undefined &&
            !isDimension(input.landingOffset, MIN_STAIR_DIMENSION))
        )
          return {
            ok: false,
            error:
              "Provide stairId, branch end a or b, target in cm and optionally positive landing dimensions in cm.",
          };
        const { plan, drawStair } = useApp.getState();
        const stair = plan.stairs?.find(({ id }) => id === input.stairId);
        if (!stair)
          return {
            ok: false,
            error: "Call get_plan and use an existing staircase ID.",
          };
        const result = drawStair(
          {
            point: stairTerminal(stair, input.end).b,
            connection: { id: stair.id, end: input.end },
            landingDimensions: {
              depth: input.landingDepth,
              offset: input.landingOffset,
            },
          },
          input.target,
          input.allowAdjustIncoming,
        );
        return result.ok ? objectResult("stairs", result.id) : result;
      },
    },
    {
      stairId: idSchema,
      end: endSchema,
      target: pointSchema,
      allowAdjustIncoming: { type: "boolean" },
      landingDepth: dimension,
      landingOffset: dimension,
    },
    ["stairId", "end", "target"],
  ),
  editTool(
    {
      name: "update_stair",
      description:
        "Apply one staircase edit. Width and run values are in cm. Count uses a whole number or null to reset. For run or count identify branch end a or b and omit index for the original flight, or give the zero-based index outward on that branch. Landing edits require an index and dimension depth or offset in cm. Reverse needs only stairId and kind.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, [
            "stairId",
            "kind",
            "value",
            "end",
            "index",
            "dimension",
          ]) ||
          !isId(input.stairId)
        )
          return {
            ok: false,
            error: "Provide stairId and the requested kind of edit.",
          };
        const edit = readStairEdit(input);
        if (!edit)
          return {
            ok: false,
            error: `Provide the fields for reverse, width, run, count or landing. Dimensions must be at least ${MIN_STAIR_DIMENSION} cm and tread counts must be between 1 and ${MAX_STAIR_TREADS}.`,
          };
        if (edit.kind === "landing" && edit.dimension === "offset") {
          const stair = useApp
            .getState()
            .plan.stairs?.find(({ id }) => id === input.stairId);
          if (
            stair?.[stairExtensionKey(edit.ref.end)]?.[edit.ref.index]?.landing
              ?.turn !== 180
          )
            return {
              ok: false,
              error:
                "Landing offset applies only to an existing 180° return landing.",
            };
        }
        const result = useApp.getState().editStair(input.stairId, edit);
        return result.ok ? objectResult("stairs", input.stairId) : result;
      },
    },
    {
      stairId: idSchema,
      kind: {
        type: "string",
        enum: ["reverse", "width", "run", "count", "landing"],
      },
      value: {
        type: ["number", "null"],
        description:
          "Dimension in cm or integer tread count. Null resets tread count.",
      },
      end: endSchema,
      index: { type: "integer", minimum: 0 },
      dimension: { type: "string", enum: ["depth", "offset"] },
    },
    ["stairId", "kind"],
  ),
];

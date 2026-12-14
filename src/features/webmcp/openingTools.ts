import type { Plan } from "@app/schema";
import { resolveOpeningHost, useApp } from "@app/store";
import { MIN_OPENING_WIDTH } from "@geometry/opening";
import { getPointOnWall, getWallLength } from "@geometry/wall";
import {
  editTool,
  hasOnlyKeys,
  idSchema,
  isId,
  isObject,
} from "./toolContract";

import { describeWallChanges } from "./wallChanges";

const widthSchema = {
  type: "number",
  minimum: MIN_OPENING_WIDTH,
  description: "Opening width along the host wall, in cm.",
};

const isWidth = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= MIN_OPENING_WIDTH;

function openingResult(before: Plan, id: string) {
  const { plan } = useApp.getState();
  const opening = plan.items.find((item) => item.id === id);
  const host = plan.walls.find(({ id }) => id === opening?.wallAttach.wallId);
  const span = opening?.wallAttach;
  return {
    ok: true as const,
    units: "cm",
    opening: structuredClone(opening),
    wallChanges: describeWallChanges(before, plan),
    centerline:
      host && span
        ? {
            start: getPointOnWall(host, span.offset),
            end: getPointOnWall(host, span.offset + span.length),
          }
        : null,
  };
}

export const openingTools = [
  editTool(
    {
      name: "add_opening",
      description:
        "Insert a door or window on an existing continuous host wall. Draw the complete wall first and use its current wall ID. Never leave a gap between disconnected wall segments for an opening. Offset (cm) is measured from the selected wall segment's a endpoint toward b. The opening must fit on that segment. This preserves logical room boundaries. Inspect wallChanges for any normalized junctions or attachments.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["type", "wallId", "offset", "width"]) ||
          (input.type !== "door" && input.type !== "window") ||
          !isId(input.wallId) ||
          typeof input.offset !== "number" ||
          !Number.isFinite(input.offset) ||
          input.offset < 0 ||
          !isWidth(input.width)
        ) {
          return {
            ok: false,
            error: `Provide type door or window, an existing wallId, a nonnegative offset and a width of at least ${MIN_OPENING_WIDTH} cm.`,
          };
        }
        const { plan, placeOpening } = useApp.getState();
        const target = resolveOpeningHost(plan, input.wallId);
        if (!target.ok) return target;
        const { host } = target;
        const length = getWallLength(host);
        if (input.offset + input.width > length) {
          return {
            ok: false,
            error: `The opening must fit on the ${length} cm host segment. Reduce offset or width, or choose another host.`,
          };
        }
        const result = placeOpening(
          host,
          input.type,
          input.offset,
          input.width,
        );
        return result.ok ? openingResult(plan, result.openingId) : result;
      },
    },
    {
      type: { type: "string", enum: ["door", "window"] },
      wallId: {
        ...idSchema,
        description: "ID of a continuous host wall segment from get_plan.",
      },
      offset: {
        type: "number",
        minimum: 0,
        description: "Distance in cm from wall endpoint a toward b.",
      },
      width: widthSchema,
    },
    ["type", "wallId", "offset", "width"],
  ),
  editTool(
    {
      name: "update_opening",
      description:
        "Resize a wall-hosted door or window, or set a door's hinge edge or swing side. Width is in cm along the existing continuous host; the editor clamps an oversized width and moves its offset only as needed to fit. Hinge start is nearer wall endpoint a. Inside swings toward the normal (-dy, dx) of the directed wall a to b. Inspect wallChanges for any normalized junctions or attachments.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, [
            "openingId",
            "width",
            "hingeEdge",
            "swingSide",
          ]) ||
          !isId(input.openingId) ||
          (input.width === undefined &&
            input.hingeEdge === undefined &&
            input.swingSide === undefined) ||
          (input.width !== undefined && !isWidth(input.width)) ||
          (input.hingeEdge !== undefined &&
            input.hingeEdge !== "start" &&
            input.hingeEdge !== "end") ||
          (input.swingSide !== undefined &&
            input.swingSide !== "inside" &&
            input.swingSide !== "outside")
        ) {
          return {
            ok: false,
            error: `Provide an openingId and at least one of width (at least ${MIN_OPENING_WIDTH} cm), hingeEdge (start/end), or swingSide (inside/outside).`,
          };
        }
        const { plan, updateOpening } = useApp.getState();
        const result = updateOpening(input.openingId, {
          width: input.width,
          hingeEdge: input.hingeEdge,
          swingSide: input.swingSide,
        });
        return result.ok ? openingResult(plan, input.openingId) : result;
      },
    },
    {
      openingId: idSchema,
      width: widthSchema,
      hingeEdge: { type: "string", enum: ["start", "end"] },
      swingSide: { type: "string", enum: ["inside", "outside"] },
    },
    ["openingId"],
  ),
  editTool(
    {
      name: "remove_opening",
      description:
        "Remove a wall-hosted door or window by its opening ID. The continuous host wall and its room boundaries remain. Inspect wallChanges for any normalized junctions or attachments.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["openingId"]) ||
          !isId(input.openingId)
        ) {
          return {
            ok: false,
            error: "Provide the openingId of an existing door or window.",
          };
        }
        const { plan, removeOpening } = useApp.getState();
        const result = removeOpening(input.openingId);
        return result.ok
          ? {
              ...result,
              units: "cm",
              openingId: input.openingId,
              wallChanges: describeWallChanges(plan, useApp.getState().plan),
            }
          : result;
      },
    },
    { openingId: idSchema },
    ["openingId"],
  ),
];

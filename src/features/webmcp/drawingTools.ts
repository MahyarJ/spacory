import type { Point } from "@app/schema";
import { type PlanObjectCollection, useApp } from "@app/store";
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

const bool = { type: "boolean" };
const pointsSchema = { type: "array", items: pointSchema, minItems: 2 };
const pointsAreValid = (input: unknown): input is Point[] =>
  Array.isArray(input) && input.every(isPoint);

const objectCollections: Record<string, PlanObjectCollection> = {
  fixture: "fixtures",
  label: "labels",
  cabinet: "cabinets",
  stair: "stairs",
  outline: "outdoorOutlines",
};

export const drawingTools = [
  editTool(
    {
      name: "set_plan_label",
      description:
        "Create a single-line plan label at a world-space baseline start in cm (x right, y down), or update a label's text and/or position by its ID from get_plan. For a new label provide text and position.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["labelId", "position", "text"]) ||
          (input.labelId !== undefined && !isId(input.labelId)) ||
          (input.position !== undefined && !isPoint(input.position)) ||
          (input.text !== undefined && typeof input.text !== "string") ||
          (input.position === undefined && input.text === undefined)
        )
          return {
            ok: false,
            error:
              "Provide text and/or a baseline position {x, y} in cm. Supply labelId for an edit.",
          };
        const { plan, saveLabel, labelEditor } = useApp.getState();
        if (input.labelId && labelEditor?.id === input.labelId)
          return {
            ok: false,
            error: "Finish editing this label in the editor and try again.",
          };
        const label = plan.labels?.find(({ id }) => id === input.labelId);
        if (input.labelId && !label)
          return {
            ok: false,
            error: "Call get_plan and use an existing label ID.",
          };
        const position = input.position ?? label?.position;
        const text = input.text ?? label?.text;
        if (position === undefined || text === undefined)
          return {
            ok: false,
            error: "Supply both position and text to create a label.",
          };
        const result = saveLabel(position, text, label?.id);
        return result.ok ? objectResult("labels", result.id) : result;
      },
    },
    {
      labelId: idSchema,
      position: pointSchema,
      text: { type: "string", minLength: 1 },
    },
    [],
  ),
  editTool(
    {
      name: "add_cabinet",
      description:
        "Draw a straight cabinet run. Supply two back-edge endpoints in world-space cm (x right, y down), depth in cm, and the side the footprint extends from the directed back edge. For a flush run use the wall face as the back edge. Cabinets are independent objects.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["a", "b", "depth", "side", "upperCabinets"]) ||
          !isPoint(input.a) ||
          !isPoint(input.b) ||
          !isDimension(input.depth) ||
          input.depth === 0 ||
          (input.side !== 1 && input.side !== -1) ||
          (input.upperCabinets !== undefined &&
            typeof input.upperCabinets !== "boolean")
        )
          return {
            ok: false,
            error:
              "Provide a and b in cm, a positive depth, side 1 or -1, and optionally upperCabinets.",
          };
        const result = useApp.getState().placeCabinet({
          a: input.a,
          b: input.b,
          depth: input.depth,
          side: input.side,
          upperCabinets: input.upperCabinets ?? false,
        });
        return result.ok ? objectResult("cabinets", result.id) : result;
      },
    },
    {
      a: pointSchema,
      b: pointSchema,
      depth: dimensionSchema,
      side: {
        type: "integer",
        enum: [1, -1],
        description:
          "1 extends toward (-dy, dx) of the directed back edge a to b. -1 extends toward the opposite side.",
      },
      upperCabinets: bool,
    },
    ["a", "b", "depth", "side"],
  ),
  editTool(
    {
      name: "update_cabinet",
      description:
        "Resize an existing cabinet run or change its upper-cabinet marking. Length and depth are in cm. A length edit keeps the a endpoint and the back-edge direction.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, [
            "cabinetId",
            "length",
            "depth",
            "upperCabinets",
          ]) ||
          !isId(input.cabinetId) ||
          (input.length === undefined &&
            input.depth === undefined &&
            input.upperCabinets === undefined) ||
          (input.length !== undefined &&
            (!isDimension(input.length) || input.length === 0)) ||
          (input.depth !== undefined &&
            (!isDimension(input.depth) || input.depth === 0)) ||
          (input.upperCabinets !== undefined &&
            typeof input.upperCabinets !== "boolean")
        )
          return {
            ok: false,
            error:
              "Provide cabinetId and a positive length, positive depth, or upperCabinets setting.",
          };
        const result = useApp.getState().editCabinet(input.cabinetId, {
          length: input.length,
          depth: input.depth,
          upperCabinets: input.upperCabinets,
        });
        return result.ok ? objectResult("cabinets", input.cabinetId) : result;
      },
    },
    {
      cabinetId: idSchema,
      length: dimensionSchema,
      depth: dimensionSchema,
      upperCabinets: bool,
    },
    ["cabinetId"],
  ),
  editTool(
    {
      name: "add_outline",
      description:
        "Draw an independent outdoor outline with ordered world-space vertices in cm (x right, y down). Use at least two vertices for an open outline or three for a closed outline. For a closed outline omit a duplicate closing point. Outlines do not affect rooms.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["points", "closed"]) ||
          !pointsAreValid(input.points) ||
          typeof input.closed !== "boolean"
        )
          return {
            ok: false,
            error:
              "Provide ordered points [{x, y}, ...] in cm and closed as a boolean.",
          };
        const result = useApp.getState().addOutline(input.points, input.closed);
        return result.ok ? objectResult("outdoorOutlines", result.id) : result;
      },
    },
    { points: pointsSchema, closed: bool },
    ["points", "closed"],
  ),
  editTool(
    {
      name: "update_outline",
      description:
        "Move vertices of an outdoor outline by supplying new positions in cm in the same order. Keep the existing vertex count. Moving an outline does not alter walls or rooms.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["outlineId", "points"]) ||
          !isId(input.outlineId) ||
          !pointsAreValid(input.points)
        )
          return {
            ok: false,
            error: "Provide outlineId and the full ordered points array in cm.",
          };
        const { plan, updateOutline } = useApp.getState();
        const outline = plan.outdoorOutlines?.find(
          ({ id }) => id === input.outlineId,
        );
        if (!outline)
          return {
            ok: false,
            error: "Call get_plan and use an existing outdoor outline ID.",
          };
        const result = updateOutline(outline, input.points);
        return result.ok ? objectResult("outdoorOutlines", outline.id) : result;
      },
    },
    { outlineId: idSchema, points: pointsSchema },
    ["outlineId", "points"],
  ),
  editTool(
    {
      name: "remove_plan_object",
      description:
        "Remove a fixture, plan label, cabinet run, staircase or outdoor outline by type and ID from get_plan.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["type", "objectId"]) ||
          typeof input.type !== "string" ||
          !Object.hasOwn(objectCollections, input.type) ||
          !isId(input.objectId)
        )
          return {
            ok: false,
            error:
              "Provide type fixture, label, cabinet, stair or outline and the corresponding objectId from get_plan.",
          };
        const { removePlanObject, labelEditor } = useApp.getState();
        if (input.type === "label" && labelEditor?.id === input.objectId)
          return {
            ok: false,
            error: "Finish editing this label in the editor and try again.",
          };
        const result = removePlanObject(
          objectCollections[input.type],
          input.objectId,
        );
        return result.ok ? { ...result, objectId: input.objectId } : result;
      },
    },
    {
      type: { type: "string", enum: Object.keys(objectCollections) },
      objectId: idSchema,
    },
    ["type", "objectId"],
  ),
];

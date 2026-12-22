import { exportFilenameBase, serializePlan } from "@app/io";
import { useApp } from "@app/store";
import { renderPlanSvg } from "@ui/planImage";
import { createEditorPlanLabelMeasurer } from "@ui/planLabelMeasurer";
import { editTool, hasOnlyKeys, isObject, type PlanTool } from "./toolContract";

function historyTool(name: "undo" | "redo") {
  return editTool(
    {
      name,
      description:
        name === "undo"
          ? "Undo the latest plan edit in this tab, including edits made manually. Use the current plan version to avoid undoing a newer change."
          : "Redo the next edit in the active plan's undo timeline. Use the current plan version.",
      execute(input) {
        if (!isObject(input) || Object.keys(input).length !== 0)
          return { ok: false, error: "Provide only the current planVersion." };
        const before = useApp.getState();
        if (before.labelEditor)
          return {
            ok: false,
            error: "Finish editing the label and try again.",
          };
        if (before.outlineDraft.length)
          return {
            ok: false,
            error: "Finish or cancel the current outline and try again.",
          };
        if (before.stairDraw?.confirmation)
          return {
            ok: false,
            error: "Confirm or cancel the stair landing and try again.",
          };
        if (before.hasCanvasPointer)
          return {
            ok: false,
            error: "Finish the current canvas gesture and try again.",
          };
        before[name]();
        if (useApp.getState().plan === before.plan)
          return { ok: false, error: `There is no edit to ${name}.` };
        return { ok: true, action: name };
      },
    },
    {},
    [],
  );
}

export const workflowTools: PlanTool[] = [
  historyTool("undo"),
  historyTool("redo"),
  editTool(
    {
      name: "fit_view",
      description:
        "Fit the entire plan inside the editor viewport using the same Fit plan in view action as the toolbar. Returns the view transform in CSS pixels and its scale. This adjusts the viewport without adding an undo step.",
      execute(input) {
        if (!isObject(input) || Object.keys(input).length !== 0)
          return { ok: false, error: "Provide only the current planVersion." };
        const { hasCanvasPointer, isPanning, fitView } = useApp.getState();
        if (hasCanvasPointer || isPanning)
          return {
            ok: false,
            error: "Finish the current canvas gesture and try again.",
          };
        fitView(createEditorPlanLabelMeasurer());
        return { ok: true, view: { ...useApp.getState().view } };
      },
    },
    {},
    [],
  ),
  {
    name: "export_plan_data",
    description:
      "Read a Spacory plan as JSON export text, or SVG markup using the editor's Wall lengths and Room areas options. Returns file content to the client. Use the editor's Export menu for browser downloads, PNG and clipboard actions.",
    inputSchema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["json", "svg"] },
        wallLengths: {
          type: "boolean",
          default: true,
          description: "SVG only. Include wall lengths.",
        },
        roomAreas: {
          type: "boolean",
          default: true,
          description: "SVG only. Include room areas.",
        },
      },
      required: ["format"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute(input) {
      if (
        !isObject(input) ||
        !hasOnlyKeys(input, ["format", "wallLengths", "roomAreas"]) ||
        (input.format !== "json" && input.format !== "svg") ||
        (input.wallLengths !== undefined &&
          typeof input.wallLengths !== "boolean") ||
        (input.roomAreas !== undefined &&
          typeof input.roomAreas !== "boolean") ||
        (input.format === "json" &&
          (input.wallLengths !== undefined || input.roomAreas !== undefined))
      )
        return {
          ok: false,
          error:
            "Use format json or svg. Wall lengths and room areas options apply only to SVG.",
        };
      const { plan, liveDragItems } = useApp.getState();
      if (liveDragItems)
        return {
          ok: false,
          error: "Finish the current drag to export the plan.",
        };
      const filename = `${exportFilenameBase(plan.meta.name)}.${input.format}`;
      if (input.format === "json")
        return {
          ok: true,
          filename,
          mediaType: "application/json",
          text: serializePlan(plan),
        };

      const { markup, width, height } = renderPlanSvg(plan, {
        wallLengths: input.wallLengths ?? true,
        roomAreas: input.roomAreas ?? true,
      });
      return {
        ok: true,
        filename,
        mediaType: "image/svg+xml",
        text: markup,
        widthCm: width,
        heightCm: height,
      };
    },
  },
];

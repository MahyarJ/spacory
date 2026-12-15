import type { Plan } from "@app/schema";
import { buildExportSvg, EXPORT_MARGIN } from "@geometry/exportSvg";
import { createPlanLabelMeasurer } from "./planLabelMeasurer";
import { createRoomLabelMeasurer } from "./roomLabelMeasurer";

export function renderPlanSvg(
  plan: Plan,
  options: { wallLengths: boolean; roomAreas: boolean },
) {
  return buildExportSvg(
    plan,
    EXPORT_MARGIN,
    createRoomLabelMeasurer(),
    plan.labels?.length ? createPlanLabelMeasurer() : undefined,
    options,
  );
}

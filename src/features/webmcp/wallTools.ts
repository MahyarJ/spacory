import type { Plan } from "@app/schema";
import { useApp } from "@app/store";
import {
  editTool,
  hasOnlyKeys,
  idSchema,
  isId,
  isObject,
  isPoint,
  MAX_WORLD_CM,
  pointSchema,
} from "./toolContract";

import { describeWallChanges } from "./wallChanges";

function wallResult(before: Plan, wallId: string) {
  const after = useApp.getState().plan;
  return {
    ok: true as const,
    units: "cm",
    wallId,
    wallChanges: describeWallChanges(before, after),
  };
}

const wallIdSchema = {
  ...idSchema,
  description: "Wall segment ID from get_plan.",
};

export const wallTools = [
  editTool(
    {
      name: "move_wall",
      description:
        "Translate both endpoints of a wall by a world-space delta in cm (positive x right, positive y down). Shared endpoints on adjacent walls follow the move. Normal welds or splits can change neighboring wall geometry, IDs and hosted attachments. Inspect the returned changes after the move.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["wallId", "delta"]) ||
          !isId(input.wallId) ||
          !isPoint(input.delta)
        ) {
          return {
            ok: false,
            error: "Provide an existing wallId and a valid delta {x, y} in cm.",
          };
        }
        const { plan, moveWall } = useApp.getState();
        const result = moveWall(input.wallId, input.delta, MAX_WORLD_CM);
        return result.ok ? wallResult(plan, input.wallId) : result;
      },
    },
    {
      wallId: wallIdSchema,
      delta: {
        ...pointSchema,
        description:
          "Displacement in cm, positive x right and positive y down.",
      },
    },
    ["wallId", "delta"],
  ),
  editTool(
    {
      name: "remove_wall",
      description:
        "Delete a wall segment by ID along with its hosted doors, windows and fixtures. A vacated junction can merge neighboring segments and change their IDs or attached offsets. Inspect the returned changes after removal.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["wallId"]) ||
          !isId(input.wallId)
        ) {
          return {
            ok: false,
            error: "Provide an existing wallId from get_plan.",
          };
        }
        const { plan, removeWall } = useApp.getState();
        const result = removeWall(input.wallId, MAX_WORLD_CM);
        return result.ok ? wallResult(plan, input.wallId) : result;
      },
    },
    { wallId: wallIdSchema },
    ["wallId"],
  ),
];

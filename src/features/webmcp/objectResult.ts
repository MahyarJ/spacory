import { type PlanObjectCollection, useApp } from "@app/store";

export function objectResult(collection: PlanObjectCollection, id: string) {
  const object = useApp
    .getState()
    .plan[collection]?.find((entry) => entry.id === id);
  return { ok: true as const, units: "cm", object: structuredClone(object) };
}

import { uid } from "../util/uid";
import type { Plan } from "./schema";

const entityKinds = {
  walls: "wall",
  items: "opening",
  fixtures: "fixture",
  labels: "label",
  outdoorOutlines: "outline",
  stairs: "stair",
  cabinets: "cabinet",
} as const satisfies Partial<Record<keyof Plan, string>>;

type EntityCollection = keyof typeof entityKinds;
const collections = Object.keys(entityKinds) as EntityCollection[];

export function findDuplicatePlanId(
  plan: Partial<Record<EntityCollection, unknown>>,
) {
  const seen = new Map<string, string>();
  for (const collection of collections) {
    const entities = plan[collection];
    if (!Array.isArray(entities)) continue;
    for (const [index, entity] of entities.entries()) {
      if (typeof entity?.id !== "string") continue;
      const location = `${collection}[${index}]`;
      const previous = seen.get(entity.id);
      if (previous !== undefined)
        return {
          id: entity.id,
          kind: entityKinds[collection],
          location,
          previous,
        };
      seen.set(entity.id, location);
    }
  }
}

export function planEntityIds(...plans: Plan[]) {
  const ids = new Set<string>();
  for (const plan of plans) {
    for (const collection of collections) {
      for (const { id } of plan[collection] ?? []) ids.add(id);
    }
  }
  return ids;
}

export function planIdAllocator(used: Set<string>) {
  let suffix = 0;
  return (prefix: string) => {
    const base = uid(prefix);
    let id = base;
    // Keep progress even if the random candidate repeats.
    while (used.has(id)) id = `${base}_${++suffix}`;
    used.add(id);
    return id;
  };
}

export function newPlanId(plan: Plan, prefix: string) {
  return planIdAllocator(planEntityIds(plan))(prefix);
}

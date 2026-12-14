import type { Plan } from "@app/schema";

function entityChanges<T extends { id: string }>(before: T[], after: T[]) {
  const previous = new Map(before.map((entity) => [entity.id, entity]));
  const live = new Set(after.map(({ id }) => id));
  return {
    created: after.filter(({ id }) => !previous.has(id)),
    updated: after.filter((entity) => {
      const old = previous.get(entity.id);
      return (
        old && old !== entity && JSON.stringify(old) !== JSON.stringify(entity)
      );
    }),
    removedIds: before.filter(({ id }) => !live.has(id)).map(({ id }) => id),
  };
}

export function describeWallChanges(before: Plan, after: Plan) {
  return structuredClone({
    walls: entityChanges(before.walls, after.walls),
    openings: entityChanges(before.items, after.items),
    fixtures: entityChanges(before.fixtures ?? [], after.fixtures ?? []),
  });
}

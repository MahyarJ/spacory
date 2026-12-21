import type { Plan, Point } from "@app/schema";

export type LabelMove = {
  ids: ReadonlySet<string>;
  movePoint: (point: Point) => Point;
};

export function translateLabelSelection(
  ids: ReadonlySet<string>,
  delta: Point,
): LabelMove {
  return {
    ids,
    movePoint: ({ x, y }) => ({ x: x + delta.x, y: y + delta.y }),
  };
}

export function selectionUsesDragOrigin({
  plan,
  selectedOutlines,
  selectedStairs,
  selectedCabinets,
  selectedFixtures,
}: {
  plan: Plan;
  selectedOutlines: ReadonlySet<string>;
  selectedStairs: ReadonlySet<string>;
  selectedCabinets: ReadonlySet<string>;
  selectedFixtures: ReadonlySet<string>;
}) {
  return (
    selectedOutlines.size > 0 ||
    selectedStairs.size > 0 ||
    selectedCabinets.size > 0 ||
    Boolean(
      plan.fixtures?.some(
        (fixture) => "back" in fixture && selectedFixtures.has(fixture.id),
      ),
    )
  );
}

export function getFixtureLabelSelection({
  plan,
  selectedWalls,
  selectedItems,
  selectedFixtures,
  selectedLabels,
}: {
  plan: Plan;
  selectedWalls: ReadonlySet<string>;
  selectedItems: ReadonlySet<string>;
  selectedFixtures: ReadonlySet<string>;
  selectedLabels: ReadonlySet<string>;
}) {
  if (
    selectedWalls.size ||
    selectedItems.size ||
    !selectedFixtures.size ||
    !selectedLabels.size
  )
    return null;
  const fixtures = plan.fixtures?.filter(({ id }) => selectedFixtures.has(id));
  return fixtures?.length ? { fixtures, labelIds: selectedLabels } : null;
}

export function selectionCount(
  selWalls: ReadonlySet<string>,
  selItems: ReadonlySet<string>,
  selLabels?: ReadonlySet<string>,
  selFixtures?: ReadonlySet<string>,
  selOutlines?: ReadonlySet<string>,
  selStairs?: ReadonlySet<string>,
  selCabinets?: ReadonlySet<string>,
) {
  return (
    selWalls.size +
    selItems.size +
    (selLabels?.size ?? 0) +
    (selFixtures?.size ?? 0) +
    (selOutlines?.size ?? 0) +
    (selStairs?.size ?? 0) +
    (selCabinets?.size ?? 0)
  );
}

export function isWallOnlySelection(
  selWalls: ReadonlySet<string>,
  selItems: ReadonlySet<string>,
  selLabels: ReadonlySet<string>,
  selFixtures?: ReadonlySet<string>,
  selOutlines?: ReadonlySet<string>,
  selStairs?: ReadonlySet<string>,
  selCabinets?: ReadonlySet<string>,
) {
  return (
    selWalls.size > 0 &&
    selectionCount(
      selWalls,
      selItems,
      selLabels,
      selFixtures,
      selOutlines,
      selStairs,
      selCabinets,
    ) === selWalls.size
  );
}

export function hasSelectedDoor(plan: Plan, selItems: Set<string>) {
  if (selItems.size === 0) return false;
  return plan.items.some(
    (item) => selItems.has(item.id) && item.type === "door",
  );
}

/** A verb the floating options bar can offer for the current selection. */
export type SelectionAction =
  | "remove"
  | "hinge"
  | "swing"
  | "duplicate"
  | "reverse-stair";

/**
 * The action controls that apply to a selection, in the order the bar shows
 * them — the decision behind `PropertiesPanel`' buttons, lifted out so it is
 * testable without a DOM.
 *
 * `Delete` removes any selection. `H`/`S` apply when a door is selected.
 * A single fixture offers Duplicate. A single stair offers Reverse direction.
 */
export function selectionActions(
  plan: Plan,
  selWalls: Set<string>,
  selItems: Set<string>,
  selLabels?: ReadonlySet<string>,
  selFixtures?: ReadonlySet<string>,
  selOutlines?: ReadonlySet<string>,
  selStairs?: ReadonlySet<string>,
  selCabinets?: ReadonlySet<string>,
): SelectionAction[] {
  const count = selectionCount(
    selWalls,
    selItems,
    selLabels,
    selFixtures,
    selOutlines,
    selStairs,
    selCabinets,
  );
  if (count === 0) return [];
  if (count === 1 && selFixtures?.size === 1) return ["duplicate", "remove"];
  if (count === 1 && selStairs?.size === 1) return ["reverse-stair", "remove"];
  return hasSelectedDoor(plan, selItems)
    ? ["remove", "hinge", "swing"]
    : ["remove"];
}

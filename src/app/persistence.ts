import { applyPatch, compare, type Operation } from "fast-json-patch";
import type { History } from "./history";
import { coercePlan } from "./io";
import type { Plan } from "./schema";

/** localStorage key under which the undo history is autosaved. */
export const HISTORY_STORAGE_KEY = "spacory.history";
export const FIXTURE_HISTORY_STORAGE_KEY = "spacory.history.fixtures";

/** The live editor and PR previews share the autosave key and envelope. */
const HISTORY_FORMAT = 3;
const PREVIEW_HISTORY_FORMAT = 4;

function serializeHistory(history: History): string {
  return JSON.stringify({
    format: HISTORY_FORMAT,
    toiletHistoryNormalized: true,
    ...history,
  });
}

function getStorage(): Storage | null {
  try {
    // Accessing localStorage can throw (disabled cookies, sandboxed iframes).
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** Accept only well-formed arrays of JSON-Patch operation arrays. */
function asPatchList(value: unknown): Operation[][] {
  if (!Array.isArray(value)) return [];
  return value.every((step) => Array.isArray(step))
    ? (value as Operation[][])
    : [];
}

function hasLiveFixtures(plan: Pick<Plan, "fixtures"> | null): boolean {
  if (!plan || typeof plan !== "object") return false;
  const { fixtures } = plan;
  return (
    fixtures === undefined ||
    (Array.isArray(fixtures) &&
      fixtures.every(
        (fixture) =>
          fixture?.type === "sink" &&
          "wallAttach" in fixture &&
          typeof fixture.wallAttach?.wallId === "string",
      ))
  );
}

function touchesFixtures(path: unknown): boolean {
  return (
    path === "" ||
    path === "/fixtures" ||
    (typeof path === "string" && path.startsWith("/fixtures/"))
  );
}

function canShareHistory({ present, past, future }: History): boolean {
  if (!hasLiveFixtures(present)) return false;

  // Replay only the fixture subtree. Whole-document patches still take effect,
  // and a width/type/mount change is checked together with the rest of its step.
  return [past, future].every((stack) => {
    let plan: Pick<Plan, "fixtures"> =
      present.fixtures === undefined ? {} : { fixtures: present.fixtures };
    try {
      for (let i = stack.length - 1; i >= 0; i--) {
        const patches = stack[i].filter(
          (op) =>
            touchesFixtures(op?.path) ||
            (op && "from" in op && touchesFixtures(op.from)),
        );
        if (!patches.length) continue;
        plan = applyPatch(plan, patches, true, false).newDocument;
        if (!hasLiveFixtures(plan)) return false;
      }
    } catch {
      return false;
    }
    return true;
  });
}

function containsToilet(fixtures: unknown): boolean {
  const entries = Array.isArray(fixtures) ? fixtures : [fixtures];
  return entries.some((entry) => entry?.type === "toilet");
}

function patchRestoresToilet(patch: Operation[]): boolean {
  return patch.some((op) => {
    if (!op || typeof op.path !== "string" || !("value" in op)) return false;
    if (op.path === "" && op.value && typeof op.value === "object")
      return "fixtures" in op.value && containsToilet(op.value.fixtures);
    if (op.path !== "/fixtures" && !op.path.startsWith("/fixtures/"))
      return false;
    return (
      containsToilet(op.value) ||
      (op.path.endsWith("/type") && op.value === "toilet")
    );
  });
}

function migrateToiletStack(
  original: Plan,
  normalized: Plan,
  stack: Operation[][],
): Operation[][] {
  const migrated: Operation[][] = [];
  // Replay from the saved plan first. Offset-only patches refer to the
  // original width, so applying them to a normalized toilet shifts its center.
  for (let i = stack.length - 1; i >= 0; i--) {
    try {
      original = applyPatch(original, stack[i], true, false).newDocument;
      const next = coercePlan(original);
      if (typeof original.meta?.updatedAt === "string")
        next.meta.updatedAt = original.meta.updatedAt;
      migrated.push(compare(normalized, next));
      normalized = next;
    } catch {
      // Older steps in this direction depend on the failed patch.
      break;
    }
  }
  return migrated.reverse();
}

function readStoredHistory(storage: Storage, key: string) {
  try {
    const text = storage.getItem(key);
    if (!text) return null;
    const raw = JSON.parse(text);
    if (
      raw?.format !== HISTORY_FORMAT &&
      raw?.format !== PREVIEW_HISTORY_FORMAT &&
      raw?.format !== 2
    )
      return null;
    const past = asPatchList(raw.past);
    const future = asPatchList(raw.future);
    // An old draft's fixture patches refer to free-standing geometry. Loading
    // them after migrating the current plan could recreate invalid fixtures.
    const draftTimeline =
      raw.format === 2 &&
      ((Array.isArray(raw.present?.fixtures) &&
        raw.present.fixtures.length > 0) ||
        [...past, ...future].some((step) =>
          step.some(
            (op) =>
              typeof op?.path === "string" &&
              (op.path === "/fixtures" || op.path.startsWith("/fixtures/")),
          ),
        ));
    const present = coercePlan(raw.present);
    const history: History = { present, past, future };
    const source: History = { present: raw.present, past, future };
    if (draftTimeline) {
      history.past = [];
      history.future = [];
    }
    if (
      raw.format === HISTORY_FORMAT &&
      raw.toiletHistoryNormalized !== true &&
      (containsToilet(raw.present.fixtures) ||
        past.some(patchRestoresToilet) ||
        future.some(patchRestoresToilet))
    ) {
      history.past = migrateToiletStack(raw.present, present, past);
      history.future = migrateToiletStack(raw.present, present, future);
    }
    return {
      text,
      history,
      source: raw.format === 2 ? history : source,
      format: raw.format,
    };
  } catch {
    return null;
  }
}

/** Rehydrate the current draft and move any incompatible older preview save. */
export function loadPersistedHistory(): History | null {
  const storage = getStorage();
  if (!storage) return null;
  const isolated = readStoredHistory(storage, FIXTURE_HISTORY_STORAGE_KEY);
  const shared = readStoredHistory(storage, HISTORY_STORAGE_KEY);
  if (!shared) return isolated?.history ?? null;

  if (!canShareHistory(shared.source)) {
    const history = isolated?.history ?? shared.history;
    try {
      if (!isolated) {
        storage.setItem(FIXTURE_HISTORY_STORAGE_KEY, serializeHistory(history));
      }
      if (storage.getItem(HISTORY_STORAGE_KEY) === shared.text)
        storage.removeItem(HISTORY_STORAGE_KEY);
    } catch {
      // Keep the older save in place if its copy could not be stored.
    }
    return history;
  }
  if (isolated) return isolated.history;
  if (shared.format === PREVIEW_HISTORY_FORMAT) {
    try {
      if (storage.getItem(HISTORY_STORAGE_KEY) === shared.text)
        storage.setItem(HISTORY_STORAGE_KEY, serializeHistory(shared.history));
    } catch {
      // The preview can still load format 4 if rewriting it fails.
    }
  }
  return shared.history;
}

/**
 * Best-effort write of the undo history to localStorage; never throws.
 * If the full history exceeds the storage quota, falls back to persisting just
 * the current plan so basic autosave still works.
 */
export function savePersistedHistory(history: History): void {
  const storage = getStorage();
  if (!storage) return;
  const key = canShareHistory(history)
    ? HISTORY_STORAGE_KEY
    : FIXTURE_HISTORY_STORAGE_KEY;
  const write = (h: History) => storage.setItem(key, serializeHistory(h));
  try {
    write(history);
  } catch {
    try {
      // Quota exceeded: drop undo/redo stacks, keep the current plan.
      write({ past: [], present: history.present, future: [] });
    } catch {
      // Storage genuinely unavailable — autosave is best-effort.
      return;
    }
  }
  if (key === HISTORY_STORAGE_KEY)
    removeHistory(storage, FIXTURE_HISTORY_STORAGE_KEY);
}

function removeHistory(storage: Storage, key: string) {
  try {
    storage.removeItem(key);
  } catch {
    // ignore
  }
}

/** Remove the autosaved history (e.g. for a future "new document" action). */
export function clearPersistedHistory(): void {
  const storage = getStorage();
  if (!storage) return;
  removeHistory(storage, HISTORY_STORAGE_KEY);
  removeHistory(storage, FIXTURE_HISTORY_STORAGE_KEY);
}

import type { Operation } from "fast-json-patch";
import type { History } from "./history";
import { coercePlan, DuplicatePlanIdError } from "./io";

/** localStorage key under which the undo history is autosaved. */
export const HISTORY_STORAGE_KEY = "spacory.history";
const REPLACEMENT_HISTORY_KEY = "spacory.history.after-recovery";
type HistoryStorageKey =
  | typeof HISTORY_STORAGE_KEY
  | typeof REPLACEMENT_HISTORY_KEY;

/** Bump if the persisted envelope shape changes incompatibly. */
const HISTORY_FORMAT = 3;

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

const emptyAutosave = { history: null, recoveryPlanJson: null };
type LoadedAutosave = {
  history: History | null;
  recoveryPlanJson: string | null;
};

function readAutosave(
  storage: Storage,
  key: HistoryStorageKey,
): LoadedAutosave {
  try {
    const text = storage.getItem(key);
    if (!text) return emptyAutosave;
    const raw = JSON.parse(text);
    if (raw?.format !== HISTORY_FORMAT && raw?.format !== 2)
      return emptyAutosave;
    let present: History["present"];
    try {
      present = coercePlan(raw.present);
    } catch (error) {
      if (error instanceof DuplicatePlanIdError) {
        return {
          history: null,
          recoveryPlanJson: JSON.stringify(raw.present, null, 2),
        };
      }
      return emptyAutosave;
    }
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
    return {
      history: {
        present,
        past: draftTimeline ? [] : past,
        future: draftTimeline ? [] : future,
      },
      recoveryPlanJson: null,
    };
  } catch {
    return emptyAutosave;
  }
}

/** Preserve the original storage entry whenever its IDs prevent restoration. */
export function openAutosave(): LoadedAutosave & {
  storageKey: HistoryStorageKey;
} {
  const storage = getStorage();
  if (!storage) return { ...emptyAutosave, storageKey: HISTORY_STORAGE_KEY };
  const original = readAutosave(storage, HISTORY_STORAGE_KEY);
  const replacement = readAutosave(storage, REPLACEMENT_HISTORY_KEY);
  // An older build can still edit the original entry after a downgrade.
  // Once separate work has been saved, keep using it on the next upgrade.
  if (original.recoveryPlanJson || replacement.history) {
    return {
      history: replacement.history,
      recoveryPlanJson: original.recoveryPlanJson,
      storageKey: REPLACEMENT_HISTORY_KEY,
    };
  }
  return { ...original, storageKey: HISTORY_STORAGE_KEY };
}

/** Read the active history. Undo and redo patches are checked when applied. */
export function loadPersistedHistory(): History | null {
  return openAutosave().history;
}

/**
 * Best-effort write of the undo history to localStorage; never throws.
 * If the full history exceeds the storage quota, falls back to persisting just
 * the current plan so basic autosave still works.
 */
export function savePersistedHistory(
  history: History,
  storageKey: HistoryStorageKey = HISTORY_STORAGE_KEY,
): void {
  const storage = getStorage();
  if (!storage) return;
  const write = (h: History) =>
    storage.setItem(
      storageKey,
      JSON.stringify({ format: HISTORY_FORMAT, ...h }),
    );
  try {
    write(history);
  } catch {
    try {
      // Quota exceeded: drop undo/redo stacks, keep the current plan.
      write({ past: [], present: history.present, future: [] });
    } catch {
      // Storage genuinely unavailable — autosave is best-effort.
    }
  }
}

/** Remove the autosaved history (e.g. for a future "new document" action). */
export function clearPersistedHistory(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(REPLACEMENT_HISTORY_KEY);
    storage.removeItem(HISTORY_STORAGE_KEY);
  } catch {
    // ignore
  }
}

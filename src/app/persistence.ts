import { applyPatch, compare, type Operation } from "fast-json-patch";
import { uid } from "../util/uid";
import type { History } from "./history";
import { coercePlan } from "./io";
import type { Plan } from "./schema";

/** localStorage key under which the undo history is autosaved. */
export const HISTORY_STORAGE_KEY = "spacory.history";
export const FIXTURE_HISTORY_STORAGE_KEY = "spacory.history.fixtures.live";
export const PREVIEW_FIXTURE_HISTORY_STORAGE_KEY = "spacory.history.fixtures";

/** The live editor and PR previews share the autosave key and envelope. */
const HISTORY_FORMAT = 3;
const PREVIEW_HISTORY_FORMAT = 4;

type FixtureSave = { key: string; revision: string | null };
type HistoryMetadata = {
  fixtureRevision?: string;
  replacedFixtureSave?: FixtureSave;
};

function isPreviewEditor(): boolean {
  return /(?:^|\/)preview\/pr-\d+(?:\/|$)/.test(
    globalThis.location?.pathname ?? "",
  );
}

function fixtureHistoryKey(preview: boolean): string {
  return preview
    ? PREVIEW_FIXTURE_HISTORY_STORAGE_KEY
    : FIXTURE_HISTORY_STORAGE_KEY;
}

function fixtureRevision(): string {
  return globalThis.crypto?.randomUUID?.() ?? uid("save");
}

function serializeHistory(
  history: History,
  metadata: HistoryMetadata = {},
): string {
  return JSON.stringify({
    format: HISTORY_FORMAT,
    toiletHistoryNormalized: true,
    ...metadata,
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

function readHistoryEnvelope(storage: Storage, key: string) {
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
    return {
      text,
      raw,
      format: raw.format,
      fixtureRevision:
        typeof raw.fixtureRevision === "string" ? raw.fixtureRevision : null,
      replacedFixtureSave: raw.replacedFixtureSave as FixtureSave | undefined,
    };
  } catch {
    return null;
  }
}

function readStoredHistory(storage: Storage, key: string) {
  const envelope = readHistoryEnvelope(storage, key);
  if (!envelope) return null;
  const { raw, ...metadata } = envelope;
  try {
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
      ...metadata,
      history,
      source: raw.format === 2 ? history : source,
    };
  } catch {
    return null;
  }
}

/** Rehydrate the current draft and move any incompatible older preview save. */
export function loadPersistedHistory(): History | null {
  const storage = getStorage();
  if (!storage) return null;
  const key = fixtureHistoryKey(isPreviewEditor());
  const isolated = readStoredHistory(storage, key);
  const shared = readStoredHistory(storage, HISTORY_STORAGE_KEY);
  if (!shared) return isolated?.history ?? null;

  if (!canShareHistory(shared.source)) {
    const history = isolated?.history ?? shared.history;
    try {
      if (!isolated) {
        storage.setItem(
          key,
          serializeHistory(history, { fixtureRevision: fixtureRevision() }),
        );
      }
      if (storage.getItem(HISTORY_STORAGE_KEY) === shared.text)
        storage.removeItem(HISTORY_STORAGE_KEY);
    } catch {
      // Keep the older save in place if its copy could not be stored.
    }
    return history;
  }
  if (isolated) {
    const replaced = shared.replacedFixtureSave;
    if (replaced?.key !== key || replaced.revision !== isolated.fixtureRevision)
      return isolated.history;
    // The shared write committed the replacement even if deleting the old
    // fixture save was interrupted.
    removeHistory(storage, key, isolated.text);
  }
  if (shared.format === PREVIEW_HISTORY_FORMAT) {
    try {
      if (storage.getItem(HISTORY_STORAGE_KEY) === shared.text)
        storage.setItem(
          HISTORY_STORAGE_KEY,
          serializeHistory(shared.history, {
            replacedFixtureSave: shared.replacedFixtureSave,
          }),
        );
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
  const preview = isPreviewEditor();
  const isolatedKey = fixtureHistoryKey(preview);
  const isolated = readHistoryEnvelope(storage, isolatedKey);
  // After a preview branches off, keep its edits separate even if its fixture
  // history later becomes compatible. The live editor may have since advanced.
  const share = !(preview && isolated) && canShareHistory(history);
  const key = share ? HISTORY_STORAGE_KEY : isolatedKey;
  const previousReplacement =
    share &&
    !isolated &&
    readHistoryEnvelope(storage, fixtureHistoryKey(!preview))
      ? readHistoryEnvelope(storage, HISTORY_STORAGE_KEY)?.replacedFixtureSave
      : undefined;
  const metadata: HistoryMetadata = share
    ? isolated
      ? {
          replacedFixtureSave: {
            key: isolatedKey,
            revision: isolated.fixtureRevision,
          },
        }
      : {
          replacedFixtureSave: previousReplacement,
        }
    : { fixtureRevision: fixtureRevision() };
  const write = (h: History) =>
    storage.setItem(key, serializeHistory(h, metadata));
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
  if (share && isolated) removeHistory(storage, isolatedKey, isolated.text);
}

function removeHistory(storage: Storage, key: string, expected?: string) {
  try {
    if (expected === undefined || storage.getItem(key) === expected)
      storage.removeItem(key);
  } catch {
    // ignore
  }
}

/** Remove the autosaved history (e.g. for a future "new document" action). */
export function clearPersistedHistory(): void {
  const storage = getStorage();
  if (!storage) return;
  const preview = isPreviewEditor();
  const key = fixtureHistoryKey(preview);
  if (!preview || !readHistoryEnvelope(storage, key)) {
    removeHistory(storage, HISTORY_STORAGE_KEY);
  }
  removeHistory(storage, key);
}

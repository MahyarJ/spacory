import type { Operation } from "fast-json-patch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commit, createHistory, type History, redo, undo } from "./history";
import {
  clearPersistedHistory,
  FIXTURE_HISTORY_STORAGE_KEY,
  HISTORY_STORAGE_KEY,
  loadPersistedHistory,
  PREVIEW_FIXTURE_HISTORY_STORAGE_KEY,
  savePersistedHistory,
} from "./persistence";
import {
  createInitialPlan,
  type FreeFixture,
  type Plan,
  type Staircase,
  type StairFlight,
  type WallFixture,
} from "./schema";

/** Minimal in-memory localStorage stand-in for the node test environment. */
function makeStorage(overrides: Partial<Storage> = {}): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => map.delete(k),
    setItem: (k, v) => {
      map.set(k, v);
    },
    ...overrides,
  };
}

function planNamed(name: string, wallX: number): Plan {
  const base = createInitialPlan();
  return {
    ...base,
    meta: { ...base.meta, name },
    walls: [
      { id: "w1", a: { x: 0, y: 0 }, b: { x: wallX, y: 0 }, thickness: 10 },
    ],
    items: [],
  };
}

const undoPatch: Operation[] = [
  { op: "replace", path: "/walls/0/b/x", value: 100 },
];
const redoPatch: Operation[] = [
  { op: "replace", path: "/walls/0/b/x", value: 300 },
];

function sampleHistory(): History {
  return {
    past: [undoPatch],
    present: planNamed("current", 200),
    future: [redoPatch],
  };
}

const electrical: FreeFixture = {
  id: "electrical",
  type: "electrical",
  width: 60,
  depth: 60,
  angle: 0,
  back: { x: 150, y: 120 },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("savePersistedHistory / loadPersistedHistory", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", makeStorage());
  });

  it("round-trips present plan and patch stacks", () => {
    savePersistedHistory(sampleHistory());
    const loaded = loadPersistedHistory();

    expect(loaded?.present.meta.name).toBe("current");
    expect(loaded?.present.walls).toEqual(sampleHistory().present.walls);
    expect(loaded?.past).toEqual([undoPatch]);
    expect(loaded?.future).toEqual([redoPatch]);
  });

  it("writes the live editor's format for an autosaved wall plan", () => {
    savePersistedHistory(sampleHistory());
    const saved = JSON.parse(localStorage.getItem(HISTORY_STORAGE_KEY)!);
    expect(saved.format).toBe(3);
    expect(saved.present.walls).toEqual(sampleHistory().present.walls);
    expect(saved.past).toEqual([undoPatch]);
    expect(saved.future).toEqual([redoPatch]);
  });

  it("converts preview-format wall autosaves back to the shared format on load", () => {
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 4, ...sampleHistory() }),
    );
    const loaded = loadPersistedHistory()!;
    expect(loaded.present.walls).toEqual(sampleHistory().present.walls);
    expect(undo(loaded).present.walls[0].b.x).toBe(100);
    expect(redo(loaded).present.walls[0].b.x).toBe(300);
    const shared = JSON.parse(localStorage.getItem(HISTORY_STORAGE_KEY)!);
    expect(shared.format).toBe(3);
    expect(shared.past).toEqual([undoPatch]);
    expect(shared.future).toEqual([redoPatch]);
  });

  it("keeps an undone electrical placement out of the live save and restores it in the fixture editor", () => {
    const shared = sampleHistory();
    savePersistedHistory(shared);
    const liveSave = localStorage.getItem(HISTORY_STORAGE_KEY);
    const placed = commit(shared, {
      ...shared.present,
      fixtures: [electrical],
    });
    const undone = undo(placed);
    expect(undone.present.fixtures).toBeUndefined();
    savePersistedHistory(undone);

    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(liveSave);
    expect(localStorage.getItem(FIXTURE_HISTORY_STORAGE_KEY)).not.toBeNull();
    const reloaded = loadPersistedHistory()!;
    expect(reloaded.future).toEqual(undone.future);
    expect(redo(reloaded).present.fixtures).toEqual([electrical]);
    savePersistedHistory(createHistory(reloaded.present));
    expect(localStorage.getItem(FIXTURE_HISTORY_STORAGE_KEY)).toBeNull();
    expect(loadPersistedHistory()?.future).toEqual([]);
  });

  it("keeps later live edits across the upgrade while a preview can resume its fixture draft", () => {
    const shared = sampleHistory();
    savePersistedHistory(shared);
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-170/" });
    const draft = undo(
      commit(shared, { ...shared.present, fixtures: [electrical] }),
    );
    savePersistedHistory(draft);
    const isolated = localStorage.getItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY);
    expect(isolated).not.toBeNull();
    vi.stubGlobal("location", { pathname: "/spacory/" });
    const liveEdit = commit(shared, planNamed("Extended live wall", 460));
    // The deployed live editor writes format 3 without preview metadata.
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 3, ...liveEdit }),
    );
    const live = loadPersistedHistory()!;
    expect(live.present.walls[0].b.x).toBe(460);
    savePersistedHistory(
      commit(live, {
        ...live.present,
        meta: { ...live.present.meta, name: "Renamed live plan" },
      }),
    );
    const liveSave = localStorage.getItem(HISTORY_STORAGE_KEY);
    expect(localStorage.getItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY)).toBe(
      isolated,
    );

    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-170/" });
    const resumed = loadPersistedHistory()!;
    expect(redo(resumed).present.fixtures).toEqual([electrical]);
    savePersistedHistory(
      commit(resumed, {
        ...resumed.present,
        meta: { ...resumed.present.meta, name: "Renamed preview plan" },
      }),
    );
    expect(loadPersistedHistory()?.present.meta.name).toBe(
      "Renamed preview plan",
    );
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(liveSave);
    clearPersistedHistory();
    expect(
      localStorage.getItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY),
    ).toBeNull();
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(liveSave);
  });

  it("honors a committed shared save when deleting the replaced fixture history is interrupted", () => {
    const storage = makeStorage();
    vi.stubGlobal("localStorage", storage);
    const removeItem = vi.spyOn(storage, "removeItem");
    const isolated = createHistory({
      ...planNamed("Earlier fixture plan", 200),
      fixtures: [electrical],
    });
    savePersistedHistory(isolated);
    const stale = storage.getItem(FIXTURE_HISTORY_STORAGE_KEY);
    expect(stale).not.toBeNull();
    removeItem.mockImplementation(() => {
      throw new Error("Interrupted after writing");
    });

    const replacement = createHistory(planNamed("Replacement", 410));
    savePersistedHistory(replacement);
    expect(storage.getItem(FIXTURE_HISTORY_STORAGE_KEY)).toBe(stale);
    const restored = loadPersistedHistory()!;
    expect(restored.present.walls[0].b.x).toBe(410);
    expect(restored.present.fixtures).toBeUndefined();
    expect(storage.getItem(FIXTURE_HISTORY_STORAGE_KEY)).toBe(stale);

    const newerDraft = commit(restored, {
      ...restored.present,
      fixtures: [electrical],
    });
    savePersistedHistory(newerDraft);
    expect(loadPersistedHistory()?.present.fixtures).toEqual([electrical]);
    expect(loadPersistedHistory()?.present.walls[0].b.x).toBe(410);
  });

  it.each([
    3, 4,
  ])("moves a format %d autosave with preview-only Redo out of the shared key", (format) => {
    const shared = sampleHistory();
    const undone = undo(
      commit(shared, { ...shared.present, fixtures: [electrical] }),
    );
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({ format, ...undone }),
    );
    const reloaded = loadPersistedHistory()!;
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBeNull();
    expect(reloaded.past).toEqual(undone.past);
    expect(redo(reloaded).present.fixtures).toEqual([electrical]);
    expect(loadPersistedHistory()?.future).toEqual(undone.future);
  });

  it("checks nested fixture edits in both history directions and shares wall-backed sink-only saves", () => {
    const wallSink: WallFixture = {
      id: "sink",
      type: "sink",
      depth: 60,
      side: 1,
      wallAttach: { wallId: "w1", offset: 75, length: 60 },
    };
    const independentSink = {
      ...electrical,
      id: wallSink.id,
      type: wallSink.type,
    };
    const plan = { ...planNamed("Sink", 300), fixtures: [wallSink] };
    const safe = commit(createHistory(plan), {
      ...plan,
      fixtures: [
        { ...wallSink, wallAttach: { ...wallSink.wallAttach, offset: 95 } },
      ],
    });
    savePersistedHistory(safe);
    const shared = localStorage.getItem(HISTORY_STORAGE_KEY);
    expect(shared).not.toBeNull();
    expect(loadPersistedHistory()?.past).toEqual(safe.past);

    const detached = commit(safe, { ...plan, fixtures: [independentSink] });
    for (const unsafe of [detached, undo(detached), commit(detached, plan)]) {
      savePersistedHistory(unsafe);
      expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(shared);
      const restored = loadPersistedHistory();
      expect(restored?.past).toEqual(unsafe.past);
      expect(restored?.future).toEqual(unsafe.future);
    }
  });

  it("restores fixed toilet geometry from preview data and its saved undo patches", () => {
    const plan = planNamed("Bathroom", 300);
    const fixed: WallFixture = {
      id: "toilet",
      type: "toilet",
      depth: 70,
      side: 1,
      wallAttach: { wallId: "w1", offset: 100, length: 40 },
    };
    const legacy = {
      ...fixed,
      depth: 80,
      wallAttach: { ...fixed.wallAttach, offset: 85, length: 70 },
    };
    const edited = {
      ...legacy,
      depth: 90,
      wallAttach: { ...legacy.wallAttach, offset: 75, length: 90 },
    };
    const first = commit(createHistory(plan), { ...plan, fixtures: [legacy] });
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({
        format: 3,
        ...commit(first, { ...plan, fixtures: [edited] }),
      }),
    );

    const restored = loadPersistedHistory()!;
    expect(restored.present.fixtures).toEqual([fixed]);
    const previous = undo(restored);
    expect(previous.present.fixtures).toEqual([fixed]);
    expect(redo(previous).present.fixtures).toEqual([fixed]);
  });

  it("preserves toilet centers in both directions across a preview autosave reload", () => {
    const plan = planNamed("Bathroom", 300);
    const toilet: WallFixture = {
      id: "toilet",
      type: "toilet",
      depth: 80,
      side: 1,
      wallAttach: { wallId: "w1", offset: 115, length: 70 },
    };
    const present = { ...plan, fixtures: [toilet] };
    const moveTo = (offset: number): Operation[] => [
      { op: "replace", path: "/fixtures/0/wallAttach/offset", value: offset },
    ];
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({
        format: 3,
        present,
        past: [moveTo(85)],
        future: [moveTo(145)],
      }),
    );

    const restored = loadPersistedHistory()!;
    const fixedAt = (offset: number) => [
      {
        ...toilet,
        depth: 70,
        wallAttach: { ...toilet.wallAttach, offset, length: 40 },
      },
    ];
    expect(restored.present.fixtures).toEqual(fixedAt(130));
    const undone = undo(restored);
    expect(undone.present.fixtures).toEqual(fixedAt(100));
    savePersistedHistory(undone);
    const reloaded = loadPersistedHistory()!;
    expect(redo(reloaded).present.fixtures).toEqual(fixedAt(130));
    expect(redo(redo(reloaded)).present.fixtures).toEqual(fixedAt(160));
  });

  it("migrates a deleted toilet and its earlier moves even when the current plan has none", () => {
    const plan = planNamed("Bathroom", 300);
    const toilet: WallFixture = {
      id: "toilet",
      type: "toilet",
      depth: 80,
      side: 1,
      wallAttach: { wallId: "w1", offset: 85, length: 70 },
    };
    const placed = commit(createHistory(plan), { ...plan, fixtures: [toilet] });
    const moved = commit(placed, {
      ...plan,
      fixtures: [
        { ...toilet, wallAttach: { ...toilet.wallAttach, offset: 115 } },
      ],
    });
    const deleted = commit(moved, { ...plan, fixtures: [] });
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 3, ...deleted }),
    );
    const restored = loadPersistedHistory()!;
    const beforeDelete = undo(restored);
    expect(beforeDelete.present.fixtures?.[0]).toMatchObject({
      depth: 70,
      wallAttach: { offset: 130, length: 40 },
    });
    expect(undo(beforeDelete).present.fixtures?.[0]).toMatchObject({
      depth: 70,
      wallAttach: { offset: 100, length: 40 },
    });
    expect(redo(beforeDelete).present.fixtures).toEqual([]);
  });

  it.each([
    "walls",
    "openings",
    "multiple entity kinds",
  ])("replaces an invalid autosave with the next valid edit when IDs repeat in %s", (fixture) => {
    const saved = sampleHistory();
    const [host] = saved.present.walls;
    const window = {
      id: "window",
      type: "window" as const,
      wallAttach: { wallId: host.id, offset: 30, length: 80 },
      thickness: 18,
      props: {},
    };
    if (fixture === "walls") {
      saved.present.walls.push({
        ...host,
        a: { x: 0, y: 300 },
        b: { x: 200, y: 300 },
      });
    } else if (fixture === "openings") {
      saved.present.items = [window, { ...window }];
    } else {
      saved.present.items = [{ ...window, id: host.id }];
    }
    savePersistedHistory(saved);
    expect(loadPersistedHistory()).toBeNull();

    const newWork = createHistory(planNamed("new work", 400));
    savePersistedHistory(newWork);
    expect(localStorage.length).toBe(1);
    expect(loadPersistedHistory()?.present.walls).toEqual(
      newWork.present.walls,
    );
  });

  it("restores stairs and reapplies creation and direction patches across reloads", () => {
    const plan = createInitialPlan();
    const flight: StairFlight = {
      id: "main-flight",
      a: { x: 30, y: 40 },
      b: { x: 250, y: 30 },
      width: 95,
      treadCount: 12,
      upTo: "b",
    };
    const placed = commit(createHistory(plan), { ...plan, stairs: [flight] });
    const reversed = commit(placed, {
      ...placed.present,
      stairs: [{ ...flight, upTo: "a" }],
    });
    savePersistedHistory(reversed);
    const restored = loadPersistedHistory()!;
    expect(restored.present.stairs).toEqual([{ ...flight, upTo: "a" }]);
    const beforeReverse = undo(restored);
    expect(beforeReverse.present.stairs).toEqual([flight]);
    const beforePlacement = undo(beforeReverse);
    expect(beforePlacement.present).not.toHaveProperty("stairs");
    savePersistedHistory(beforePlacement);
    expect(redo(redo(loadPersistedHistory()!)).present.stairs).toEqual(
      restored.present.stairs,
    );
  });

  it("replays legacy field patches before and after extending a reloaded stair", () => {
    const plan = createInitialPlan();
    const flight: StairFlight = {
      id: "original",
      a: { x: 0, y: 0 },
      b: { x: 280, y: 0 },
      width: 80,
      treadCount: 10,
      upTo: "b",
    };
    const placed = commit(createHistory(plan), { ...plan, stairs: [flight] });
    const resized = commit(placed, {
      ...placed.present,
      stairs: [{ ...flight, b: { x: 336, y: 0 }, treadCount: 12 }],
    });
    const reversed = commit(resized, {
      ...resized.present,
      stairs: [{ ...resized.present.stairs![0], upTo: "a" }],
    });
    savePersistedHistory(undo(reversed));
    const legacy = loadPersistedHistory()!;
    expect(legacy.past.at(-1)?.map(({ path }) => path)).toEqual(
      expect.arrayContaining(["/stairs/0/b/x", "/stairs/0/treadCount"]),
    );
    expect(legacy.future.at(-1)).toContainEqual({
      op: "replace",
      path: "/stairs/0/upTo",
      value: "a",
    });
    const restored = redo(legacy);
    expect(restored.present.stairs).toEqual(reversed.present.stairs);
    const connected: Staircase = {
      ...restored.present.stairs![0],
      after: [
        {
          treadCount: 11,
          landing: { turn: 180, side: 1, depth: 140, offset: 120 },
        },
      ],
    };
    const extended = commit(restored, {
      ...restored.present,
      stairs: [connected],
    });
    savePersistedHistory(extended);
    const reloaded = loadPersistedHistory()!;
    expect(reloaded.present.stairs).toEqual([connected]);
    const old = undo(undo(undo(reloaded)));
    expect(old.present.stairs).toEqual([flight]);
    savePersistedHistory(old);
    expect(redo(redo(redo(loadPersistedHistory()!))).present.stairs).toEqual([
      connected,
    ]);
  });

  it("rejects an invalid flight in a restored history patch", () => {
    const plan = createInitialPlan();
    savePersistedHistory({
      present: plan,
      past: [],
      future: [
        [
          {
            op: "add",
            path: "/stairs",
            value: [
              {
                id: "invalid",
                a: { x: 0, y: 0 },
                b: { x: 0, y: 0 },
                width: 100,
                treadCount: 12,
                upTo: "b",
              },
            ],
          },
        ],
      ],
    });
    const restored = loadPersistedHistory()!;
    const attempted = redo(restored);
    expect(attempted.present).toBe(restored.present);
    expect(attempted.future).toEqual([]);
  });

  it("writes under the documented key", () => {
    savePersistedHistory(sampleHistory());
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).not.toBeNull();
  });

  it("returns null when nothing is stored", () => {
    expect(loadPersistedHistory()).toBeNull();
  });

  it("returns null for a corrupt payload", () => {
    localStorage.setItem(HISTORY_STORAGE_KEY, "{ not json");
    expect(loadPersistedHistory()).toBeNull();
  });

  it("returns null for an unknown format version", () => {
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 1, past: [], present: {}, future: [] }),
    );
    expect(loadPersistedHistory()).toBeNull();
  });

  it("drops malformed patch stacks but keeps a valid present", () => {
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({
        format: 2,
        past: "not-an-array",
        present: planNamed("kept", 50),
        future: [{ not: "a patch array" }],
      }),
    );
    const loaded = loadPersistedHistory();
    expect(loaded?.present.meta.name).toBe("kept");
    expect(loaded?.past).toEqual([]);
    expect(loaded?.future).toEqual([]);
  });

  it("migrates an earlier sink draft without restoring its obsolete patches", () => {
    const previewSink = {
      id: "draft",
      type: "sink",
      width: 60,
      depth: 50,
      rotation: 45,
      position: { x: 100, y: 20 },
    };
    const present = planNamed("kept", 200);
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({
        format: 2,
        present: { ...present, fixtures: [previewSink] },
        past: [[{ op: "remove", path: "/fixtures" }]],
        future: [[{ op: "replace", path: "/fixtures/0/rotation", value: 90 }]],
      }),
    );
    const restored = loadPersistedHistory();
    expect(restored?.present.walls).toEqual(present.walls);
    expect(restored?.present.fixtures).toEqual([
      {
        id: "draft",
        type: "sink",
        wallAttach: { wallId: "w1", offset: 70, length: 60 },
        side: 1,
        depth: 50,
      },
    ]);
    expect(restored?.past).toEqual([]);
    expect(restored?.future).toEqual([]);

    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({
        format: 2,
        ...sampleHistory(),
      }),
    );
    expect(loadPersistedHistory()?.past).toEqual([undoPatch]);
    expect(loadPersistedHistory()?.future).toEqual([redoPatch]);
  });

  it("clears the stored history", () => {
    savePersistedHistory(sampleHistory());
    clearPersistedHistory();
    expect(loadPersistedHistory()).toBeNull();
  });
});

describe("graceful degradation", () => {
  it("does nothing and returns null when localStorage is unavailable", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(() => savePersistedHistory(sampleHistory())).not.toThrow();
    expect(loadPersistedHistory()).toBeNull();
  });

  it("falls back to present-only when the full history exceeds quota", () => {
    // setItem throws on the first (full) write, succeeds on the fallback.
    const map = new Map<string, string>();
    let calls = 0;
    vi.stubGlobal(
      "localStorage",
      makeStorage({
        setItem: (k, v) => {
          calls += 1;
          if (calls === 1) throw new Error("QuotaExceededError");
          map.set(k, v);
        },
        getItem: (k) => map.get(k) ?? null,
      }),
    );

    expect(() => savePersistedHistory(sampleHistory())).not.toThrow();
    expect(calls).toBe(2); // full write failed, fallback write succeeded

    const loaded = loadPersistedHistory();
    expect(loaded?.present.meta.name).toBe("current"); // current plan kept
    expect(loaded?.past).toEqual([]); // undo/redo stacks dropped
    expect(loaded?.future).toEqual([]);
  });
});

it("keeps the measurement-system timeline usable after a refresh", () => {
  vi.stubGlobal("localStorage", makeStorage());
  const metric = planNamed("systems", 250.123);
  const imperial: Plan = {
    ...metric,
    meta: { ...metric.meta, measurementSystem: "imperial" },
  };
  savePersistedHistory(commit(createHistory(metric), imperial));
  const refreshed = loadPersistedHistory()!;
  expect(refreshed.present.meta.measurementSystem).toBe("imperial");
  const undone = undo(refreshed);
  expect(undone.present.meta.measurementSystem).toBe("metric");
  expect(undone.present.walls).toEqual(metric.walls);
  expect(redo(undone).present.meta.measurementSystem).toBe("imperial");
});

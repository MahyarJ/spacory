# Architecture

A tour of how Spacory is put together and why. For the reasoning behind specific
choices, see [`DECISIONS.md`](DECISIONS.md).

## Philosophy

Keep the **domain logic pure and testable**, and keep **React/SVG as a thin view**
over a single source of truth. Geometry and (de)serialization live in plain
functions with unit tests; components mostly read state and draw.

## Directory layout

```
src/
  app/                 # state, schema, persistence — the "model"
    schema.ts          # Plan / Wall / Item types + createInitialPlan
    store.ts           # Zustand store (single source of truth + actions)
    history.ts         # diff-based undo/redo (JSON Patch)
    persistence.ts     # localStorage autosave (load/save the history)
    io.ts              # JSON serialize + validate (import/export + persistence)
    theming.ts         # theme mode persistence + <html> attribute
    selection.ts       # small selection-state helpers
    viewport.ts        # canvas pan, zoom, Fit, and label reveal
  geometry/            # pure math, no React
    wall.ts            # wall length/angle/direction, point projection
    junction.ts        # wall mitering + junction core fills
    hit.ts             # hit-testing walls and items
    rect.ts            # rect + segment/rect intersection (marquee)
    snap.ts            # grid snapping + screen↔world transform
  features/
    canvas/            # FloorPlan, SVG layers, and CanvasControls
    toolbar/           # DrawingTools, ProjectActions, Settings, and Properties
  ui/                  # shared presentational primitives, no app knowledge
    Popover.tsx        # native top-layer presentation, placement, and dismissal
    Menu.tsx           # generic menu-button (WAI-ARIA menu pattern)
    menuNavigation.ts  # pure roving-focus/key-mapping rules for Menu
  main.tsx, App.tsx, theme.css
```

## Data model (`app/schema.ts`)

A document is a `Plan`:

- `meta` — name, timestamps, `measurementSystem` (metric by default), and
  `gridSize`.
- `walls: Wall[]` — each a centerline segment `a`–`b` plus `thickness`.
- `items: Item[]` — doors/windows, a discriminated union on `type`. An item is
  **attached to a wall** by id + offset along it (`wallAttach`), not by absolute
  coordinates, so it follows the wall when the wall moves.
- Optional collections store room names, labels, wall-mounted fixtures,
  outlines, stairs, and cabinet runs.

Coordinates are stored in centimeters. The measurement system controls
display and input conversion. The canvas renders plan coordinates through
the current view transform.

## State (`app/store.ts`)

A single Zustand store holds everything: the current `plan`, `view`
(pan/zoom), `tool`, `selectedWalls`/`selectedItems`, `marquee`, theme, and the
current wall thickness. **`plan` is the source of truth** the layers render.

Every plan edit goes through one `commit(next)` chokepoint, which advances the
undo history and triggers autosave. The undo history itself lives in a
module-level value (`history`) outside React; the store mirrors `history.present`
into `plan` so components re-render.

### Undo history (`app/history.ts`)

History is **diff-based**: `present` is the full plan, while `past`/`future` hold
JSON Patches (RFC 6902, via `fast-json-patch`) to step backward/forward. Undo
applies the stored inverse patch to reconstruct the previous plan. This keeps
history tiny (a wall move is a ~3-op patch, not a full copy) so many steps can be
retained and persisted cheaply. Capped at `MAX_STEPS` as a backstop.

### Persistence (`app/persistence.ts`)

The whole history is autosaved to `localStorage` on every commit/undo/redo/load,
and rehydrated on startup. Saving keys off **discrete history commits**, so the
live wall-drag preview (which deliberately doesn't commit) is naturally excluded
— no debounce needed. `present` is validated through `io.ts` on load; a corrupt
or outdated payload is ignored. A quota failure falls back to saving present-only.
A preview shares the live editor's autosave only while the current plan and
both history stacks use fixture geometry the live editor supports. Once a
preview saves a separate fixture draft, later edits stay in that draft.
The live editor uses its own fixture history key and records when a shared
save replaces that history, so a reload can recover from interrupted cleanup.

### Serialization boundary (`app/io.ts`)

`serializePlan` / `parsePlan` are the single validated boundary for untrusted
JSON (file import **and** localStorage). `coercePlan` validates an
already-parsed value (used for nested snapshots). Validation is structural, not
version-strict: unknown `version` strings are normalized and items referencing a
missing wall are dropped, so older/partial data still loads safely.

## Rendering (`features/canvas`)

`FloorPlan.tsx` owns the `<svg>`, the pointer/keyboard handlers, and the view
transform, and composes stateless layers inside one transformed `<g>`:

- `GridLayer` — adaptive grid lines for the visible region
- `WallsLayer` — mitered wall polygons + junction core fills
- `ItemsLayer` — doors/windows drawn in each wall's local frame
- `SelectionLayer` — highlights for selected walls/items
- `MarqueeLayer` — the drag-select rectangle

Pointer position is converted screen→world via `snap.ts`
(`applyInverseViewTransform`); the pointer is captured on the `<svg>` itself so a
re-rendering child can't drop a drag.

### Editor controls

`App.tsx` renders the full-size `FloorPlan` alongside independent overlays.
`DrawingTools` owns the tool buttons, family menus, and contextual hint.
`ProjectActions` holds Import, Export, and Settings. `PropertiesPanel`
shows fields and actions for the active tool or selection at the bottom
right. `CanvasControls` provides Fit, zoom, Undo, and Redo at the bottom left.
Fit and inline label reveal use the dimensions reported by `FloorPlan`.

## Geometry (`src/geometry`)

Pure functions, each unit-tested. The notable one is **`junction.ts`**: walls are
not fixed rectangles — `computeWallGeometry` mitres each wall's corners against
its neighbours at shared nodes (angular sort + edge-line intersection), and emits
a core fill polygon for 3+-wall junctions. See `DECISIONS.md` for why this
replaced the old "cover cap" approach.

## Tooling

- **Vitest** runs app tests in randomized order. Component tests opt into
  jsdom and `@testing-library/react` per file. The agent suite uses
  `node:test`.
- **Biome** for lint + format (`biome.json`).
- **GitHub Actions**: `biome ci` → `tsc -b` → `npm test` on push/PR to `main`.

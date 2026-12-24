[![Open Spacory, the floor-plan editor, on spacory.com](public/og-image.png)](https://spacory.com/)

# 🪐 Spacory

**Spacory** is an open-source floor-plan and spatial-layout editor built with
React, TypeScript, and SVG. The goal: let anyone create and maintain floor plans
intuitively — no AutoCAD knowledge required — from simple wall layouts to
connected room structures.

🔗 **Try it live:** https://spacory.com/

---

## ✨ Features

- 📐 **Metric / Imperial** — switch between cm and m² or feet/inches and ft².
  Measurement inputs, thickness labels, and SVG/PNG exports follow the plan’s
  system; JSON files and autosave preserve it. Unit, theme, and thickness
  choices share a consistent segmented control. Change units and theme in the
  **Application menu** (⋯). Choose **GitHub** there to open the project in a
  new tab.

- **Drawing tools** — open **Structure** for Wall, Outline, and Stairs,
  **Openings** for Door and Window, or **Fixtures** for Sink, Cabinets, Toilet,
  Shower, Cooktop, and Electrical unit.
  The icon next to each menu activates its last-chosen tool.
- 🧱 **Walls** — click-to-chain or drag to draw, with grid snapping and
  thickness presets (10 / 15 / 30 cm or 4½″ / 6½″ / 12″) and custom overall thickness
- **Outlines** — choose **Outline** and click or tap to add grid-snapped
  points for features such as a rug, platform, terrace, or path. Return to
  the first point or choose **Close outline** to close the shape. Press Esc
  or choose **Outline** again to finish it open. In **Select**, drag a segment
  to move the whole outline or drag a handle to move a point. Arrow keys move
  outlines on their own or with other objects selected by Shift-click or
  marquee. Use **Remove** to delete the selection. Walls can cover outlines
  in the editor and image exports.
  Moving a wall away reveals the outline in place. Selected outlines show
  their full shape while editing. Fit, autosave, and JSON include outlines.
  Rooms and their areas are calculated from walls.
- **Cabinets** — click or tap twice, or drag, to draw a straight run. Place it
  freely or snap its back edge to a wall face, then pull it free with **Select**.
  Drag a round end handle to change its length or rotate it.
  **Properties** opens after placement. Set exact **Length** and **Depth**, and
  use **Upper cabinets** to show the dashed upper-cabinet line.
- **Stairs** — choose **Stairs**, then click or tap to anchor and place a flight.
  Keep placing points to extend the same stair, or press and drag to place one
  addition and finish. Press Esc or choose **Finish stair** to clear the
  drawing point. Switching tools pauses the chain at that point. To resume a
  finished chain, tap a marked stair end with **Stairs** active.
  Place the next point ahead to continue straight, to the side for a 90° turn,
  or to the side and back for a 180° return. The preview shows the inferred
  landing and lets you adjust its dimensions in **Properties**. A return
  starts with one flight width of depth and space for two side-by-side flights.
  If a landing would shorten a flight, the preview shows the shorter run.
  Click or tap the marked point again to confirm, or place a different point
  to revise the turn.
  New stairs use a tread depth of 28 cm (about 11 in). Dragging or resizing
  fits the nearest whole number of treads, rounding ties down. Extending an
  existing stair uses its saved tread depth. A 320 cm request at 28 cm per tread
  produces 11 treads over 308 cm, so an endpoint can land off the grid.
  In **Select**, move the whole stair or drag an endpoint or landing handle.
  Use **Properties** to edit the width, runs, landings, and tread count, or
  to reverse the ascent arrow. Field edits apply on Enter or when you leave
  the field. Use the Up and Down arrow keys in Run length to add or remove a
  whole tread. Properties shows the fitted length after you apply an edit.
  Resizing fits the closest whole-tread length that avoids overlap, with
  the shorter length preferred at a tie.
  The selected staircase shows a round handle at each intermediate flight's
  uphill edge and a square handle at each landing's arrow bend. Use **Flight**
  to highlight a flight. Run length and the round handle keep its lower end
  fixed and shift the upper end and connected flights as a group.
  **Flight tread count** is for the picked flight. Applying it updates the
  shared, read-only Tread depth and keeps every run length fixed.
  A landing snaps to the full flight width even between grid lines.
  Stairs support Shift-click and marquee selection, undo, autosave, and JSON,
  SVG, and PNG export.
- 🔵 **Smart junctions** — where walls meet, their geometry is mitered so corners
  and T/X junctions join seamlessly (no overlap patches, no gaps); very acute
  angles fall back to a clean bevel. A wall ending part-way along another splits
  it in two, so mid-span T-junctions really connect and move like any other
  junction — and removing or detaching that wall merges the two segments back
  into one
- 🚪 **Openings** — place doors and windows along a wall by click-click or by
  dragging; toggle a door's hinge edge and swing side. Openings follow their
  wall as it moves and resizes. Blocked edits show recovery steps by **Width**
  or below the drawing tools if the field is closed or placement was blocked.
- 🚰 **Fixtures** — place a **Sink** (60 × 60 cm), **Toilet**, or **Shower**
  against a wall face. A **Sink**, **Cooktop**, or **Electrical unit**
  snaps inside a cabinet run or island that fits it. Slide along the run to
  preview the position before releasing. Drag a **Cooktop** within a run or
  onto another one that fits. The fixture stays in place if you
  edit the cabinet, and the dashed **Upper cabinets** line shows through it.
  Place an **Electrical unit** against a wall or in open space to mark a
  washer, dishwasher, dryer, or other equipment. Drag an electrical unit
  between wall faces, cabinets, and open space to place it again. Use **Properties**
  to duplicate or remove fixtures and edit **Width** and **Depth** where available. Toilets
  have a fixed 40 × 70 cm footprint. Showers start open. Turn on **Enclosure**
  to draw the shower boundary. Drag wall-backed
  fixtures along the wall or onto another face. Selected fixtures on parallel
  walls keep their spacing, and selected labels can move with them. Placement
  and edits preview in blue when valid and red when blocked. Fit, autosave,
  JSON, SVG, and PNG include the fixtures.
- 🏠 **Rooms** — enclosed wall layouts automatically show a subtle room fill and
  area in the plan’s units. With Select active, choose a room and edit **Room name**
  in the **Properties** panel. Press Enter or click away to save. Leave the field
  blank to clear the name. New names can use up to 80 characters. An invalid draft
  stays in the field so you can shorten it. Labels on the canvas and in SVG and
  PNG exports wrap or abbreviate to fit, and the editor keeps the full name.
  Areas are measured to wall centrelines, and doors and windows preserve enclosure.
- 🏷️ **Plan labels** — choose **Label** in the drawing tools, click or tap anywhere
  indoors or outdoors, and type in place. Press Enter to save or tap another
  canvas point to save and place the next label. Choose **Select** to finish.
  In **Select**, drag a label to move it or select it and tap again to edit.
  Use **Remove** in **Properties** to delete selected labels. Fit, autosave,
  and exports include labels.
- 📏 **Dimensions** — every wall shows its length on-canvas; select a wall and
  type an exact length to resize it, or select a single door/window to read its
  current width and type a new one
- 🖱️ **Editing** — select / shift-multi-select / marquee-select, move walls by
  drag or arrow keys, delete, nudge thickness. Drag a junction to move every
  wall meeting there, or pull a single wall's endpoint back out of a junction
- 🔄 **Undo / redo** — diff-based history that also **survives a page refresh**
- ♻️ **Autosave** — the working plan and the viewport (pan/zoom) are persisted to
  `localStorage` and restored on reload. An invalid saved plan opens a blank
  editor, and new edits autosave as usual.
- 💾 **Import / export** — load a plan from JSON or download it from **Export → JSON**.
  If a JSON import is invalid, the editor shows the error and keeps the current
  plan. Entity IDs must be unique across the plan.
  Choose **Export → Image…** for a light plan preview in every editor theme.
  Show or hide **Wall lengths** and **Room areas** independently, then download
  PNG or SVG, or select **Copy image** to paste a PNG in supported browsers.
  On phones, use the folder icon for Import and the upload icon for Export.
  Default export filenames use `floor-plan`.
- 🧭 **Canvas** — pan with Space+drag, right-drag, scroll, two fingers, or the
  Pan tool. Zoom with pinch, Cmd/Ctrl+wheel, or the zoom buttons. **Fit** frames
  the plan within the full canvas with a small margin around it.
- 🎨 **Theming** — dark / light / system, via CSS variables
- 📱 **Touch controls** — drawing tools center on phones and wrap as needed.
  Fit, Undo, and Redo sit at the bottom left, and project actions sit at the
  bottom right. On the canvas, one finger runs the active tool and two
  fingers pan and pinch-zoom. **Properties** provides **Remove** for a
  selection and **Hinge** and **Swing** when a door is selected.
- ⚡ Built with **Vite + React + TypeScript**

Not yet: subtracting holes or islands from room areas, interior-face areas,
and stylus/Apple Pencil specifics. See
[`docs/DECISIONS.md`](docs/DECISIONS.md) for scope notes.

---

## 🚀 Getting started

Requires **Node 20+** (CI runs on Node 24).

```bash
npm install
npm run dev        # start the dev server (Vite)
```

Then open the printed local URL.

### Reference floor plan

Open the [sample JSON](docs/examples/single-floor/single-floor-sample.json) with
**Import**, or use the [dimensioned walkthrough](docs/examples/single-floor/README.md)
to draw the plan from scratch, revise it, and verify the SVG and PNG exports.

### Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Type-check (`tsc -b`) and build for production |
| `npm run preview` | Preview the production build locally |
| `npm test` | Run Vitest in randomized order and the agent tests |
| `npm run test:watch` | Run tests in watch mode |
| `npm run lint` | Lint with Biome |
| `npm run format` | Format with Biome (writes) |
| `npm run check` | Biome lint + format + import-organize (read-only) |
| `npm run check:fix` | Apply Biome's safe fixes |

---

## ⌨️ Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Cmd/Ctrl+Z` | Undo |
| `Cmd/Ctrl+Shift+Z` / `Cmd/Ctrl+Y` | Redo |
| `Esc` | Clear the selection, finish an open outline, or cancel the current draw / drag |
| `Space` + drag | Pan without switching tools |
| `Delete` / `Backspace` | Remove the selection |
| `[` / `]` | Decrease / increase thickness for wall-only selections |
| `H` / `S` | Toggle selected door hinge / swing |
| Arrows | Nudge selected walls, labels, fixtures, outlines, or a junction (Shift = ×10, Alt = raw 1 unit) |

---

## 🧱 Tech stack

- **React 18** + **TypeScript** (strict)
- **Zustand** for state, with a custom diff-based undo history
  ([`fast-json-patch`](https://github.com/Starcounter-Jack/JSON-Patch))
- **SVG** rendering, split into composable layers
- **Vite** build, **Vitest** tests, **Biome** lint + format
- **GitHub Actions** CI: `biome ci` → `tsc -b` → tests

---

## 📚 Documentation

- [Experimental WebMCP](docs/WEBMCP.md) — inspect and edit the active plan, place and move fixtures, name rooms, control history and export JSON or SVG data
  through a compatible browser. Includes tool contracts and a room walkthrough.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — how the app is structured, the
  data model, and how the geometry / history / persistence work.
- [`docs/DECISIONS.md`](docs/DECISIONS.md) — key design decisions and the
  reasoning behind them (a lightweight decision log).

---

## 🤝 Contributing

Before pushing, make sure the same gates CI runs pass locally:

```bash
npm run check && npx tsc -b && npm test
```

Geometry and serialization live in pure, well-tested modules (`src/geometry`,
`src/app/io.ts`, `src/app/history.ts`) — prefer adding logic there with tests.

---

## 📄 Licence

Spacory is open source under the [MIT License](LICENSE) — use it, embed it, fork
it, build on it. If you do something interesting with it, I'd love to hear about
it.

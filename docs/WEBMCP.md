# Experimental WebMCP

Spacory exposes experimental tools to compatible browsers while the editor is
open. They act on the plan currently open in that tab and share the editor's undo
history and autosave. The browser and its client control access and any consent
prompts. The editor works normally in browsers without WebMCP.

## Set up Chrome

1. Use a recent Chrome build with `document.modelContext` (introduced in Chrome
   150). Enable `chrome://flags/#enable-webmcp-testing` and relaunch Chrome.
2. Run `npm run dev` and open the localhost URL. WebMCP requires a secure
   context. HTTPS and localhost qualify.
3. Open **DevTools → Application → WebMCP**. If the panel is missing, enable
   `chrome://flags/#devtools-webmcp-support` if your build offers it. In
   **Available Tools**, check for the tools below. Select a tool and
   click **Run tool** to call it with your own inputs.

The API is a Community Group draft and Chrome availability is experimental.
Spacory uses browser feature detection and ships without an origin-trial token.
[Chrome setup and permissions](https://developer.chrome.com/docs/ai/webmcp),
[Chrome DevTools guide](https://developer.chrome.com/docs/devtools/application/webmcp),
and [Chrome API changes](https://developer.chrome.com/docs/ai/webmcp/updates).

## Tool contracts

| Tool | Input | Successful result |
| --- | --- | --- |
| `get_plan` | `{}` | `{ ok: true, units: "cm", coordinates, plan }`. The plan has the same schema and stored entity IDs as Spacory JSON export. Rooms are derived from walls, so the snapshot includes any saved room names and anchors. |
| `add_wall` | `{ a: { x, y }, b: { x, y }, thickness }` | `{ ok: true, wallId, createdWalls }`. `wallId` identifies the inserted wall or its first segment after a split. `createdWalls` contains every newly assigned wall ID with its final endpoints and thickness, including new segments of existing walls. Call `get_plan` to see the full result of a weld or split. |
| `move_wall` | `{ wallId, delta: { x, y }, planVersion }` | The targeted `wallId` and `wallChanges` for walls, openings and fixtures. |
| `remove_wall` | `{ wallId, planVersion }` | The targeted `wallId` and `wallChanges` for walls, openings and fixtures. |
| `add_opening` | `{ type, wallId, offset, width, planVersion }` | The created `opening` with its ID, type, host attachment and door settings, plus the start and end of its span along the host centerline. |
| `update_opening` | `{ openingId, planVersion, width?, hingeEdge?, swingSide? }` | The updated `opening` and its actual centerline span after the editor fits the requested width. |
| `remove_opening` | `{ openingId, planVersion }` | The removed `openingId`. |
| `get_rooms` | `{}` | `{ ok: true, units: "cm", rooms }`. Each room has a closed centerline `polygon`, nested `holes`, `areaCm2`, an interior `labelPoint`, and `name` (or `null`). The area is the editor’s centerline polygon area. The holes identify enclosed rooms that are separately selectable. |
| `set_room_name` | `{ point: { x, y }, name, planVersion }` | The resulting `room` with its current name and geometry. |
| `add_fixture` | `{ type?, placement, width?, depth?, enclosure?, planVersion }` | The created fixture as `object`. Type defaults to `sink`. Legacy calls can supply top-level `wallId`, `offset`, and `side` in place of `placement`. |
| `update_fixture` | `{ fixtureId, placement?, width?, depth?, enclosure?, planVersion }` | The updated fixture as `object`. Supply a destination in one call and any changes to dimensions or enclosure in a separate call. Legacy wall moves can use `mount: { wallId, offset, side }` in place of `placement`. |
| `set_plan_label` | `{ labelId?, position?, text?, planVersion }` | The saved label as `object`. New labels require position and nonblank single-line text. |
| `add_cabinet` | `{ a, b, depth, side, upperCabinets?, planVersion }` | The new cabinet run as `object`. The two points define its back edge. |
| `update_cabinet` | `{ cabinetId, length?, depth?, upperCabinets?, planVersion }` | The resized or restyled cabinet run as `object`. |
| `add_outline` | `{ points, closed, planVersion }` | The new outdoor outline as `object`. Use at least two points for an open outline or three for a closed one. |
| `update_outline` | `{ outlineId, points, planVersion }` | The outline as `object` with revised vertices. Keep the point count and order. |
| `add_stair` | `{ a, target, planVersion }` | The new staircase as `object`, with the endpoint and tread count the editor fitted. |
| `extend_stair` | `{ stairId, end, target, allowAdjustIncoming?, landingDepth?, landingOffset?, planVersion }` | The extended staircase as `object` under the same ID. |
| `update_stair` | `{ stairId, kind, value?, end?, index?, dimension?, planVersion }` | The staircase as `object` after the requested Properties edit. |
| `remove_plan_object` | `{ type, objectId, planVersion }` | The removed `objectId`. Set `type` to `fixture`, `label`, `cabinet`, `stair` or `outline`. |
| `undo`, `redo` | `{ planVersion }` | The applied history `action` and new plan version. Applies to the shared history of tool and manual edits. |
| `fit_view` | `{ planVersion }` | The fitted viewport `view` with scale and CSS pixel translation. Plan geometry and its version stay the same. |
| `export_plan_data` | `{ format, wallLengths?, roomAreas? }` | Export `text`, `filename` and `mediaType`. SVG also returns `widthCm` and `heightCm`. |

Coordinates are world-space centimeters from the fixed plan origin, with
positive X to the right and positive Y down. Wall endpoints sit on the
centerline. This applies in both metric and imperial display modes. The tool
uses the supplied coordinates directly. Normal junction processing may weld
endpoints or split walls.

`add_wall` requires endpoints at least 1 cm apart. The supported coordinate
range is −1,000,000 to +1,000,000 cm and thickness must be 1 to 1,000,000 cm.
Fractional centimeters are accepted. The limit preserves precision for wall
faces and junctions. Invalid or cancelled calls return `{ ok: false, error }`
before any edit.

Each successful tool call also returns an opaque `planVersion`. Pass the latest
one to `fit_view` and every plan mutation except `add_wall`. A manual or tool edit, undo, redo, import,
or reload can invalidate it. If a call is stale, use `get_plan` or `get_rooms`
to refresh the geometry and confirm the target. Import replaces tool
registrations, so rediscover the tools as well. `add_wall` accepts its original
three fields and acts on the current document. Mutations during live geometry
drags ask the caller to finish the drag and retry.

A wall move translates both endpoints by the supplied delta in cm. Adjacent
walls sharing either endpoint follow it, as they do during an editor move.
Both tools validate geometry after junction processing. A move can remove an
attachment when it directly shortens the host below the attachment's width.
Removal deletes the requested wall's attachments. An edit is rejected if
a pending junction would discard another attachment, or if changed wall
geometry falls outside the supported range. At a vacated junction, existing
wall segments may merge. Both tools return `wallChanges.walls`,
`wallChanges.openings`, and `wallChanges.fixtures`. Each has `created`,
`updated`, and `removedIds`, reflecting the committed geometry after any
weld, split, or merge. Use these resulting IDs for the next edit.

Draw continuous walls and partitions before placing doors or windows. An
opening attaches to one existing wall segment and preserves the room boundary.
After walls split at a junction, use the resulting segment ID and measure the
offset from that segment's endpoint `a` toward `b`. Both the offset and width
are in cm. Use a minimum opening width of 5 cm and keep the full span on the host.
WebMCP opening edits normalize pending junctions in imported plans. An edit fails
before committing if normalization would discard any opening or wall-mounted
fixture beyond the requested removal. Entity IDs are unique across the plan.
JSON import rejects plans with duplicate IDs before replacing the current
plan.

Each successful opening edit returns `wallChanges` for `walls`, `openings`, and
`fixtures`. Each group contains `created` and `updated` entity records and
`removedIds`. Inspect the resulting host IDs and offsets after a junction
changes.
If a later wall edit changes the host, the editor uses its normal attachment
rules to keep the opening in bounds or remove it when it no longer fits.

`update_opening` accepts at least one editable field. Width edits use the same
clamping as the Width field in Properties. A door's `hingeEdge` is `start`
(the edge nearer `a`) or `end`. Its `swingSide` is `inside` toward the
directed wall's normal `(-dy, dx)` or `outside` toward the opposite side.
The default is `start` and `outside`.

Rooms are derived from wall geometry and have no persistent ID. To name a
room, use its `labelPoint` from `get_rooms`, including for imported rooms outside
the wall drawing range. Names can have up to 80 graphemes.
An empty or whitespace-only name clears the current name. The editor saves
names by interior anchor and resolves them against the current room geometry.

### Plan objects

Positions, offsets, and dimensions are in cm. Object results include the saved
entity ID and actual geometry. Plan labels use the baseline start as their
position. A closed outline closes implicitly, so omit a final vertex equal to
the first one. Staircases, cabinet runs, and outlines have their own geometry.

#### Fixtures

| Saved type | Default width × depth (cm) | Placement |
| --- | --- | --- |
| `sink` | 60 × 60 | Wall or cabinet |
| `toilet` | 40 × 70 (fixed) | Wall |
| `shower` | 90 × 90 | Wall |
| `hob` (Cooktop) | 60 × 52 | Cabinet |
| `electrical` (Electrical unit) | 60 × 60 | Wall, cabinet or free |

- `{ kind: "wall", wallId, offset, side }` measures the **start** of the
  fixture's back-edge span from the current wall segment's endpoint `a`
  toward `b`. Use `side: 1` toward the normal `(-dy, dx)` and `side: -1`
  for the other face. The full span must fit the host and clear door openings.
  The editor checks the footprint against painted walls, including junctions.
- `{ kind: "cabinet", cabinetId, offset }` measures the fixture's **midpoint**
  along the cabinet's back edge from `a` toward `b`. The fixture aligns with
  the run's angle and side and is centered across its depth. Pick an offset
  at least half the fixture width from either end. Freestanding islands use
  the same placement.
- `{ kind: "free", back: { x, y }, angle }` positions an electrical unit by
  the midpoint of its back edge in world centimeters. The angle is in
  radians. At zero, the back edge points along the x axis and the fixture
  extends toward positive y. Angles outside ±2π are saved as equivalent
  angles within ±π.

Width and depth must be at least 1 cm. Omit both for toilets. For showers,
omit `enclosure` or set it to `false` for an open shower. The enclosure
changes the symbol and leaves the footprint the same. A cooktop move or resize
must leave its footprint inside a fitting cabinet.

`get_plan` and JSON export report each fixture's saved ID, type and depth.
Wall-backed fixtures use `wallAttach.length` as width. Cabinet-aligned
fixtures save the same independent `width`, `back`, and `angle` fields as
free-space fixtures. Editing the cabinet leaves these fixtures in place.
Electrical units can move between all three placement modes. A sink move
uses the sink's existing wall or cabinet placement mode. Use the editor for
group drags, duplication and automatic pointer snapping.

Create an enclosed shower on a wall from `get_plan`.

```json
{"type":"shower","placement":{"kind":"wall","wallId":"<bathroom wall ID>","offset":20,"side":1},"enclosure":true,"planVersion":"<latest version>"}
```

Create a cooktop 85 cm along a cabinet or island, then use its returned ID
with `update_fixture` to move it to another fitting run.

```json
{"type":"hob","placement":{"kind":"cabinet","cabinetId":"<island ID>","offset":85},"planVersion":"<latest version>"}
```

```json
{"fixtureId":"<cooktop ID>","placement":{"kind":"cabinet","cabinetId":"<other run ID>","offset":125},"planVersion":"<latest version>"}
```

Move an electrical unit into open space.

```json
{"fixtureId":"<electrical unit ID>","placement":{"kind":"free","back":{"x":390,"y":240},"angle":0},"planVersion":"<latest version>"}
```

For stairs, branch `a` or `b` extends outward from that end of the original
flight. Use the zero-based `index` within the branch for an attached flight or
landing. Omit the index to target the original flight. The editor can fit a
straight continuation, a turn, or a return from the target point. If an
extension would adjust the incoming flight, supplying `allowAdjustIncoming:
true` confirms the change. Inspect the returned geometry because stair
lengths fit whole treads.

| Stair edit `kind` | Extra fields |
| --- | --- |
| `reverse` | None. |
| `width` | `value` in cm. |
| `run` | `end`, optional `index`, and run length as `value` in cm. |
| `count` | `end`, optional `index`, and integer tread count as `value`. Use `null` to reset. |
| `landing` | `end`, `index`, `dimension` (`depth` or `offset`), and `value` in cm. Offset applies to return landings. |

### History, view and export

Use the latest plan version for undo and redo. These tools step through the
editor's shared history, including manual edits. Read the resulting state
with `get_plan`. Before using either history tool, finish or cancel any
outline or label edit and confirm or cancel any pending stair landing. Undo,
redo, and Fit view reject calls during canvas pointer gestures such as a wall
drag or touch pinch. Fit view uses the same content bounds and label
measurements as the toolbar action and adds no undo step.

`export_plan_data` returns JSON or SVG file content to the client. JSON uses
the same document format as **Export → JSON** and can be reimported into
Spacory. SVG uses the same output as the image dialog. Pass `wallLengths`
and `roomAreas` to configure the two image options. Both default to true.

Use the editor's **Export** menu for browser downloads, including PNG, and
its image dialog for clipboard copy. WebMCP invocation in a fresh native
Chromium test tab did not grant transient user activation. The editor keeps
downloads and clipboard writes attached to its existing user actions.
[MDN's user activation reference](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/User_activation).

## Verify a rectangular room

Use a blank plan in a fresh browser profile. Confirm `get_plan` reports an
empty `walls` array. Run `add_wall` once per line, in order.

```jsonl
{"a":{"x":40,"y":80},"b":{"x":440,"y":80},"thickness":10}
{"a":{"x":440,"y":80},"b":{"x":440,"y":380},"thickness":10}
{"a":{"x":440,"y":380},"b":{"x":40,"y":380},"thickness":10}
{"a":{"x":40,"y":380},"b":{"x":40,"y":80},"thickness":10}
```

Run `get_plan` again and compare the four IDs, endpoints and thicknesses to the
tool results. The centerline dimensions are 400 × 300 cm and the editor shows
12 m². Click **Undo** to remove the last wall and the room fill. Click **Redo**
to restore both. Reload the page and check that the room and IDs are restored
from autosave. For an invalid call, set `a` and `b` to the same point and check
that the returned error leaves the existing walls intact.

## Verification record

On December 12, 2026, Chromium Headless Shell **160.0.8195.19** exposed the
document-scoped imperative API on localhost with the WebMCP testing flags.
A Playwright client discovered and invoked both tools through the native
DevTools Protocol WebMCP domain. Four calls rendered the 400 × 300 cm
rectangle above with 10 cm walls and a 12 m² room label. A coincident-endpoint
call returned a validation error and left the plan intact.

The browser check clicked the editor's Undo and Redo controls, reloaded to
confirm autosave and fresh registrations, and checked that the wall IDs
survived. It selected a 300 cm wall on the canvas, changed its length to
350 cm through Properties, then downloaded and reimported the plan through
the editor. A separate launch with WebMCP disabled verified normal canvas
drawing. These were scripted browser checks. Agent tool selection and
browser-agent consent prompts were outside the run.
[DevTools Protocol WebMCP domain](https://github.com/ChromeDevTools/devtools-protocol/blob/master/pdl/domains/WebMCP.pdl).


## Create two rooms with a shared door

After drawing the rectangle above, call `add_wall` to partition it.

```json
{"a":{"x":240,"y":80},"b":{"x":240,"y":380},"thickness":10}
```

Use the partition's returned `wallId` and `planVersion` in the next call.

```json
{"type":"door","wallId":"<partition ID>","offset":75,"width":90,"planVersion":"<latest version>"}
```

Call `get_rooms` and check for two 60,000 cm² rooms. Use either room's returned
`labelPoint` in `set_room_name`, together with the latest `planVersion`.
Run `move_wall` with the partition ID and the latest version.

```json
{"wallId":"<partition ID>","delta":{"x":20,"y":0},"planVersion":"<latest version>"}
```

Check that the door moved with the partition. `get_rooms` should report two
rooms with areas of 66,000 and 54,000 cm². Run `remove_wall` with the partition
ID and the latest version.

```json
{"wallId":"<partition ID>","planVersion":"<latest version>"}
```

The removal lists the door ID in `wallChanges.openings.removedIds`.
`get_rooms` now reports one 120,000 cm² room. Use **Undo** to restore the
partition and its door in one step.

## Hosted opening verification

On December 13, 2026, a scripted Playwright check used Chromium Headless Shell
160.0.8195.19 through the native DevTools Protocol WebMCP domain. It created a
continuous partition, inserted and edited a door, inserted and removed a window,
named a room, and confirmed that invalid spans and stale versions left the plan
intact. A keyboard nudge in the editor moved the partition and its door while
preserving both rooms. Reload and JSON download/import preserved the opening
IDs, wall attachments and room names.

In a separate live run, Codex selected calls as results arrived from the same
browser build through an interactive DevTools Protocol client. Codex received this prompt.

> Create a compact 8 m by 6 m apartment with a living room, bedroom, bathroom,
> and an entry hall. Give each room a door from the hall, add an exterior entry
> door and a bedroom window, and report detected room areas. Use continuous
> partitions with hosted doors.

The run drew seven complete walls and partitions. After the editor's junction
splits, it used the resulting segment IDs to place four doors and one window.
It adjusted two door swings and named four separately detected rooms. Centerline
areas were 20.10 m² for the living room, 12.395 m² for the bedroom, 7.705 m² for
the bathroom, and 7.80 m² for the entry hall. The live run used native tool
discovery and invocation through a headless client. Browser consent prompts
and the tool-selection behavior of other agent clients remain unverified.


## Editing and export verification

Further native Chromium DevTools Protocol checks exercised connected wall
moves and removal, including a merged seam. They also placed, edited, rendered
and removed each plan object type, then exercised undo, redo and fit view.
The JSON and SVG data returned by WebMCP matched the files downloaded with
the editor using the same options. The editor's PNG download was verified
separately.

## Walk through bathroom and kitchen fixtures

1. Use `add_wall` to draw a 700 × 420 cm rectangle with 10 cm walls and
   a partition from (220, 0) to (220, 420). Read the split wall IDs from
   `get_plan`, add a door to the partition, and confirm two rooms with
   `get_rooms`. Pass the current `planVersion` to each fixture or cabinet edit.
2. In the bathroom, place a toilet on the west wall and an enclosed shower
   and sink on the north wall. In the kitchen, create a 65 cm deep run
   along the north wall face from (270, 5) to (650, 5) with side 1.
   Use the legacy sink call with the kitchen's north wall for the host.
3. Add a 75 cm deep angled island from (310, 170) to (470, 290) with side
   −1. Place a cooktop 75 cm along the island. Place one electrical unit
   on the bathroom's west wall and another in kitchen open space.
4. Move the bathroom shower to the west wall and slide the bathroom sink
   along the north wall. Slide the cooktop along the island, then move it
   to the kitchen wall run. Use `undo` and `redo` to check the move.
   Move the wall-mounted electrical unit onto the run, then into open
   space. Move the other electrical unit from open space to the kitchen wall.
5. Try resizing the cooktop deeper than the run and moving it with a stale
   version. Both calls should return errors. Shorten the wall run and
   compare `get_plan` with `export_plan_data` in JSON format. Check that the
   fixture IDs and independent poses stay the same after reload.

A scripted run on Chromium Headless Shell **161.0.8219.4**, on December 21,
2026, discovered 24 tools and completed these steps through the native DevTools
Protocol WebMCP domain. It verified that the canvas rendered seven fixtures
and that exported JSON matched the saved fixture records after reload. Browser
consent prompts and agent tool selection were outside the scripted run.

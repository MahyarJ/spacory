# Experimental WebMCP

Spacory exposes two tools to compatible browsers while the editor is open.
They act on the plan currently open in that tab. Importing a plan replaces
the tool registrations. After an import, rediscover the tools and call
`get_plan` before editing the new plan. A successful `add_wall` updates the
canvas immediately and can be undone through the editor. The browser and its
client control access and any consent prompts.

## Set up Chrome

1. Use a recent Chrome build with `document.modelContext` (introduced in Chrome
   150). Enable `chrome://flags/#enable-webmcp-testing` and relaunch Chrome.
2. Run `npm run dev` and open the localhost URL. WebMCP requires a secure
   context. HTTPS and localhost qualify.
3. Open **DevTools → Application → WebMCP**. If the panel is missing, enable
   `chrome://flags/#devtools-webmcp-support` if your build offers it. In
   **Available Tools**, check for `get_plan` and `add_wall`. Select a tool and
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

Coordinates are world-space centimeters from the fixed plan origin, with
positive X to the right and positive Y down. Wall endpoints sit on the
centerline. This applies in both metric and imperial display modes. The tool
uses the supplied coordinates directly. Normal junction processing may weld
endpoints or split walls.

`add_wall` requires endpoints at least 1 cm apart. The supported coordinate
range is −1,000,000 to +1,000,000 cm and thickness must be 1 to 1,000,000 cm.
Fractional centimeters are accepted. The limit preserves precision for wall
faces and junctions. Invalid or cancelled calls return `{ ok: false, error }`
before any edit. An add during a live geometry drag asks the caller to finish
the drag and retry. If an edit changes the host wall during door or window
placement, start the placement again on the updated wall.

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

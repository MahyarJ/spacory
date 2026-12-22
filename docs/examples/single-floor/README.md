# Single-floor sample and acceptance walkthrough

Verified on Spacory commit `e19d8b2` in Chromium 157.0.8103.78 at a 1680 × 1180 viewport. The run started on a blank canvas. All plan edits used mouse and keyboard input through Chrome DevTools Protocol. Browser controls handled reload and the toolbar's file chooser.

[Importable sample](single-floor-sample.json) · [SVG export](single-floor-sample.svg) · [PNG export](single-floor-sample.png)

## Draw the sample

Start a blank plan with the default 20 cm grid and choose 10 cm wall thickness. Use the top-left exterior corner as the reference origin. Coordinates below are in centimeters, with X to the right and Y down. Wall dimensions are measured to centerlines. Leave room below and to the right for the outdoor outlines.

| Element | Points and steps |
| --- | --- |
| Exterior walls | Chain (0, 0), (1000, 0), (1000, 800), (0, 800), and back to (0, 0). Press Escape to finish. |
| Bathroom partition | Chain (300, 0), (300, 240), and (0, 240). Press Escape. Both ends join the exterior, forming a 7.2 m² room. |
| Bathroom door | Draw an 80 cm door from (120, 240) to (200, 240). Use Swing so it opens into the bathroom. |
| Exterior door and window | Use two clicks to place a 100 cm door from (600, 800) to (700, 800). Place a 180 cm window from (600, 0) to (780, 0). |
| Sink and room name | Place a 60 × 60 cm sink centered 100 cm along the top bathroom wall, on the inside face. In Select, click inside the room and enter **Bathroom** in **Room name**. |
| Labels | Place **Kitchen** at (470, 140), **Dining** at (540, 350), and **Living** at (700, 600). Press Enter after typing each label. |
| Terrace | With Outline, click (420, 800), (820, 800), (820, 960), (420, 960), and the starting point to close it. |
| Carport | With Outline, click (1280, 260), (1000, 260), (1000, 780), and (1280, 780). Press Escape to leave the right side open. |
| Stairs | With Stairs, click (140, 680), (140, 400), then target (280, 620) to add a 180° return. Accept the default 100 cm landing depth and offset. The initial flight fits 10 treads and the return fits eight. Press Escape to finish. |

## Verify editing and sharing

1. Save the baseline with **Export → JSON**. Select the bathroom's horizontal partition by clicking away from the door and endpoints. Drag it down 20 cm. The connected walls followed, the 80 cm door retained its host, offset, and swing, and the Bathroom name stayed in the room. The bathroom area changed from 7.2 to 7.8 m², and the open area changed from 72.8 to 72.2 m².
2. Click **Undo**, then reload. The original areas and labels returned. A new toolbar export after reload matched the baseline walls, openings, fixtures, room names, labels, stairs, and outlines.
3. Reapply the move with **Redo** and reopen the saved baseline through **Import**. The bathroom returned to 7.2 m². Another toolbar export matched the same seven collections.
4. Choose **Export → Image…** and clear **Wall lengths** and **Room areas**. Download SVG and PNG. Both standalone images show all four labels, the sink, both doors and the window, the terrace and carport, and the stair direction arrow. The PNG is 2733 × 2101 pixels.

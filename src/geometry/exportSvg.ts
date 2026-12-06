import { isDoor, type Plan, type Point } from "@app/schema";
import { getPlanBounds } from "./bounds";
import {
  CABINET_STROKE_WIDTH,
  CABINET_UPPER_DASH,
  getCabinetGeometry,
} from "./cabinets";
import {
  FIXTURE_STROKE_WIDTH,
  getFixtureGeometry,
  getSinkSymbol,
} from "./fixtures";
import {
  DOOR_HINGE_RADIUS,
  getDoorArcPath,
  getDoorGeometry,
  getWindowGeometry,
} from "./itemGeometry";
import { computeWallGeometry, polygonToPoints } from "./junction";
import { OUTLINE_STROKE_WIDTH } from "./outlines";
import {
  type MeasurePlanLabel,
  PLAN_LABEL_FONT_FAMILY,
  PLAN_LABEL_FONT_SIZE,
  PLAN_LABEL_STROKE_WIDTH,
} from "./planLabels";
import {
  layoutRoomLabels,
  type MeasureRoomLabel,
  ROOM_AREA_FONT_SIZE,
  ROOM_LABEL_FONT_FAMILY,
  ROOM_LABEL_FONT_SIZE,
  ROOM_LABEL_FONT_WEIGHT,
  roomAnnotationTransform,
} from "./roomLabels";
import { detectRooms, resolveRoomNames } from "./rooms";
import {
  getStairGeometry,
  STAIR_STROKE_WIDTH,
  STAIR_TREAD_STROKE_WIDTH,
} from "./stairs";
import { WALL_DIMENSION_FONT_SIZE, wallDimensions } from "./wallDimensions";

/** Margin (cm) left around the plan's content on every side of the export. */
export const EXPORT_MARGIN = 40;

/** Side length (cm) of the placeholder square used to export an empty plan. */
export const EXPORT_EMPTY_PLACEHOLDER_SIZE = 200;

/** Fixed, theme-independent export colors — chosen for print/share legibility. */
export const EXPORT_BACKGROUND = "#ffffff";
export const EXPORT_WALL_COLOR = "#0f172a";

export interface ExportSvgResult {
  /** Standalone, self-contained SVG markup (no external stylesheet or theme). */
  markup: string;
  /** Export dimensions in cm, i.e. the SVG's viewBox width/height. */
  width: number;
  height: number;
}

function escapeSvgText(text: string): string {
  const invalidXml =
    // biome-ignore lint/suspicious/noControlCharactersInRegex: XML 1.0 cannot represent these characters in text.
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu;
  return text
    .replace(invalidXml, "\uFFFD")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\r", "&#13;");
}

/**
 * Build a standalone SVG of the plan's geometry and labels independent of the
 * live canvas's pan/zoom, grid, and selections. Measurements use the plan's
 * system. The export adds a margin around the content, or around a placeholder
 * square centred on the origin for an empty plan.
 *
 * Colors are fixed (white background, dark walls) rather than theme-aware —
 * export is for sharing/printing, not matching the app's current theme.
 */
export function buildExportSvg(
  plan: Plan,
  margin = EXPORT_MARGIN,
  measure?: MeasureRoomLabel,
  measureLabel?: MeasurePlanLabel,
  {
    wallLengths = true,
    roomAreas = true,
  }: { wallLengths?: boolean; roomAreas?: boolean } = {},
): ExportSvgResult {
  const bounds = getPlanBounds(plan, measureLabel);
  const half = EXPORT_EMPTY_PLACEHOLDER_SIZE / 2;
  const { minX, minY, maxX, maxY } = bounds ?? {
    minX: -half,
    minY: -half,
    maxX: half,
    maxY: half,
  };
  const rooms = detectRooms(plan.walls);
  const roomNames = resolveRoomNames(rooms, plan.roomNames);

  const x = minX - margin;
  const y = minY - margin;
  const width = maxX - minX + margin * 2;
  const height = maxY - minY + margin * 2;

  const { walls: wallPolys, junctions } = computeWallGeometry(plan.walls);
  const paintedWalls = [...wallPolys.values(), ...junctions];
  const wallsById = new Map(plan.walls.map((w) => [w.id, w]));

  const outlineShapes = plan.outdoorOutlines
    ?.map(({ closed, points }) => {
      const tag = closed ? "polygon" : "polyline";
      return `<${tag} points="${polygonToPoints(points)}" />`;
    })
    .join("");

  const stairShapes = plan.stairs
    ?.map((stair) => {
      const { footprint, boundary, treads, joins, arrow } =
        getStairGeometry(stair);
      const lines = (segments: Point[][]) =>
        segments
          .map((line) => `<polyline points="${polygonToPoints(line)}" />`)
          .join("");
      const outline = boundary.length
        ? `<g data-stair-part="footprint">${lines(boundary)}</g>`
        : `<polygon data-stair-part="footprint" points="${polygonToPoints(footprint)}" />`;
      return (
        `<g>${outline}` +
        `<g data-stair-part="treads" stroke-width="${STAIR_TREAD_STROKE_WIDTH}">${lines(treads)}</g>` +
        (joins.length
          ? `<g data-stair-part="joins" stroke-width="${STAIR_TREAD_STROKE_WIDTH}">${lines(joins)}</g>`
          : "") +
        `<g data-stair-part="direction" stroke-width="${arrow.strokeWidth}"><circle cx="${arrow.tail.x}" cy="${arrow.tail.y}" r="${arrow.radius}" />` +
        `${lines([arrow.shaft, arrow.head])}</g></g>`
      );
    })
    .join("");

  const wallShapes = plan.walls
    .map((w) => {
      const quad = wallPolys.get(w.id);
      if (!quad) return "";
      return `<polygon points="${polygonToPoints(quad)}" fill="${EXPORT_WALL_COLOR}" />`;
    })
    .join("");

  const junctionShapes = junctions
    .map(
      (poly) =>
        `<polygon points="${polygonToPoints(poly)}" fill="${EXPORT_WALL_COLOR}" />`,
    )
    .join("");

  const itemShapes = plan.items
    .map((item) => {
      const wall = wallsById.get(item.wallAttach.wallId);
      if (!wall) return "";

      if (!isDoor(item)) {
        const { rect, midline } = getWindowGeometry(item, wall);
        return (
          `<g transform="rotate(${rect.angleDeg}, ${rect.cx}, ${rect.cy})">` +
          `<rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" fill="${EXPORT_BACKGROUND}" stroke="${EXPORT_WALL_COLOR}" />` +
          `<line x1="${midline.x1}" y1="${midline.y1}" x2="${midline.x2}" y2="${midline.y2}" stroke="${EXPORT_WALL_COLOR}" />` +
          "</g>"
        );
      }

      const geometry = getDoorGeometry(item, wall);
      const { rect, hinge, tipOpen } = geometry;
      return (
        `<rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" transform="rotate(${rect.angleDeg}, ${rect.cx}, ${rect.cy})" fill="${EXPORT_BACKGROUND}" stroke="${EXPORT_WALL_COLOR}" />` +
        `<path d="${getDoorArcPath(geometry)}" fill="none" stroke="${EXPORT_WALL_COLOR}" />` +
        `<line x1="${hinge.x}" y1="${hinge.y}" x2="${tipOpen.x}" y2="${tipOpen.y}" stroke="${EXPORT_WALL_COLOR}" />` +
        `<circle cx="${hinge.x}" cy="${hinge.y}" r="${DOOR_HINGE_RADIUS}" fill="${EXPORT_WALL_COLOR}" />`
      );
    })
    .join("");

  const cabinetShapes = plan.cabinets
    ?.map((run) => {
      const { corners, upper } = getCabinetGeometry(run);
      return (
        `<polygon points="${polygonToPoints(corners)}" />` +
        (upper
          ? `<polyline data-cabinet-upper="" points="${polygonToPoints(upper)}" stroke-dasharray="${CABINET_UPPER_DASH}" />`
          : "")
      );
    })
    .join("");
  const fixtureShapes = plan.fixtures
    ?.map((fixture) => {
      const wall = wallsById.get(fixture.wallAttach.wallId);
      if (!wall) return "";
      const { transform } = getFixtureGeometry(fixture, wall);
      const { rim, basin, drain, tap } = getSinkSymbol(
        fixture.wallAttach.length,
        fixture.depth,
      );
      return (
        `<g data-fixture="${fixture.type}" transform="${transform}" stroke="${EXPORT_WALL_COLOR}" stroke-width="${FIXTURE_STROKE_WIDTH}" stroke-linecap="round" stroke-linejoin="round">` +
        `<rect x="${rim.x}" y="${rim.y}" width="${rim.width}" height="${rim.height}" fill="${EXPORT_BACKGROUND}" />` +
        `<rect x="${basin.x}" y="${basin.y}" width="${basin.width}" height="${basin.height}" rx="${basin.rx}" fill="none" />` +
        `<circle cx="${drain.cx}" cy="${drain.cy}" r="${drain.r}" fill="none" />` +
        `<path d="${tap}" fill="none" /></g>`
      );
    })
    .join("");

  const textStyle = `text-anchor="middle" fill="${EXPORT_WALL_COLOR}" stroke="${EXPORT_BACKGROUND}" stroke-width="3" paint-order="stroke"`;
  const measurements = wallDimensions(plan.walls, plan.meta.measurementSystem);
  const annotations = layoutRoomLabels({
    rooms,
    names: roomNames,
    walls: plan.walls,
    items: plan.items,
    system: plan.meta.measurementSystem,
    paintedWalls,
    dimensions: measurements,
    measure,
  });
  const dimensions = (wallLengths ? measurements : [])
    .map(
      ({ midpoint, angle, offset, text }) =>
        `<text transform="translate(${midpoint.x} ${midpoint.y}) rotate(${angle})" y="${-offset}" font-size="${WALL_DIMENSION_FONT_SIZE}" font-family="sans-serif" ${textStyle}>${text}</text>`,
    )
    .join("");
  // Keep the existing room-name layout when measurements are hidden. Toggling
  // a measurement should not move, wrap, or resize another annotation.
  const roomLabels = annotations
    .map((annotation) => {
      const { room, name, area, label } = annotation;
      if (!name || !label) {
        const { x, y } = room.labelPoint;
        const areaText = roomAreas
          ? `<text x="${x}" y="${y}" dominant-baseline="central" font-size="${ROOM_AREA_FONT_SIZE}" font-weight="400" font-family="${ROOM_LABEL_FONT_FAMILY}" ${textStyle}>${area}</text>`
          : "";
        return name
          ? `<g><title>${escapeSvgText(name)}</title>${areaText}</g>`
          : areaText;
      }
      const lines = label.nameLines
        .map(
          (line) =>
            `<text x="0" y="${line.y}" font-weight="${ROOM_LABEL_FONT_WEIGHT}" xml:space="preserve">${escapeSvgText(line.text)}</text>`,
        )
        .join("");
      const title =
        label.shortened || label.nameLines.length > 1
          ? `<title>${escapeSvgText(name)}</title>`
          : "";
      const areaText = roomAreas
        ? `<text x="0" y="${label.areaY}" font-size="${ROOM_AREA_FONT_SIZE}">${area}</text>`
        : "";
      return `<g transform="${roomAnnotationTransform(annotation)}" dominant-baseline="central" font-size="${ROOM_LABEL_FONT_SIZE}" font-weight="400" font-family="${ROOM_LABEL_FONT_FAMILY}" ${textStyle}>${title}${lines}${areaText}</g>`;
    })
    .join("");

  const planLabels = plan.labels
    ?.map(
      ({ position: { x, y }, text }) =>
        `<text x="${x}" y="${y}" xml:space="preserve" font-family="${PLAN_LABEL_FONT_FAMILY}" font-size="${PLAN_LABEL_FONT_SIZE}" font-weight="${ROOM_LABEL_FONT_WEIGHT}" text-anchor="start" fill="${EXPORT_WALL_COLOR}" stroke="${EXPORT_BACKGROUND}" stroke-width="${PLAN_LABEL_STROKE_WIDTH}" paint-order="stroke">${escapeSvgText(text)}</text>`,
    )
    .join("");
  const markup =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}">` +
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${EXPORT_BACKGROUND}" />` +
    (outlineShapes
      ? `<g data-layer="outlines" fill="none" stroke="#64748b" stroke-width="${OUTLINE_STROKE_WIDTH}" stroke-linecap="round" stroke-linejoin="round">${outlineShapes}</g>`
      : "") +
    (stairShapes
      ? `<g data-layer="stairs" fill="none" stroke="${EXPORT_WALL_COLOR}" stroke-width="${STAIR_STROKE_WIDTH}" stroke-linecap="round" stroke-linejoin="round">${stairShapes}</g>`
      : "") +
    `<g data-layer="walls">${wallShapes}${junctionShapes}</g>` +
    `<g data-layer="items">${itemShapes}</g>` +
    (cabinetShapes
      ? `<g data-layer="cabinets" fill="none" stroke="${EXPORT_WALL_COLOR}" stroke-width="${CABINET_STROKE_WIDTH}" stroke-linejoin="round">${cabinetShapes}</g>`
      : "") +
    (fixtureShapes ? `<g data-layer="fixtures">${fixtureShapes}</g>` : "") +
    `<g data-layer="dimensions">${dimensions}</g>` +
    `<g data-layer="room-areas">${roomLabels}</g>` +
    (planLabels ? `<g data-layer="plan-labels">${planLabels}</g>` : "") +
    "</svg>";

  return { markup, width, height };
}

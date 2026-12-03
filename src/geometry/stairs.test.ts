import type { StairFlight } from "@app/schema";
import { describe, expect, it } from "vitest";
import { rectFrom } from "./rect";
import {
  getStairGeometry,
  getStairRun,
  hitStair,
  isValidStair,
  MAX_STAIR_TREADS,
  resizeStairRun,
  stairIntersectsRect,
} from "./stairs";

const flight: StairFlight = {
  id: "flight",
  a: { x: 10, y: 30 },
  b: { x: 210, y: 30 },
  width: 60,
  treadCount: 4,
  upTo: "b",
};

describe("straight stair flights", () => {
  it("divides the full footprint into equal treads and points up from the start", () => {
    const { footprint, treads, arrow } = getStairGeometry(flight);
    expect(footprint).toEqual([
      { x: 10, y: 0 },
      { x: 210, y: 0 },
      { x: 210, y: 60 },
      { x: 10, y: 60 },
    ]);
    expect(treads).toEqual(
      [60, 110, 160].map((x) => [
        { x, y: 0 },
        { x, y: 60 },
      ]),
    );
    expect(arrow.tail).toEqual({ x: 25, y: 30 });
    expect(arrow.shaft).toEqual([
      { x: 30, y: 30 },
      { x: 195, y: 30 },
    ]);
    expect(arrow.head).toEqual([
      { x: 180, y: 22.5 },
      { x: 195, y: 30 },
      { x: 180, y: 37.5 },
    ]);
  });

  it("keeps the footprint and tread lines when reversing a diagonal flight", () => {
    const stair = {
      ...flight,
      a: { x: 0, y: 0 },
      b: { x: 120, y: 160 },
      width: 100,
      treadCount: 2,
    };
    const forward = getStairGeometry(stair);
    const reverse = getStairGeometry({ ...stair, upTo: "a" });
    expect(reverse.footprint).toEqual([
      { x: 40, y: -30 },
      { x: 160, y: 130 },
      { x: 80, y: 190 },
      { x: -40, y: 30 },
    ]);
    expect(reverse.footprint).toEqual(forward.footprint);
    expect(reverse.treads).toEqual([
      [
        { x: 100, y: 50 },
        { x: 20, y: 110 },
      ],
    ]);
    expect(reverse.treads).toEqual(forward.treads);
    expect(reverse.arrow.tail).toEqual(forward.arrow.shaft[1]);
    expect(reverse.arrow.shaft[1]).toEqual(forward.arrow.tail);
  });

  it("fits the arrow in a short narrow flight and preserves angle when changing run", () => {
    const stair = {
      ...flight,
      a: { x: 0, y: 0 },
      b: { x: -3, y: 4 },
      width: 2,
      treadCount: 1,
    };
    const { arrow, treads } = getStairGeometry(stair);
    expect(treads).toEqual([]);
    for (const point of [arrow.tail, ...arrow.head, ...arrow.shaft]) {
      expect(hitStair(stair, point)).toBe(true);
    }
    const b = resizeStairRun(stair, 50);
    expect(b).toEqual({ x: -30, y: 40 });
    expect(getStairRun({ ...stair, b })).toBe(50);
  });

  it("selects filled footprint and edge intersections without using its bounding box", () => {
    const stair = {
      ...flight,
      a: { x: 0, y: 0 },
      b: { x: 120, y: 160 },
      width: 100,
    };
    expect(stairIntersectsRect(stair, rectFrom(155, 125, 165, 135))).toBe(true);
    expect(stairIntersectsRect(stair, rectFrom(57, 78, 64, 83))).toBe(true);
    expect(stairIntersectsRect(stair, rectFrom(145, -20, 155, -10))).toBe(
      false,
    );
    expect(hitStair(stair, { x: 60, y: 80 })).toBe(true);
    expect(hitStair(stair, { x: 150, y: -10 })).toBe(false);
  });

  it.each([
    { b: flight.a },
    { b: { x: 10.1, y: 30 } },
    { b: { x: 10.999, y: 30 } },
    { b: { x: Infinity, y: 30 } },
    { width: 0 },
    { width: Number.NaN },
    { treadCount: 0 },
    { treadCount: 3.5 },
    { treadCount: MAX_STAIR_TREADS + 1 },
  ])("rejects degenerate geometry and invalid tread counts (%j)", (edit) => {
    expect(isValidStair({ ...flight, ...edit })).toBe(false);
  });
});

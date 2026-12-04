import { createInitialPlan, type Point, type Staircase } from "@app/schema";
import { describe, expect, it } from "vitest";
import {
  fitStairTreads,
  previewStairDraw,
  previewStairEdit,
} from "./stairEdits";
import {
  getStairFootprints,
  getStairGeometry,
  getStairRun,
  hitStair,
  isValidStair,
  offsetStairPoint,
  stairAxes,
  stairBranch,
  stairDistance,
  stairTerminal,
  stairTreadDepth,
} from "./stairs";

const original: Staircase = {
  id: "flight",
  a: { x: 0, y: 0 },
  b: { x: 280, y: 0 },
  width: 80,
  treadCount: 10,
  upTo: "b",
};

describe("connected stairs", () => {
  it.each([
    { turn: 90 as const, side: 1, end: "b" as const },
    { turn: 90 as const, side: -1, end: "a" as const },
    { turn: 180 as const, side: 1, end: "a" as const },
    { turn: 180 as const, side: -1, end: "b" as const },
  ])("fits a $turn° turn to side $side on diagonal end $end", ({
    turn,
    side,
    end,
  }) => {
    const source = { ...original, b: { x: 168, y: 224 }, upTo: "a" as const };
    const plan = { ...createInitialPlan(), stairs: [source] };
    const incoming = stairTerminal(source, end);
    const { along, across } = stairAxes(incoming);
    const target = offsetStairPoint(
      offsetStairPoint(incoming.b, along, turn === 90 ? 60 : -320),
      across,
      (turn === 90 ? 204 : 120) * side,
    );
    const result = previewStairDraw(
      plan,
      { point: incoming.b, connection: { id: source.id, end } },
      target,
    );
    if ("error" in result) throw new Error(result.error);
    expect(result.stair).toMatchObject(source);
    expect(result.changedIncoming).toBe(false);
    const [{ run, landing }] = stairBranch(result.stair, end);
    expect(getStairRun(run)).toBeCloseTo(turn === 90 ? 168 : 308);
    expect(stairDistance(run.a, run.b, along)).toBeCloseTo(
      turn === 90 ? 0 : -308,
    );
    expect(stairDistance(run.a, run.b, across)).toBeCloseTo(
      turn === 90 ? 168 * side : 0,
    );
    expect(
      landing?.footprint.every((point) => hitStair(result.stair, point)),
    ).toBe(true);
    const geometry = getStairGeometry(result.stair);
    expect(geometry.joins).toHaveLength(2);
    expect(geometry.joins.map(([a, b]) => getStairRun({ a, b }))).toEqual([
      expect.closeTo(80),
      expect.closeTo(80),
    ]);
    expect(geometry.treads).toHaveLength(
      original.treadCount + run.treadCount - 2,
    );
    expect(geometry.arrow.shaft.length).toBeGreaterThan(4);
    expect(
      geometry.arrow.shaft.every((point) => hitStair(result.stair, point)),
    ).toBe(true);
  });

  it("uses the nearest whole tread count and prefers the shorter length at a tie", () => {
    expect(fitStairTreads(320, 28)).toBe(11);
    expect(fitStairTreads(322, 28)).toBe(11);
    expect(fitStairTreads(322.01, 28)).toBe(12);
  });

  it("moves an entire downstream run when a join moves", () => {
    const stair: Staircase = {
      ...original,
      after: [{ treadCount: 5, landing: { turn: 90, side: 1, depth: 80 } }],
    };
    const result = previewStairEdit(stair, {
      kind: "handle",
      ref: { end: "b", join: 0 },
      target: { x: 360, y: -40 },
    });
    if ("error" in result) throw new Error(result.error);
    expect(result.stair.b).toEqual(stair.b);
    expect(stairTerminal(result.stair, "b")).toEqual({
      a: { x: 360, y: -40 },
      b: { x: 360, y: -180 },
      treadCount: 5,
    });
    expect(getStairGeometry(result.stair).joins).toEqual([
      [
        { x: 280, y: -40 },
        { x: 280, y: 40 },
      ],
      [
        { x: 320, y: -40 },
        { x: 400, y: -40 },
      ],
    ]);
  });

  it("rejects a run length edit between two fixed connections", () => {
    const stair: Staircase = {
      ...original,
      before: [{ treadCount: 3 }],
      after: [{ treadCount: 5, landing: { turn: 90, side: 1, depth: 80 } }],
    };
    expect(
      previewStairEdit(stair, { kind: "run", ref: { end: "b" }, value: 281 }),
    ).toEqual({ error: expect.stringContaining("Both ends") });
  });

  it("retreads the entire staircase at compatible counts or rejects the requested count", () => {
    const stair: Staircase = {
      ...original,
      before: [{ treadCount: 4 }],
      after: [{ treadCount: 6, landing: { turn: 90, side: 1, depth: 80 } }],
    };
    const ref = { end: "b" as const, index: 0 };
    expect(previewStairEdit(stair, { kind: "count", ref, value: 7 })).toEqual({
      error: expect.stringContaining("multiple of 3"),
    });
    const result = previewStairEdit(stair, { kind: "count", ref, value: 9 });
    if ("error" in result) throw new Error(result.error);
    expect(result.stair).toMatchObject({
      a: stair.a,
      b: stair.b,
      treadCount: 15,
      before: [{ treadCount: 6 }],
      after: [{ treadCount: 9 }],
    });
    expect(getStairFootprints(result.stair)).toEqual(getStairFootprints(stair));
  });

  it.each([
    { target: { x: 120, y: 0 }, count: 4 },
    { target: { x: 180, y: 0 }, count: 6 },
    { target: { x: 180, y: 240 }, count: 11 },
  ])("draws $count whole 28 cm treads toward $target", ({ target, count }) => {
    const point = { x: 0, y: 0 };
    const result = previewStairDraw(createInitialPlan(), { point }, target);
    if ("error" in result) throw new Error(result.error);
    expect(result.stair.a).toEqual(point);
    expect(result.stair.treadCount).toBe(count);
    expect(stairTreadDepth(result.stair)).toBeCloseTo(28);
    expect(stairAxes(result.stair).along).toEqual(
      stairAxes({ a: point, b: target }).along,
    );
  });

  it("fits a shorter terminal run when the nearest whole length would overlap an earlier flight", () => {
    const stair: Staircase = {
      ...original,
      after: [
        { treadCount: 5, landing: { turn: 90, side: 1, depth: 80 } },
        { treadCount: 5, landing: { turn: 90, side: 1, depth: 80 } },
        { treadCount: 2, landing: { turn: 90, side: 1, depth: 80 } },
      ],
    };
    expect(isValidStair(stair)).toBe(true);
    const target: Point = { x: 140, y: -100 };
    const requested = stairDistance(stairTerminal(stair, "b").a, target, {
      x: 0,
      y: -1,
    });
    const result = previewStairEdit(stair, {
      kind: "run",
      ref: { end: "b", index: 2 },
      value: requested,
    });
    if ("error" in result) throw new Error(result.error);
    expect(stairTerminal(result.stair, "b").treadCount).toBeGreaterThan(2);
    expect(stairTerminal(result.stair, "b").treadCount).toBeLessThan(
      fitStairTreads(requested, 28),
    );
    expect(isValidStair(result.stair)).toBe(true);
  });
});

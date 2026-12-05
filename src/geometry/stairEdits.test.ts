import { createInitialPlan, type Point, type Staircase } from "@app/schema";
import { describe, expect, it } from "vitest";
import {
  fitStairTreads,
  previewStairDraw,
  previewStairEdit,
  type StairEdit,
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

  it.each([
    "a",
    "b",
  ] as const)("resizes the original run toward %s between connections", (upTo) => {
    const stair: Staircase = {
      ...original,
      upTo,
      before: [{ treadCount: 3 }],
      after: [{ treadCount: 5, landing: { turn: 90, side: 1, depth: 80 } }],
    };
    const result = previewStairEdit(stair, {
      kind: "run",
      ref: { end: "b" },
      value: 310,
    });
    if ("error" in result) throw new Error(result.error);

    const lower = upTo === "a" ? "b" : "a";
    expect(result.stair[lower]).toEqual(stair[lower]);
    expect(result.stair[upTo]).toEqual({ x: upTo === "a" ? -28 : 308, y: 0 });
    const [lowerFlight] = stairBranch(stair, lower);
    expect(stairBranch(result.stair, lower)[0]).toMatchObject({
      run: lowerFlight.run,
      landing: lowerFlight.landing,
    });
    expect(stairTerminal(result.stair, upTo).b).toEqual(
      offsetStairPoint(
        stairTerminal(stair, upTo).b,
        { x: 1, y: 0 },
        upTo === "a" ? -28 : 28,
      ),
    );
    expect(result.stair.before).toEqual(stair.before);
    expect(result.stair.after).toEqual(stair.after);
    expect(stairTreadDepth(result.stair)).toBe(28);
  });

  it.each([
    { end: "a" as const, upTo: "a" as const },
    { end: "a" as const, upTo: "b" as const },
    { end: "b" as const, upTo: "a" as const },
    { end: "b" as const, upTo: "b" as const },
  ])("moves only the uphill portion of an intermediate extension on side $end toward $upTo", ({
    end,
    upTo,
  }) => {
    const stair: Staircase = {
      ...original,
      upTo,
      [end === "a" ? "before" : "after"]: [
        { treadCount: 5, landing: { turn: 90, side: 1, depth: 80 } },
        { treadCount: 4, landing: { turn: 90, side: 1, depth: 80 } },
      ],
    };
    const [middle, terminal] = stairBranch(stair, end);
    const result = previewStairEdit(stair, {
      kind: "run",
      ref: { end, index: 0 },
      value: 112,
    });
    if ("error" in result) throw new Error(result.error);

    const [resized, nextTerminal] = stairBranch(result.stair, end);
    expect(resized.run.treadCount).toBe(4);
    if (end === upTo) {
      expect(resized.run.a).toEqual(middle.run.a);
      expect(resized.landing).toEqual(middle.landing);
      expect(nextTerminal.run.b).toEqual(
        offsetStairPoint(terminal.run.b, stairAxes(middle.run).along, -28),
      );
      expect(result.stair.a).toEqual(stair.a);
      expect(result.stair.b).toEqual(stair.b);
    } else {
      expect(resized.run.b).toEqual(middle.run.b);
      expect(nextTerminal).toEqual({ ...terminal, incoming: resized.run });
      expect(result.stair.a).toEqual(
        offsetStairPoint(stair.a, stairAxes(middle.run).along, 28),
      );
    }
    expect(nextTerminal.extension).toEqual(terminal.extension);
    expect(stairTreadDepth(result.stair)).toBe(28);
  });

  it("fits a longer intermediate run when shortening would overlap a lower flight", () => {
    const stair: Staircase = {
      ...original,
      after: [
        { treadCount: 5, landing: { turn: 90, side: 1, depth: 80 } },
        { treadCount: 5, landing: { turn: 90, side: 1, depth: 80 } },
        { treadCount: 2, landing: { turn: 90, side: 1, depth: 80 } },
      ],
    };
    expect(isValidStair(stair)).toBe(true);
    const result = previewStairEdit(stair, {
      kind: "run",
      ref: { end: "b", index: 0 },
      value: 28,
    });
    if ("error" in result) throw new Error(result.error);

    const [lowerJoin] = stairBranch(result.stair, "b");
    expect(lowerJoin.run.treadCount).toBe(2);
    expect(lowerJoin.run.a).toEqual(stairBranch(stair, "b")[0].run.a);
    expect(isValidStair(result.stair)).toBe(true);
  });

  it.each([
    { requested: 392, expected: 364 },
    { requested: 395, expected: 420 },
  ])("fits $requested cm to the closer valid length of $expected cm", ({
    requested,
    expected,
  }) => {
    const landing = { turn: 90, side: 1, depth: 10 } as const;
    const stair: Staircase = {
      ...original,
      width: 10,
      before: [
        { treadCount: 4 },
        { treadCount: 5, landing: { ...landing, side: -1 } },
      ],
      after: [
        { treadCount: 5, landing },
        { treadCount: 12, landing },
        { treadCount: 4, landing },
      ],
    };
    expect(isValidStair(stair)).toBe(true);
    const result = previewStairEdit(stair, {
      kind: "run",
      ref: { end: "b", index: 1 },
      value: requested,
    });
    if ("error" in result) throw new Error(result.error);

    const run = stairBranch(result.stair, "b")[1].run;
    expect(getStairRun(run)).toBe(expected);
    expect(run.a).toEqual(stairBranch(stair, "b")[1].run.a);
    expect(isValidStair(result.stair)).toBe(true);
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

  it.each<StairEdit>([
    { kind: "run", ref: { end: "b" }, value: 364 },
    { kind: "handle", ref: { end: "a" }, target: { x: -84, y: 0 } },
  ])("fits a shorter original run at its free end through a $kind edit", (edit) => {
    const stair: Staircase = {
      ...original,
      after: [
        { treadCount: 5, landing: { turn: 90, side: 1, depth: 80 } },
        { treadCount: 12, landing: { turn: 90, side: 1, depth: 80 } },
        { treadCount: 6, landing: { turn: 90, side: 1, depth: 80 } },
      ],
    };
    expect(isValidStair(stair)).toBe(true);
    const result = previewStairEdit(stair, edit);
    if ("error" in result) throw new Error(result.error);

    expect(result.stair).toEqual({
      ...stair,
      a: { x: -56, y: 0 },
      treadCount: 12,
    });
    expect(stairTerminal(result.stair, "b")).toEqual(stairTerminal(stair, "b"));
    expect(isValidStair(result.stair)).toBe(true);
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

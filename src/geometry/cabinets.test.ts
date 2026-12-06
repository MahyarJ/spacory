import type { CabinetRun, Point, Wall } from "@app/schema";
import { describe, expect, it } from "vitest";
import {
  type CabinetFace,
  findFlushCabinetFace,
  getCabinetEndHandles,
  getCabinetFaces,
  getCabinetGeometry,
  isValidCabinet,
  moveCabinetEnd,
  previewCabinetSnap,
  resizeCabinet,
  resizeCabinetAlongFace,
} from "./cabinets";
import { computeWallGeometry } from "./junction";
import { getWallLength } from "./wall";

const at = (x: number, y: number): Point => ({ x, y });
const cabinet = (a: Point, b: Point): CabinetRun => ({
  id: "run",
  a,
  b,
  depth: 60,
  side: 1,
  upperCabinets: false,
});
const wall = (id: string, a: Point, b: Point): Wall => ({
  id,
  a,
  b,
  thickness: 20,
});
const facesOf = (...walls: Wall[]) =>
  getCabinetFaces(walls, computeWallGeometry(walls));

describe("cabinet geometry", () => {
  it("uses the directed back edge and marks the middle of the depth", () => {
    const run = { ...cabinet(at(4, 8), at(4, 98)), upperCabinets: true };
    expect(getCabinetGeometry(run)).toEqual({
      corners: [at(4, 8), at(4, 98), at(-56, 98), at(-56, 8)],
      upper: [at(-26, 8), at(-26, 98)],
    });
    expect(getCabinetGeometry({ ...run, side: -1 }).corners[2]).toEqual(
      at(64, 98),
    );
    expect(isValidCabinet(cabinet(run.a, run.a))).toBe(false);
  });

  it("sets exact dimensions with the appropriate back-edge anchors", () => {
    const run = { ...cabinet(at(10, -5), at(40, 35)), side: -1 as const };
    const deeper = resizeCabinet(run, { depth: 83.25 });
    expect(deeper.a).toBe(run.a);
    expect(deeper.b).toBe(run.b);
    expect(deeper.depth).toBe(83.25);
    const shorter = resizeCabinet(deeper, { length: 0.125 });
    expect(shorter.a).toBe(run.a);
    expect(getWallLength(shorter)).toBeCloseTo(0.125);
    expect(shorter.b.x - shorter.a.x).toBeCloseTo(0.075);
    expect(shorter.side).toBe(-1);
    expect(resizeCabinet(shorter, { length: 0 })).toBe(shorter);
    expect(resizeCabinet(shorter, { depth: Number.NaN })).toBe(shorter);
  });

  it("holds the opposite handle when an end rotates and keeps depth and side", () => {
    const run = { ...cabinet(at(20, 50), at(90, 50)), side: -1 as const };
    const fixed = getCabinetEndHandles(run).a;
    const target = at(20, 120);
    const next = moveCabinetEnd(run, "b", target);
    expect(getCabinetEndHandles(next)).toEqual({ a: fixed, b: target });
    expect(next).toMatchObject({ depth: run.depth, side: run.side });
    expect(moveCabinetEnd(run, "b", fixed)).toBe(run);
  });
});

describe("cabinet wall-face snapping", () => {
  it("resizes a diagonal run flush to its original face", () => {
    const [face] = facesOf(wall("angled", at(0, 0), at(240, 180)));
    const run = cabinet(at(34, 38), at(114, 98));
    expect(findFlushCabinetFace(run, [face])).toBe(face);
    expect(findFlushCabinetFace({ ...run, side: -1 }, [face])).toBeNull();
    const resized = resizeCabinetAlongFace(run, "b", at(48, 46), face, 1, true);
    expect(resized?.a).toBe(run.a);
    expect(resized?.b.x).toBeCloseTo(166.8);
    expect(resized?.b.y).toBeCloseTo(137.6);
    expect(
      resizeCabinetAlongFace(run, "b", at(0, 25), face, 1, true),
    ).toBeNull();
  });

  it.each([
    [at(300, 0), 1],
    [at(300, 0), -1],
    [at(0, 300), 1],
    [at(0, 300), -1],
    [at(240, 180), 1],
    [at(240, 180), -1],
  ] as const)("snaps to the rendered face of wall %o on side %s", (end, side) => {
    const faces = facesOf(wall("wall", at(0, 0), end));
    const { x, y } = end;
    const a = at(x / 4 - (y / 30) * side, y / 4 + (x / 30) * side);
    const b = at(x * 0.75 - (y / 30) * side, y * 0.75 + (x / 30) * side);
    const result = previewCabinetSnap(cabinet(b, a), faces, null, 1);
    expect(result.face?.side).toBe(side);
    expect(result.run.side).toBe(-side);
    expect(result.run.a.x).toBeCloseTo(b.x);
    expect(result.run.a.y).toBeCloseTo(b.y);
    expect(getWallLength(result.run)).toBeCloseTo(150);
  });

  it("holds the current face past engagement distance, then reacquires", () => {
    const faces = facesOf(
      wall("first", at(0, 0), at(300, 0)),
      wall("second", at(0, 34), at(300, 34)),
    );
    const runAt = (y: number) => cabinet(at(50, y), at(150, y));
    const first = previewCabinetSnap(runAt(12), faces, null, 1).face;
    expect(first?.wallId).toBe("first");
    expect(previewCabinetSnap(runAt(25), faces, first, 1).face).toBe(first);
    expect(previewCabinetSnap(runAt(29), faces, first, 1).face?.wallId).toBe(
      "second",
    );
    expect(previewCabinetSnap(runAt(70), faces, first, 1).face).toBeNull();
    expect(
      previewCabinetSnap(
        cabinet(at(40, 40), at(120, 10)),
        [first as CabinetFace],
        null,
        1,
      ).face,
    ).toBeNull();
  });

  it("clamps to the actual mitered end until the pointer pulls beyond release", () => {
    const faces = facesOf(
      wall("horizontal", at(0, 0), at(200, 0)),
      wall("vertical", at(200, 0), at(200, 200)),
    );
    const first = previewCabinetSnap(
      cabinet(at(110, 11), at(179, 11)),
      faces,
      null,
      1,
    ).face;
    expect(first?.wallId).toBe("horizontal");
    const fitted = previewCabinetSnap(
      cabinet(at(110, 11), at(205, 11)),
      faces,
      first,
      1,
    );
    expect(fitted.face).toBe(first);
    expect(fitted.run.b).toEqual(at(190, 10));
    const free = cabinet(at(110, 11), at(211, 11));
    expect(previewCabinetSnap(free, faces, first, 1)).toEqual({
      run: free,
      face: null,
    });
    const corner = previewCabinetSnap(
      cabinet(at(189, 12), at(189, 100)),
      faces,
      first,
      1,
    );
    expect(corner.face?.wallId).toBe("vertical");
  });

  it("aligns a moved run with its full length and allows a too-long run to stay free", () => {
    const faces = facesOf(wall("wall", at(0, 0), at(200, 0)));
    const moved = cabinet(at(111, 12), at(207, 15));
    const fitted = previewCabinetSnap(moved, faces, null, 1, true);
    expect(fitted.face?.side).toBe(1);
    expect(fitted.run.b).toEqual(at(200, 10));
    expect(getWallLength(fitted.run)).toBeCloseTo(getWallLength(moved));
    expect(fitted.run.depth).toBe(moved.depth);
    const outOfRange = cabinet(at(130, 12), at(230, 15));
    expect(
      previewCabinetSnap(outOfRange, faces, fitted.face, 1, true).face,
    ).toBeNull();
    const tooLong = cabinet(at(-2, 10), at(202, 10));
    expect(previewCabinetSnap(tooLong, faces, null, 1, true)).toEqual({
      run: tooLong,
      face: null,
    });
  });
});

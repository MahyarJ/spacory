import type { CabinetRun, Point } from "@app/schema";
import { useApp } from "@app/store";
import {
  type CabinetEnd,
  type CabinetFace,
  DEFAULT_CABINET_DEPTH,
  getCabinetEndHandles,
  isValidCabinet,
  moveCabinetEnd,
  previewCabinetSnap,
  translateCabinet,
} from "@geometry/cabinets";
import { useCallback, useEffect, useRef, useState } from "react";

type Press = { pointerId: number; start: Point };
type CabinetGesture =
  | { kind: "draw"; anchor: Point; press?: Press; continuing: boolean }
  | {
      kind: "move";
      cabinet: CabinetRun;
      press: Press;
      handle?: { end: CabinetEnd; point: Point };
    };

export function useCabinetGesture(
  faces: CabinetFace[],
  scale: number,
  threshold: number,
) {
  const gesture = useRef<CabinetGesture>();
  const heldFace = useRef<CabinetFace | null>(null);
  const [preview, setPreview] =
    useState<ReturnType<typeof previewCabinetSnap>>();

  const clearPreview = useCallback(() => {
    heldFace.current = null;
    setPreview(undefined);
  }, []);
  const cancel = useCallback(() => {
    gesture.current = undefined;
    clearPreview();
  }, [clearPreview]);
  const interrupt = useCallback(() => {
    const pressed = Boolean(gesture.current?.press);
    if (pressed) cancel();
    else clearPreview();
    return pressed;
  }, [cancel, clearPreview]);

  useEffect(
    () =>
      useApp.subscribe((state, previous) => {
        const current = gesture.current;
        if (!current) return;
        if (state.tool !== previous.tool || state.plan !== previous.plan) {
          cancel();
        } else if (state.view !== previous.view) {
          // Between clicks the anchor is already in plan coordinates. The
          // hover proposal goes stale when the view changes under the pointer.
          interrupt();
        }
      }),
    [cancel, interrupt],
  );

  const drawDown = (pointerId: number, world: Point) => {
    const current = gesture.current;
    const continuing = current?.kind === "draw";
    gesture.current = {
      kind: "draw",
      anchor: continuing ? current.anchor : world,
      press: { pointerId, start: world },
      continuing,
    };
    if (!continuing)
      setPreview({
        run: {
          a: world,
          b: world,
          depth: DEFAULT_CABINET_DEPTH,
          side: 1,
          upperCabinets: false,
        },
        face: null,
      });
    else point(pointerId, world);
  };

  const moveDown = (
    pointerId: number,
    world: Point,
    cabinet: CabinetRun,
    end?: CabinetEnd,
  ) => {
    gesture.current = {
      kind: "move",
      cabinet,
      press: { pointerId, start: world },
      handle: end
        ? { end, point: getCabinetEndHandles(cabinet)[end] }
        : undefined,
    };
  };

  const proposal = (current: CabinetGesture, world: Point) => {
    if (current.kind === "move" && current.handle) {
      const { end, point } = current.handle;
      return {
        run: moveCabinetEnd(current.cabinet, end, {
          x: point.x + world.x - current.press.start.x,
          y: point.y + world.y - current.press.start.y,
        }),
        face: null,
      };
    }
    const run =
      current.kind === "draw"
        ? {
            a: current.anchor,
            b: world,
            depth: DEFAULT_CABINET_DEPTH,
            side: 1 as const,
            upperCabinets: false,
          }
        : translateCabinet(current.cabinet, {
            x: world.x - current.press.start.x,
            y: world.y - current.press.start.y,
          });
    const result = previewCabinetSnap(
      run,
      faces,
      heldFace.current,
      scale,
      current.kind === "move",
    );
    heldFace.current = result.face;
    return result;
  };

  const traveled = (press: Press, world: Point) =>
    Math.hypot(world.x - press.start.x, world.y - press.start.y) * scale >
    threshold;

  const point = (pointerId: number, world: Point) => {
    const current = gesture.current;
    if (!current || (current.press && current.press.pointerId !== pointerId))
      return false;
    if (current.kind === "move" && !traveled(current.press, world)) {
      clearPreview();
      return true;
    }
    setPreview(proposal(current, world));
    return true;
  };

  const release = (pointerId: number, world: Point) => {
    const current = gesture.current;
    if (current?.press?.pointerId !== pointerId) return false;
    const state = useApp.getState();
    if (current.kind === "move") {
      const result = traveled(current.press, world)
        ? proposal(current, world)
        : undefined;
      cancel();
      if (result) state.transformCabinet(current.cabinet, result.run);
    } else {
      const result =
        current.continuing || traveled(current.press, world)
          ? proposal(current, world)
          : undefined;
      if (result && isValidCabinet(result.run)) {
        cancel();
        state.addCabinet(result.run);
      } else {
        gesture.current = { ...current, press: undefined };
        setPreview(result ?? proposal(current, current.anchor));
      }
    }
    return true;
  };

  const leave = () => {
    const current = gesture.current;
    if (current?.kind === "draw" && !current.press)
      setPreview(proposal(current, current.anchor));
  };

  const run = preview && isValidCabinet(preview.run) ? preview.run : undefined;
  return {
    run,
    face: preview?.face,
    anchor:
      gesture.current?.kind === "draw"
        ? (preview?.run.a ?? gesture.current.anchor)
        : undefined,
    movingId:
      run && gesture.current?.kind === "move"
        ? gesture.current.cabinet.id
        : undefined,
    drawDown,
    moveDown,
    point,
    release,
    leave,
    cancel,
    interrupt,
  };
}

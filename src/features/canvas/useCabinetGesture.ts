import type { CabinetRun, Point } from "@app/schema";
import { useApp } from "@app/store";
import {
  type CabinetEnd,
  type CabinetFace,
  DEFAULT_CABINET_DEPTH,
  findFlushCabinetFace,
  getCabinetEndHandles,
  isValidCabinet,
  moveCabinetEnd,
  previewCabinetSnap,
  resizeCabinetAlongFace,
  translateCabinet,
} from "@geometry/cabinets";
import { useCallback, useEffect, useRef, useState } from "react";

type Press = { pointerId: number; start: Point; dragged?: boolean };
type CabinetGesture =
  | { kind: "draw"; anchor: Point; press?: Press; continuing: boolean }
  | {
      kind: "move";
      cabinet: CabinetRun;
      press: Press;
      handle?: { end: CabinetEnd; point: Point; face: CabinetFace | null };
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

  const startDraw = (anchor: Point, press?: Press) => {
    gesture.current = {
      kind: "draw",
      anchor,
      press,
      continuing: false,
    };
    setPreview({
      run: {
        a: anchor,
        b: anchor,
        depth: DEFAULT_CABINET_DEPTH,
        side: 1,
        upperCabinets: false,
      },
      face: null,
    });
  };

  const drawDown = (pointerId: number, world: Point) => {
    const current = gesture.current;
    const press = { pointerId, start: world };
    if (current?.kind !== "draw") {
      startDraw(world, press);
      return;
    }
    gesture.current = { ...current, press, continuing: true };
    point(pointerId, world);
  };

  const moveDown = (
    pointerId: number,
    world: Point,
    cabinet: CabinetRun,
    end?: CabinetEnd,
  ) => {
    const face = end ? findFlushCabinetFace(cabinet, faces) : null;
    heldFace.current = face;
    gesture.current = {
      kind: "move",
      cabinet,
      press: { pointerId, start: world },
      handle: end
        ? { end, point: getCabinetEndHandles(cabinet)[end], face }
        : undefined,
    };
  };

  const proposal = (current: CabinetGesture, world: Point) => {
    if (current.kind === "move" && current.handle) {
      const { end, point, face } = current.handle;
      const travel = {
        x: world.x - current.press.start.x,
        y: world.y - current.press.start.y,
      };
      const resized =
        face &&
        resizeCabinetAlongFace(
          current.cabinet,
          end,
          travel,
          face,
          scale,
          heldFace.current === face,
        );
      heldFace.current = resized ? face : null;
      return {
        run:
          resized ??
          moveCabinetEnd(current.cabinet, end, {
            x: point.x + travel.x,
            y: point.y + travel.y,
          }),
        face: heldFace.current,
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

  const point = (pointerId: number, world: Point, pressed = false) => {
    const current = gesture.current;
    if (!current || (current.press && current.press.pointerId !== pointerId))
      return false;
    if (
      current.kind === "draw" &&
      current.press &&
      pressed &&
      traveled(current.press, world)
    )
      current.press.dragged = true;
    if (current.kind === "move" && !traveled(current.press, world)) {
      heldFace.current = current.handle?.face ?? null;
      setPreview(undefined);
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
      else if (current.handle && state.tool === "cabinets")
        startDraw(current.press.start);
    } else {
      const result =
        current.continuing ||
        (current.press.dragged && traveled(current.press, world))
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

  const click = (world: Point) => {
    drawDown(-1, world);
    release(-1, world);
  };

  const finishTapOnCaptureLoss = (pointerId: number) => {
    const current = gesture.current;
    return (
      current?.kind === "draw" &&
      current.press?.pointerId === pointerId &&
      !current.press.dragged &&
      release(pointerId, current.press.start)
    );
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
    click,
    finishTapOnCaptureLoss,
    leave,
    cancel,
    interrupt,
  };
}

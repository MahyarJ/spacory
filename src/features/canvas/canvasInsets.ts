import type { FitInsets } from "@app/viewport";

export function measureCanvasInsets(canvas: Element): FitInsets {
  const viewport = canvas.getBoundingClientRect();
  let top = viewport.top;
  for (const control of canvas.querySelectorAll("[data-canvas-top-controls]")) {
    top = Math.max(top, control.getBoundingClientRect().bottom);
  }
  const bottom = canvas
    .querySelector("[data-canvas-bottom-controls]")
    ?.getBoundingClientRect().top;
  return {
    top: top - viewport.top,
    bottom: Math.max(0, viewport.bottom - (bottom ?? viewport.bottom)),
  };
}

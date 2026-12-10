import { vi } from "vitest";

// jsdom lacks native top-layer presentation and the :popover-open selector.
export function mockPopover() {
  const open = new WeakSet<HTMLElement>();
  const matches = HTMLElement.prototype.matches;
  Object.defineProperty(HTMLElement.prototype, "showPopover", {
    configurable: true,
    value(this: HTMLElement) {
      open.add(this);
    },
  });
  vi.spyOn(HTMLElement.prototype, "matches").mockImplementation(function (
    this: HTMLElement,
    selector,
  ) {
    return selector === ":popover-open"
      ? open.has(this)
      : matches.call(this, selector);
  });
}

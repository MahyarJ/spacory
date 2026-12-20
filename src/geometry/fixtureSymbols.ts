import type { FixtureType } from "@app/schema";

type Shape = {
  tag: "rect" | "circle" | "ellipse" | "path";
  attrs: Record<string, number | string>;
};

export function fixtureOutline(width: number, depth: number) {
  return { x: -width / 2, y: 0, width, height: depth };
}

/** Original top-down linework in the fixture's back-edge coordinate system. */
export function getFixtureSymbol(
  type: FixtureType,
  w: number,
  d: number,
  {
    enclosure = false,
    toolbar = false,
  }: { enclosure?: boolean; toolbar?: boolean } = {},
): Shape[] {
  const size = Math.min(w, d);
  const rim: Shape = { tag: "rect", attrs: fixtureOutline(w, d) };
  switch (type) {
    case "sink":
      return [
        ...(toolbar ? [] : [rim]),
        {
          tag: "rect",
          attrs: {
            x: -w * 0.4,
            y: d * 0.28,
            width: w * 0.8,
            height: d * 0.62,
            rx: size * 0.13,
          },
        },
        { tag: "circle", attrs: { cx: 0, cy: d * 0.62, r: size * 0.045 } },
        { tag: "path", attrs: { d: `M 0 ${d * 0.1} V ${d * 0.37}` } },
      ];
    case "toilet":
      return [
        {
          tag: "rect",
          attrs: {
            x: -w / 2,
            y: 0,
            width: w,
            height: d * 0.26,
            rx: size * 0.08,
          },
        },
        {
          tag: "path",
          attrs: {
            d: `M ${-w * 0.36} ${d * 0.26} C ${-w * 0.5} ${d * 0.5} ${-w * 0.5} ${d} 0 ${d} C ${w * 0.5} ${d} ${w * 0.5} ${d * 0.5} ${w * 0.36} ${d * 0.26}`,
          },
        },
        {
          tag: "ellipse",
          attrs: { cx: 0, cy: d * 0.62, rx: w * 0.29, ry: d * 0.26 },
        },
      ];
    case "shower":
      return [
        ...(enclosure && !toolbar ? [rim] : []),
        {
          tag: "path",
          attrs: {
            d: `M 0 0 V ${d * 0.2} M ${-w * 0.17} ${d * 0.3} Q 0 ${d * 0.1} ${w * 0.17} ${d * 0.3} Z M ${-w * 0.1} ${d * 0.4} l ${-w * 0.055} ${d * 0.13} M 0 ${d * 0.4} v ${d * 0.15} M ${w * 0.1} ${d * 0.4} l ${w * 0.055} ${d * 0.13}`,
          },
        },
        ...(toolbar
          ? []
          : [
              {
                tag: "circle" as const,
                attrs: { cx: 0, cy: d * 0.76, r: size * 0.065 },
              },
            ]),
      ];
    case "hob":
      return [
        rim,
        ...[-1, 1].flatMap((side): Shape[] => [
          {
            tag: "circle",
            attrs: {
              cx: side * w * 0.23,
              cy: d * 0.26,
              r: size * (side === 1 ? 0.16 : 0.12),
            },
          },
          {
            tag: "circle",
            attrs: {
              cx: side * w * 0.23,
              cy: d * 0.74,
              r: size * (side === 1 ? 0.12 : 0.16),
            },
          },
        ]),
      ];
    case "electrical":
      return [
        rim,
        {
          tag: "path",
          attrs: {
            d: `M ${w * 0.06} ${d * 0.15} L ${-w * 0.22} ${d * 0.55} H ${-w * 0.025} L ${-w * 0.06} ${d * 0.85} L ${w * 0.22} ${d * 0.44} H ${w * 0.03} Z`,
          },
        },
      ];
  }
}

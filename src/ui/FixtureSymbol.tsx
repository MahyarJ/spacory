import type { FixtureType } from "@app/schema";
import { getFixtureSymbol } from "@geometry/fixtureSymbols";
import { Icon, type LucideIconNode } from "lucide-react";
import { createElement } from "react";
import { ICON_SIZE } from "./constants";

export function FixtureSymbol({
  type,
  width,
  depth,
  enclosure,
}: {
  type: FixtureType;
  width: number;
  depth: number;
  enclosure?: boolean;
}) {
  return getFixtureSymbol(type, width, depth, { enclosure }).map(
    ({ tag, attrs }, index) => createElement(tag, { ...attrs, key: index }),
  );
}

export function FixtureIcon({
  type,
  size = ICON_SIZE,
}: {
  type: FixtureType;
  size?: string | number;
}) {
  const shower = type === "shower";
  const iconNode = getFixtureSymbol(type, shower ? 48 : 20, shower ? 32 : 20, {
    toolbar: true,
  }).map(
    ({ tag, attrs }, index): LucideIconNode => [tag, { ...attrs, key: index }],
  );
  return (
    <Icon
      iconNode={iconNode}
      size={size}
      viewBox={shower ? "-12 -3 24 24" : "-12 -2 24 24"}
      aria-hidden="true"
      focusable="false"
    />
  );
}

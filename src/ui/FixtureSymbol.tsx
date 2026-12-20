import type { FixtureType } from "@app/schema";
import { getFixtureSymbol } from "@geometry/fixtureSymbols";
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
  return getFixtureSymbol(type, width, depth, enclosure).map(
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
  return (
    <svg
      width={size}
      height={size}
      viewBox="-12 -2 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <FixtureSymbol type={type} width={20} depth={20} enclosure />
    </svg>
  );
}

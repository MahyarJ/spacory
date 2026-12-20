import type { FixtureType } from "@app/schema";
import { getFixtureSymbol } from "@geometry/fixtureSymbols";
import { createElement } from "react";
import { ICON_SIZE } from "./constants";

export function FixtureSymbol({
  type,
  width,
  depth,
  enclosure,
  toolbar,
}: {
  type: FixtureType;
  width: number;
  depth: number;
  enclosure?: boolean;
  toolbar?: boolean;
}) {
  return getFixtureSymbol(type, width, depth, { enclosure, toolbar }).map(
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
  return (
    <svg
      width={size}
      height={size}
      viewBox={shower ? "-12 -3 24 24" : "-12 -2 24 24"}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <FixtureSymbol
        type={type}
        width={shower ? 48 : 20}
        depth={shower ? 32 : 20}
        toolbar
      />
    </svg>
  );
}

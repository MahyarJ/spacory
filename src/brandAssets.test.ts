// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("the initial page links the shared mark and raster browser icons", () => {
  const page = new DOMParser().parseFromString(
    readFileSync("index.html", "utf8"),
    "text/html",
  );
  const asset = (selector: string) => {
    const href = page.head.querySelector(selector)?.getAttribute("href");
    expect(href).toMatch(/^\/[^/]/);
    return readFileSync(`public${href}`);
  };

  const mark = asset('link[rel="icon"][type="image/svg+xml"][sizes="any"]');
  const svg = new DOMParser().parseFromString(mark.toString(), "image/svg+xml");
  expect(svg.documentElement.localName).toBe("svg");
  expect(svg.querySelectorAll("mask circle")).toHaveLength(6);

  const ico = asset('link[rel="icon"][sizes="16x16 24x24 32x32"]');
  expect(ico.readUInt16LE(2)).toBe(1);
  expect(ico.readUInt16LE(4)).toBe(3);
  for (const [index, size] of [16, 24, 32].entries()) {
    const entry = 6 + index * 16;
    expect([ico[entry], ico[entry + 1]]).toEqual([size, size]);
  }

  const touch = asset('link[rel="apple-touch-icon"][sizes="180x180"]');
  expect(touch.toString("ascii", 12, 16)).toBe("IHDR");
  expect([touch.readUInt32BE(16), touch.readUInt32BE(20)]).toEqual([180, 180]);
});

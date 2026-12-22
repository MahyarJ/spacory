// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("the initial page HTML advertises a branded preview with a matching image", () => {
  const html = readFileSync("index.html", "utf8");
  const page = new DOMParser().parseFromString(html, "text/html");
  const meta = (selector: string) =>
    page.head.querySelector(`meta[${selector}]`)?.getAttribute("content");

  const canonical = "https://spacory.com/";
  const title = page.title;
  const description = meta('name="description"');
  const alt = meta('property="og:image:alt"');
  const image = new URL("og-image.png", canonical).href;

  expect(
    page.head.querySelector('link[rel="canonical"]')?.getAttribute("href"),
  ).toBe(canonical);
  expect(title).toMatch(/Spacory.*Editor/);
  expect(description).toContain("floor plan editor");
  expect(alt).toContain("Spacory");
  expect(meta('property="og:type"')).toBe("website");
  expect(meta('property="og:site_name"')).toBe("Spacory");
  expect(meta('property="og:url"')).toBe(canonical);
  expect(meta('name="twitter:card"')).toBe("summary_large_image");

  for (const [key, content] of Object.entries({
    title,
    description,
    image,
    "image:alt": alt,
  })) {
    expect(meta(`property="og:${key}"`)).toBe(content);
    expect(meta(`name="twitter:${key}"`)).toBe(content);
  }

  const png = readFileSync("public/og-image.png");
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(png.toString("ascii", 12, 16)).toBe("IHDR");
  expect(png.readUInt32BE(16)).toBe(1200);
  expect(png.readUInt32BE(20)).toBe(630);
  expect(meta('property="og:image:width"')).toBe(String(png.readUInt32BE(16)));
  expect(meta('property="og:image:height"')).toBe(String(png.readUInt32BE(20)));
  expect(meta('property="og:image:type"')).toBe("image/png");
});

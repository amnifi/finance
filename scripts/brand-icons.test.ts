import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { BRAND } from "../src/components/hub/logo-mark";
import { iconSvg, pngsToIco, rasterSvg, renderPng } from "./brand-icons";

describe("iconSvg", () => {
  it("draws the ink tile, ivory glyph and teal dot", () => {
    const svg = iconSvg();
    expect(svg).toContain(`fill="${BRAND.light.tile}"`);
    expect(svg).toContain(`stroke="${BRAND.light.glyph}"`);
    expect(svg).toContain(`fill="${BRAND.light.dot}"`);
  });

  it("matches the committed src/app/icon.svg", () => {
    expect(readFileSync("src/app/icon.svg", "utf8")).toBe(iconSvg());
  });
});

describe("renderPng", () => {
  it("gives iOS an opaque apple icon", async () => {
    const png = await renderPng(rasterSvg({ size: 180, padding: 0 }), {
      flatten: true,
    });
    const meta = await sharp(png).metadata();
    expect(meta.width).toBe(180);
    expect(meta.hasAlpha).toBe(false);
  });

  it("keeps the maskable mark inside the 80% safe zone", () => {
    const svg = rasterSvg({ size: 512, padding: 64 });
    expect(svg).toContain('width="512"');
    // 512 - 2*64 = 384 <= 409.6 (80% of 512)
    expect(512 - 2 * 64).toBeLessThanOrEqual(512 * 0.8);
    expect(svg).toMatch(/scale\(12\)/); // 384 / 32
  });
});

describe("pngsToIco", () => {
  it("writes an ICO header and one entry per PNG frame", () => {
    const a = Buffer.from([1, 2, 3]);
    const b = Buffer.from([4, 5]);
    const ico = pngsToIco([
      { size: 16, data: a },
      { size: 256, data: b },
    ]);
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(2);
    expect(ico[6]).toBe(16);
    expect(ico[6 + 16]).toBe(0); // 256 is stored as 0
    expect(ico.readUInt32LE(6 + 8)).toBe(3);
    expect(ico.readUInt32LE(6 + 12)).toBe(6 + 32);
    expect(ico.subarray(6 + 32)).toEqual(Buffer.concat([a, b]));
  });
});

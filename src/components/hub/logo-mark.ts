/**
 * The Amnifi Finance mark: a lowercase "f" in ivory with a teal dot on an ink
 * tile, from the Amnifi Orbit logo kit. The glyph is drawn on the kit's
 * 120x120 grid and set at 66% of a 32x32 tile (corner 25%). One source for
 * every rendering: `FinanceMark` (inline, theme tokens) and
 * `scripts/build-icons.ts` (icon.svg, favicon.ico, PNG install icons). No
 * React here, so the script can import it.
 */

export const BRAND = {
  light: { tile: "#15122e", glyph: "#faf8f3", dot: "#2ec4a6" },
  dark: { tile: "#2a2740", glyph: "#faf8f3", dot: "#2ec4a6" },
} as const;

/** Tile corner radius on the 32 grid (25% of the tile). */
export const TILE_RX = 8;

/** Places the 120-grid glyph at 66% of the 32 tile, centred. */
export const GLYPH_TRANSFORM = "translate(5.44 5.44) scale(0.176)";

export const GLYPH = {
  stem: "M54 110V42a26 26 0 0 1 26-26h2",
  bar: "M32 60H78",
  dot: { cx: 104, cy: 16, r: 11 },
  strokeWidth: 16,
} as const;

/** The mark's inner markup (no `<svg>` wrapper) with literal fills. */
export function markSvgBody(fills: {
  tile: string;
  glyph: string;
  dot: string;
}): string {
  const { dot } = GLYPH;
  return [
    `<rect width="32" height="32" rx="${TILE_RX}" fill="${fills.tile}"/>`,
    `<g transform="${GLYPH_TRANSFORM}">`,
    `<path d="${GLYPH.stem}" fill="none" stroke="${fills.glyph}" stroke-width="${GLYPH.strokeWidth}" stroke-linecap="round"/>`,
    `<path d="${GLYPH.bar}" fill="none" stroke="${fills.glyph}" stroke-width="${GLYPH.strokeWidth}" stroke-linecap="round"/>`,
    `<circle cx="${dot.cx}" cy="${dot.cy}" r="${dot.r}" fill="${fills.dot}"/>`,
    `</g>`,
  ].join("");
}

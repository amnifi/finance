/**
 * Ribbon colours: each account (or server) owns one colour, picked from its
 * id, and keeps it on every page, chart and chip, so the same thing always
 * reads as the same colour. Shown as soft tiles (10-12% fill, coloured
 * glyph), thin bands and dots, in hues that sit beside the lavender accent.
 */
export const RIBBONS = [
  { name: "indigo", hex: "#4f46e5" },
  { name: "sky", hex: "#0284c7" },
  { name: "teal", hex: "#0d9488" },
  { name: "violet", hex: "#7c3aed" },
  { name: "emerald", hex: "#059669" },
  { name: "pink", hex: "#db2777" },
  { name: "amber", hex: "#d97706" },
  { name: "slate", hex: "#475569" },
] as const;

export type Ribbon = (typeof RIBBONS)[number];

/** FNV-1a: stable across server and client, no crypto needed. */
function hash(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The ribbon an id owns. Same id, same colour, everywhere. */
export function ribbonFor(id: string): Ribbon {
  return RIBBONS[hash(id) % RIBBONS.length] ?? RIBBONS[0];
}

/** Inline style that exposes the ribbon as `--ribbon` for Tailwind
 * arbitrary values such as `bg-(--ribbon)` or `text-(--ribbon)`. */
export function ribbonStyle(id: string): React.CSSProperties {
  return { "--ribbon": ribbonFor(id).hex } as React.CSSProperties;
}

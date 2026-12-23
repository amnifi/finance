/**
 * Renders the Amnifi Finance mark (src/components/hub/logo-mark.ts) into the
 * browser and install icons. Pure functions; scripts/build-icons.ts writes
 * the files.
 */
import sharp from "sharp";
import { BRAND, markSvgBody } from "../src/components/hub/logo-mark";

/** src/app/icon.svg: the mark in its fixed brand colours (the ink tile reads
 * on light and dark tab strips alike). */
export function iconSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <title>Amnifi Finance</title>
  ${markSvgBody(BRAND.light)}
</svg>
`;
}

/** A standalone light-colour SVG at `size` px. With `padding`, the canvas is
 * filled with the tile colour and the 32-unit mark sits in the centre, for
 * maskable icons. */
export function rasterSvg(opts: { size: number; padding: number }): string {
  const { size, padding } = opts;
  const body = markSvgBody(BRAND.light);
  if (padding <= 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32">${body}</svg>`;
  }
  const scale = (size - 2 * padding) / 32;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="${BRAND.light.tile}"/><g transform="translate(${padding} ${padding}) scale(${scale})">${body}</g></svg>`;
}

/** PNG bytes; `flatten` fills transparency with the tile colour and drops
 * the alpha channel (iOS shows transparent pixels as black). */
export async function renderPng(
  svg: string,
  opts: { flatten: boolean },
): Promise<Buffer> {
  let img = sharp(Buffer.from(svg));
  if (opts.flatten) {
    img = img.flatten({ background: BRAND.light.tile });
  }
  return img.png().toBuffer();
}

/** An ICO file whose frames are PNGs (supported since Windows Vista and by
 * every current browser). */
export function pngsToIco(pngs: { size: number; data: Buffer }[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = 6 + 16 * pngs.length;
  const entries = pngs.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size;
    e[1] = size >= 256 ? 0 : size;
    e[2] = 0;
    e[3] = 0;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

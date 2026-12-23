/**
 * Writes the Amnifi Finance icons from the mark in src/components/hub/logo-mark.ts:
 *
 *   pnpm icons
 *
 * src/app/icon.svg, src/app/favicon.ico, src/app/apple-icon.png and
 * public/icons/{icon-192,icon-512,maskable-512}.png. Commit the output.
 */
import { writeFileSync } from "node:fs";
import { iconSvg, pngsToIco, rasterSvg, renderPng } from "./brand-icons";

async function main() {
  writeFileSync("src/app/icon.svg", iconSvg());

  const frames = await Promise.all(
    [16, 32, 48].map(async (size) => ({
      size,
      data: await renderPng(rasterSvg({ size, padding: 0 }), {
        flatten: false,
      }),
    })),
  );
  writeFileSync("src/app/favicon.ico", pngsToIco(frames));

  const pngs: [string, number, number, boolean][] = [
    ["src/app/apple-icon.png", 180, 0, true],
    ["public/icons/icon-192.png", 192, 0, false],
    ["public/icons/icon-512.png", 512, 0, false],
    ["public/icons/maskable-512.png", 512, 64, true],
  ];
  for (const [path, size, padding, flatten] of pngs) {
    writeFileSync(
      path,
      await renderPng(rasterSvg({ size, padding }), { flatten }),
    );
  }
  console.log("Wrote icon.svg, favicon.ico, apple-icon.png and public/icons/*");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

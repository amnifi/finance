import { readFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { renderPdfPage } from "./statement-render";

const load = (name: string) =>
  new Uint8Array(
    readFileSync(
      new URL(`../../../test/fixtures/statements/${name}.pdf`, import.meta.url),
    ),
  );

/** One page of text in a font the file only names. */
function pdfIn(font: string, text = "SAMPLE STORE", box = "0 0 595 842") {
  const content = `BT /F0 24 Tf 40 400 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [${box}] /Resources << /Font << /F0 4 0 R >> >> /Contents 5 0 R >>`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /${font} >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.join("")}`;
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

/** The picture's size and how many of its pixels are dark. */
async function look(png: Uint8Array) {
  const image = await loadImage(Buffer.from(png));
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] < 100) dark++;
  return { width: image.width, height: image.height, dark };
}

async function drawn(bytes: Uint8Array, page = 1) {
  const result = await renderPdfPage(bytes, null, page);
  if (!result.ok) throw new Error(result.reason);
  return { ...(await look(result.png)), pages: result.pages };
}

describe("renderPdfPage", () => {
  it("draws a locked statement with its password", async () => {
    const result = await renderPdfPage(load("bank-aes256"), "SAMP0101", 1);
    if (!result.ok) throw new Error(result.reason);
    const { width, dark } = await look(result.png);
    expect(width).toBe(1400);
    expect(dark).toBeGreaterThan(1000);
    expect(result.pages).toBeGreaterThan(0);
  });

  it.each([
    [null, "password_needed"],
    ["WRONG", "password_wrong"],
  ])("refuses the password %s", async (password, reason) => {
    expect(await renderPdfPage(load("bank-aes256"), password, 1)).toEqual({
      ok: false,
      reason,
    });
  });

  // The production image has no fonts of its own.
  it.each(["Helvetica", "Times-Roman", "Courier", "Helvetica-Bold"])(
    "draws text in %s, which the file doesn't carry",
    async (font) => {
      const blank = await drawn(pdfIn(font, " "));
      expect(blank.dark).toBe(0);
      expect((await drawn(pdfIn(font))).dark).toBeGreaterThan(1000);
    },
  );

  it("says when there is no such page", async () => {
    for (const page of [0, 2, 1.5]) {
      expect(await renderPdfPage(pdfIn("Courier"), null, page)).toEqual({
        ok: false,
        reason: "no_page",
      });
    }
  });

  it("keeps an endless page within the pixel cap", async () => {
    const { width, height } = await drawn(
      pdfIn("Courier", "A", "0 0 100 14000"),
    );
    expect(width * height).toBeLessThanOrEqual(4_100_000);
  });

  it("refuses a file that is too large or not a PDF", async () => {
    expect(
      await renderPdfPage(new Uint8Array(10 * 1024 * 1024 + 1), null, 1),
    ).toEqual({ ok: false, reason: "too_large" });
    expect(await renderPdfPage(new Uint8Array([1, 2, 3]), null, 1)).toEqual({
      ok: false,
      reason: "unreadable",
    });
  });
});

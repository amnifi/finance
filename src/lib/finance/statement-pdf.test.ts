import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type PdfLine, readPdf } from "./statement-pdf";

const load = (name: string) =>
  new Uint8Array(
    readFileSync(
      new URL(`../../../test/fixtures/statements/${name}.pdf`, import.meta.url),
    ),
  );

/** A bare PDF of blank pages, for limits no fixture should have to carry. */
function blankPdf(pageCount: number): Uint8Array {
  const kids = Array.from({ length: pageCount }, (_, i) => `${i + 3} 0 R`);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageCount} >>`,
    ...kids.map(
      () => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>",
    ),
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  pdf += offsets.map((offset) => `${offset} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

async function lines(name: string): Promise<PdfLine[]> {
  const read = await readPdf(load(name), "SAMP0101");
  if (!read.ok) throw new Error(read.reason);
  return read.lines;
}

const find = (all: PdfLine[], needle: string) => {
  const line = all.find((l) => l.text.includes(needle));
  if (!line) throw new Error(`No line with ${needle}`);
  return line;
};

describe("readPdf", () => {
  it.each(["bank-aes256", "bank-rc4", "card-aes128"])("opens %s", async (f) => {
    expect((await readPdf(load(f), "SAMP0101")).ok).toBe(true);
  });

  it("says what is wrong", async () => {
    expect(await readPdf(load("bank-aes256"), null)).toEqual({
      ok: false,
      reason: "password_needed",
    });
    expect(await readPdf(load("bank-aes256"), "no")).toEqual({
      ok: false,
      reason: "password_wrong",
    });
    expect(await readPdf(load("image-only"), null)).toEqual({
      ok: false,
      reason: "no_text",
    });
    expect(await readPdf(new Uint8Array([1, 2]), null)).toEqual({
      ok: false,
      reason: "unreadable",
    });
  });

  it("keeps one row on one line, in column order", async () => {
    const read = await readPdf(load("bank-aes256"), "SAMP0101");
    expect(
      read.ok &&
        read.lines.some((l) =>
          /02\/12\/26\s+UPI-SAMPLE STORE\s+612345678901\s+250\.00\s{2,}9,750\.00/.test(
            l.text,
          ),
        ),
    ).toBe(true);
  });

  it("keeps a wrapped narration on its own line", async () => {
    const all = await lines("bank-aes256");
    expect(find(all, "payment to sample@okbank").text.trim()).toBe(
      "payment to sample@okbank",
    );
  });

  it("puts debit and credit amounts in different columns", async () => {
    const all = await lines("bank-aes256");
    const debit = find(all, "UPI-SAMPLE STORE").text.indexOf("250.00");
    const credit = find(all, "NEFT SAMPLE EMPLOYER").text.indexOf("5,000.00");
    expect(credit - debit).toBeGreaterThan(10);
  });

  it("gives lines top to bottom, page by page", async () => {
    const all = await lines("bank-aes256");
    const order = [
      "SAMPLE BANK",
      "Opening Balance",
      "02/12/26",
      "payment to sample@okbank",
      "SAMPLE BANK",
      "05/12/26",
      "Closing Balance",
    ];
    let from = 0;
    const found = order.map((needle) => {
      const at = all.findIndex((l, i) => i >= from && l.text.includes(needle));
      from = at + 1;
      return [needle, all[at]?.page];
    });
    expect(found).toEqual(order.map((needle, i) => [needle, i < 4 ? 1 : 2]));
  });

  it("leaves the caller's bytes usable, Buffer or not", async () => {
    for (const bytes of [
      load("bank-aes256"),
      Buffer.from(load("bank-aes256")),
    ]) {
      const before = Buffer.from(bytes).toString("base64");
      expect((await readPdf(bytes, "SAMP0101")).ok).toBe(true);
      expect(Buffer.from(bytes).toString("base64")).toBe(before);
    }
  });

  it("refuses more than 10 MB without parsing it", async () => {
    const limit = 10 * 1024 * 1024;
    expect(await readPdf(new Uint8Array(limit + 1), null)).toEqual({
      ok: false,
      reason: "too_large",
    });
    // At the limit the bytes are parsed, and these are not a PDF.
    expect(await readPdf(new Uint8Array(limit), null)).toEqual({
      ok: false,
      reason: "unreadable",
    });
  });

  it("refuses more than 100 pages", async () => {
    expect(await readPdf(blankPdf(101), null)).toEqual({
      ok: false,
      reason: "too_large",
    });
    expect(await readPdf(blankPdf(100), null)).toEqual({
      ok: false,
      reason: "no_text",
    });
  });
});

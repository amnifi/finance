import { readFileSync } from "node:fs";
import { getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";
import { type PdfLine, readPdf } from "./statement-pdf";

const load = (name: string) =>
  new Uint8Array(
    readFileSync(
      new URL(`../../../test/fixtures/statements/${name}.pdf`, import.meta.url),
    ),
  );

/** A bare PDF built here, for what no fixture should have to carry. */
function makePdf(
  contents: string[],
  page = "/MediaBox [0 0 595 842]",
): Uint8Array {
  const kids = contents.map((_, i) => `${5 + i * 2} 0 R`);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold >>",
    ...contents.flatMap((content, i) => [
      `<< /Type /Page /Parent 2 0 R ${page} /Resources << /Font << /F0 3 0 R /F1 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ]),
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

/** Text at a point; every Courier glyph at 9pt is 5.4pt wide. */
const at = (x: number, y: number, text: string, font = "F0") =>
  `BT /${font} 9 Tf ${x} ${y} Td (${text}) Tj ET`;
const wide = (text: string) => text.length * 5.4;
const endingAt = (edge: number, y: number, text: string, font = "F0") =>
  at(edge - wide(text), y, text, font);

async function read(bytes: Uint8Array): Promise<string[]> {
  const result = await readPdf(bytes, null);
  if (!result.ok) throw new Error(result.reason);
  return result.lines.map((line) => line.text);
}

/** The character column just past `needle`. */
const endOf = (text: string, needle: string) => {
  const start = text.indexOf(needle);
  if (start < 0) throw new Error(`No ${needle} in: ${text}`);
  return start + needle.length;
};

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
    expect(await readPdf(makePdf(Array(101).fill("")), null)).toEqual({
      ok: false,
      reason: "too_large",
    });
    expect(await readPdf(makePdf(Array(100).fill("")), null)).toEqual({
      ok: false,
      reason: "no_text",
    });
  });

  it.each([1, 4])(
    "keeps an amount in its column when the narration ends %d pt before it",
    async (gap) => {
      for (const [edge, amount] of [
        [475, "5,000.00"],
        [400, "250.00"],
      ] as const) {
        const end = edge - wide(amount) - gap;
        const long = `${"N".repeat(Math.floor((end - 40) / 5.4) - 2)} X`;
        const [short, full] = await read(
          makePdf([
            [
              at(40, 700, "SHORT"),
              endingAt(edge, 700, amount),
              at(end - wide(long), 680, long),
              endingAt(edge, 680, amount),
            ].join("\n"),
          ]),
        );
        expect(
          Math.abs(endOf(full, amount) - endOf(short, amount)),
        ).toBeLessThanOrEqual(1);
      }
    },
  );

  it("ends every amount of a column at the same character", async () => {
    const [small, large, debit, balance] = await read(
      makePdf([
        [
          endingAt(475, 700, "5.00"),
          endingAt(475, 680, "1,23,456.00"),
          endingAt(400, 660, "250.00"),
          endingAt(555, 640, "9,750.00"),
        ].join("\n"),
      ]),
    );
    expect(endOf(large, "1,23,456.00")).toBe(endOf(small, "5.00"));
    expect(endOf(small, "5.00") - endOf(debit, "250.00")).toBeGreaterThan(10);
    expect(endOf(balance, "9,750.00") - endOf(small, "5.00")).toBeGreaterThan(
      10,
    );
  });

  it("keeps the pieces of one amount together", async () => {
    const rows = await read(
      makePdf([
        [
          // Another font makes pdf.js hand over each piece by itself.
          endingAt(475 - wide(".00"), 700, "5,000"),
          endingAt(475, 700, ".00", "F1"),
          endingAt(475 - wide("Cr") - 4, 680, "250.00"),
          endingAt(475, 680, "Cr", "F1"),
          endingAt(475, 660, "7.00"),
        ].join("\n"),
      ]),
    );
    expect(rows[0].trim()).toBe("5,000.00");
    expect(rows[1].trim()).toBe("250.00 Cr");
    expect(endOf(rows[0], "5,000.00")).toBe(endOf(rows[2], "7.00"));
    expect(endOf(rows[1], "250.00 Cr")).toBe(endOf(rows[2], "7.00"));
  });

  it("separates amounts that pdf.js hands over as one run", async () => {
    const [row, plain] = await read(
      makePdf([
        [
          at(400 - wide("REF 250.00"), 700, "REF 250.00 9,750.00"),
          endingAt(400, 680, "1.00"),
        ].join("\n"),
      ]),
    );
    expect(row).toMatch(/REF\s{2,}250\.00\s{2,}9,750\.00$/);
    expect(
      Math.abs(endOf(row, "250.00") - endOf(plain, "1.00")),
    ).toBeLessThanOrEqual(1);
  });

  /**
   * Rows whose amounts must not take in what is printed before them. Each is
   * its text, its amounts, and the edge the last one ends at.
   */
  const probes = [
    ["UPI SAMPLE -", ["250.00"], 400],
    ["DT 02.12,", ["250.00"], 400],
    ["NO 1234.", ["250.00"], 400],
    // Drawn from x = 40, where pdf.js splits the one-string row at the dash.
    ["SHORT NARR -", ["5,000.00", "9,750.00"], 40 + 30 * 5.4],
  ] as const;

  /** The row as one string, or with each piece drawn by itself. */
  function probe(
    [text, amounts, edge]: (typeof probes)[number],
    fonts: 1 | 2,
  ): string {
    const whole = [text, ...amounts].join(" ");
    if (fonts === 1) return endingAt(edge, 700, whole);
    let x = edge - wide(whole);
    return [text, ...amounts]
      .map((piece, i) => {
        const drawn = at(x, 700, piece, i ? "F1" : "F0");
        x += wide(`${piece} `);
        return drawn;
      })
      .join("\n");
  }

  it.each(
    probes.flatMap((row) => [
      [row[0], 1, row],
      [row[0], 2, row],
    ]) as [string, 1 | 2, (typeof probes)[number]][],
  )("keeps %s apart from the amount, in %d font(s)", async (_, fonts, row) => {
    const [text, amounts, edge] = row;
    const before = amounts.length > 1 ? edge - wide(` ${amounts[1]}`) : edge;
    const edges = amounts.length > 1 ? [before, edge] : [edge];
    const [found, ...reference] = await read(
      makePdf([
        [
          probe(row, fonts),
          ...edges.map((e, i) => endingAt(e, 680 - i * 20, "7.00")),
        ].join("\n"),
      ]),
    );
    expect(found.trim().replace(/\s+/g, " ")).toBe(
      [text, ...amounts].join(" "),
    );
    amounts.forEach((amount, i) => {
      expect(
        Math.abs(endOf(found, amount) - endOf(reference[i], "7.00")),
      ).toBeLessThanOrEqual(1);
    });
  });

  it("right-aligns amounts marked (Cr), (Dr) or with a trailing minus", async () => {
    const amounts = ["1,000.00 (Cr)", "250.00 (Dr)", "75.00-"];
    const rows = await read(
      makePdf([
        [
          ...amounts.map((amount, i) =>
            endingAt(475, 700 - i * 20, `REF ${amount}`),
          ),
          // The mark as a piece of its own.
          endingAt(475 - wide(" (Cr)"), 640, "9.00"),
          endingAt(475, 640, "(Cr)", "F1"),
          endingAt(475, 620, "7.00"),
        ].join("\n"),
      ]),
    );
    const end = endOf(rows[4], "7.00");
    [...amounts, "9.00 (Cr)"].forEach((amount, i) => {
      expect(endOf(rows[i], amount)).toBe(end);
    });
  });

  it("never adds, drops or changes a character", async () => {
    const squeeze = (texts: string[]) => texts.join("").replace(/\s/g, "");
    const files: [Uint8Array, string | null][] = [
      ...["bank-aes256", "bank-rc4", "card-aes128"].map(
        (name): [Uint8Array, string] => [load(name), "SAMP0101"],
      ),
      ...probes.flatMap((row) =>
        ([1, 2] as const).map((fonts): [Uint8Array, null] => [
          makePdf([probe(row, fonts)]),
          null,
        ]),
      ),
    ];
    for (const [bytes, password] of files) {
      const result = await readPdf(bytes, password);
      if (!result.ok) throw new Error(result.reason);
      // What pdf.js says was drawn: these draw top to bottom, left to right.
      const pdf = await getDocumentProxy(new Uint8Array(bytes), {
        password: password ?? undefined,
      });
      const drawn: string[] = [];
      for (let number = 1; number <= pdf.numPages; number++) {
        const content = await (await pdf.getPage(number)).getTextContent();
        for (const item of content.items)
          if ("str" in item) drawn.push(item.str);
      }
      await pdf.loadingTask.destroy();
      expect(squeeze(result.lines.map((line) => line.text))).toBe(
        squeeze(drawn),
      );
    }
  });

  it.each([
    ["5,000.00", ["5,0", "00.00"]],
    ["250.00", ["25", "0.00"]],
    ["5,000.00", [..."5,000.00"]],
    ["1,23,456.00", ["1,23,4", "56.00"]],
    ["5,000.00", ["5,000.0", "0"]],
  ])("keeps %s whole when drawn as %j", async (amount, pieces) => {
    let x = 475 - wide(amount);
    const drawn = pieces.map((piece, i) => {
      const op = at(x, 700, piece, i % 2 ? "F1" : "F0");
      x += wide(piece);
      return op;
    });
    const [row, reference] = await read(
      makePdf([[...drawn, endingAt(475, 680, "7.00")].join("\n")]),
    );
    expect(row.trim()).toBe(amount);
    expect(endOf(row, amount)).toBe(endOf(reference, "7.00"));
  });

  it.each(["F0", "F1"])("reads fake bold once, redrawn in %s", async (font) => {
    // The same text again, a fraction of a point along.
    const twice = (x: number, text: string) => [
      at(x, 700, text),
      at(x + 0.2, 700, text, font),
    ];
    const [row] = await read(
      makePdf([[...twice(40, "TOTAL"), ...twice(432, "5,000.00")].join("\n")]),
    );
    expect(row.trim().replace(/\s+/g, " ")).toBe("TOTAL 5,000.00");
  });

  it("keeps the same text drawn further along the row", async () => {
    const [row] = await read(
      makePdf([
        [endingAt(400, 700, "250.00"), endingAt(475, 700, "250.00")].join("\n"),
      ]),
    );
    expect(row.trim().replace(/\s+/g, " ")).toBe("250.00 250.00");
  });

  it("reads a rotated page in rows", async () => {
    // With /Rotate 90, text running up the page's y axis is read left to right.
    const up = (x: number, y: number, text: string) =>
      `BT /F0 9 Tf 0 1 -1 0 ${x} ${y} Tm (${text}) Tj ET`;
    const rows = await read(
      makePdf(
        [
          [
            up(100, 40, "02/12/26"),
            up(100, 300, "SAMPLE MART"),
            up(120, 40, "03/12/26"),
            up(120, 300, "SAMPLE FUEL"),
          ].join("\n"),
        ],
        "/MediaBox [0 0 595 842] /Rotate 90",
      ),
    );
    expect(rows.map((row) => row.trim().replace(/\s+/g, " "))).toEqual([
      "02/12/26 SAMPLE MART",
      "03/12/26 SAMPLE FUEL",
    ]);
  });

  it("drops diagonal and vertical text such as watermarks", async () => {
    const rows = await read(
      makePdf([
        [
          at(40, 700, "SAMPLE MART"),
          "BT /F0 30 Tf 0.7 0.7 -0.7 0.7 100 600 Tm (DUPLICATE) Tj ET",
          "BT /F0 9 Tf 0 1 -1 0 300 660 Tm (SIDEWAYS) Tj ET",
        ].join("\n"),
      ]),
    );
    expect(rows.map((row) => row.trim())).toEqual(["SAMPLE MART"]);
  });

  it("bounds a line however far off the file puts its text", async () => {
    const content = Array.from({ length: 8 }, (_, i) =>
      [
        at(40, 700 - i * 20, "LEFT"),
        at(1500000000, 700 - i * 20, "FAR"),
        endingAt(1900000000, 700 - i * 20, "1.00"),
      ].join("\n"),
    ).join("\n");
    const rows = await read(
      makePdf([content], "/MediaBox [0 0 2000000000 842]"),
    );
    expect(rows).toHaveLength(8);
    for (const row of rows) {
      expect(row.trimStart().startsWith("LEFT")).toBe(true);
      expect(row.length).toBeLessThan(1020);
    }
  });

  it("refuses more than 200,000 text items", async () => {
    const content = Array.from(
      { length: 200_001 },
      (_, i) => `1 0 0 1 40 ${i % 2 ? 100 : 200} Tm(a)Tj`,
    ).join("\n");
    expect(
      await readPdf(makePdf([`BT /F0 9 Tf\n${content}\nET`]), null),
    ).toEqual({ ok: false, reason: "too_large" });
  });

  it("refuses more than 5,000,000 characters, read or laid out", async () => {
    const tooLarge = { ok: false, reason: "too_large" };
    // The page is wide enough to hold it: pdf.js drops what is off the page.
    const long = makePdf(
      [at(40, 700, "a".repeat(5_000_001))],
      "/MediaBox [0 0 40000000 842]",
    );
    expect(await readPdf(long, null)).toEqual(tooLarge);
    // Short items, each padded out to the last column.
    const rows = Array.from({ length: 5001 }, (_, i) =>
      at(1000000, i * 10, "a"),
    ).join("\n");
    expect(
      await readPdf(makePdf([rows], "/MediaBox [0 0 2000000 60000]"), null),
    ).toEqual(tooLarge);
  });
});

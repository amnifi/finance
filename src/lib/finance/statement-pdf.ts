/**
 * A bank's PDF statement to lines of text, with the columns still apart:
 * whether an amount is a debit, a credit or the balance is only where it sits.
 * Runs in the worker as well as in Next.js, and the bytes stay in memory.
 */

import { getDocumentProxy } from "unpdf";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 100;

/** Items whose baselines are this close, in points, are one line. */
const BASELINE_SLACK = 2;
/**
 * The scale: one character for every 3 points of x. It is narrower than a
 * digit of small statement print (about 4 points), so text rarely runs past
 * the column that follows it, and amounts keep their own columns.
 */
const POINTS_PER_CHAR = 3;
/** Gaps as a share of the text height: a space, and a new column. */
const WORD_GAP = 0.15;
const COLUMN_GAP = 0.6;

export type PdfLine = { page: number; text: string };

export type PdfRead =
  | { ok: true; lines: PdfLine[] }
  | {
      ok: false;
      reason:
        | "password_needed"
        | "password_wrong"
        | "no_text"
        | "too_large"
        | "unreadable";
    };

type Item = {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

function renderLine(items: Item[]): string {
  let text = "";
  let end = 0;
  for (const item of [...items].sort((a, b) => a.x - b.x)) {
    const gap = item.x - end;
    const column = Math.round(item.x / POINTS_PER_CHAR);
    if (!text) text = " ".repeat(Math.max(0, column));
    else if (gap > item.height * COLUMN_GAP)
      text = text.padEnd(Math.max(text.length + 2, column));
    else if (gap > item.height * WORD_GAP) text += " ";
    text += item.str;
    end = item.x + item.width;
  }
  return text.trimEnd();
}

/** One page's items as lines, top to bottom; `y` grows downwards. */
function toLines(items: Item[]): string[] {
  const rows: Item[][] = [];
  for (const item of [...items].sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    if (row && item.y - row[0].y <= BASELINE_SLACK) row.push(item);
    else rows.push([item]);
  }
  return rows.map(renderLine);
}

function failure(error: unknown): PdfRead {
  if (error instanceof Error && error.name === "PasswordException") {
    // pdf.js: code 1 asks for a password, 2 refuses the one given.
    const wrong = "code" in error && error.code === 2;
    return { ok: false, reason: wrong ? "password_wrong" : "password_needed" };
  }
  return { ok: false, reason: "unreadable" };
}

export async function readPdf(
  bytes: Uint8Array,
  password: string | null,
): Promise<PdfRead> {
  if (bytes.byteLength > MAX_BYTES) return { ok: false, reason: "too_large" };

  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
  try {
    // A copy, because pdf.js takes ownership of the buffer it is given. It has
    // no eval to turn off, and verbosity 0 keeps its warnings out of the log.
    pdf = await getDocumentProxy(new Uint8Array(bytes), {
      password: password ?? undefined,
      verbosity: 0,
    });
    if (pdf.numPages > MAX_PAGES) return { ok: false, reason: "too_large" };

    const lines: PdfLine[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      // The viewport turns a rotated page the way it is read.
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: Item[] = [];
      for (const item of content.items) {
        if (!("str" in item) || !item.str.trim()) continue;
        const [x, y] = viewport.convertToViewportPoint(
          item.transform[4],
          item.transform[5],
        );
        const { str, width, height } = item;
        items.push({ str, x, y, width, height });
      }
      for (const text of toLines(items)) lines.push({ page: number, text });
    }
    return lines.length
      ? { ok: true, lines }
      : { ok: false, reason: "no_text" };
  } catch (error) {
    return failure(error);
  } finally {
    await pdf?.loadingTask.destroy();
  }
}

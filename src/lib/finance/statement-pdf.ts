/**
 * A bank's PDF statement to lines of text, with the columns still apart:
 * whether an amount is a debit, a credit or the balance is only where it sits.
 * Runs in the worker as well as in Next.js, and the bytes stay in memory.
 */

import { getDocumentProxy } from "unpdf";

export const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_PAGES = 100;
/** Caps on what one file may make us hold: far beyond any real statement. */
const MAX_ITEMS = 200_000;
const MAX_CHARS = 5_000_000;

/** Items whose baselines are this close, in points, are one line. */
const BASELINE_SLACK = 2;
/**
 * The scale: one character for every 3 points of x. Print of 8 or 9 points
 * averages 4 points or more a character, so text ends before the column after
 * it. Only very small or very narrow print can run past; the next piece then
 * keeps two spaces and sits further right than its column.
 */
const POINTS_PER_CHAR = 3;
/** The file controls x, so a line is padded no further than this. */
const MAX_COLUMN = 1000;
/**
 * Gaps as a share of the text height: a space, and a new column. A space in
 * Courier is 0.6, so a column starts a little above that.
 */
const WORD_GAP = 0.15;
const COLUMN_GAP = 0.7;
/** Pieces of one number are closer than any font's space. */
const NUMBER_GAP = 0.2;
/**
 * As good as no distance at all: digits this close are one number, and the
 * same text this close to itself was drawn twice to look bold.
 */
const TOUCHING = 0.05;
/** How far text may slope and still be read; more is a watermark. */
const MAX_SLANT = 0.1;

/**
 * `1,23,456.00`, `-250.00`, `250.00-`, `2,000.00 Cr` or `(Dr)`, standing
 * alone between spaces.
 */
const AMOUNTS =
  /(?<=^| )[+-]?(?:\d{1,3}(?:,\d{2,3})+|\d+)\.\d{2}(?:-| ?(?:\((?:Cr|Dr)\)|(?:Cr|Dr)\.?))?(?= |$)/gi;

export type PdfLine = { page: number; text: string; items?: PdfItem[] };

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

export type PdfItem = {
  font: string;
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Text to put on a line, and the character column it belongs at. */
type Segment = { str: string; column: number };

/**
 * What goes between two pieces of one run, or null if they are not one.
 * `spaced` says a blank was drawn between them. It sees only the run's last
 * characters: looking through a long run for every piece would take the
 * square of its length.
 */
function joiner(
  tail: string,
  next: PdfItem,
  gap: number,
  spaced: boolean,
): string | null {
  const size = next.height;
  if (gap > size * COLUMN_GAP) return null;
  if (/^(?:\((?:cr|dr)\)|(?:cr|dr)\.?)$/i.test(next.str) && /\d$/.test(tail))
    return " ";
  // One number in two pieces: nothing visible between them. Two digits must
  // also not overlap, or separate numbers would run into one.
  const oneNumber =
    !spaced &&
    gap <= size * NUMBER_GAP &&
    ((/\d$/.test(tail) && /^[.,]\d/.test(next.str)) ||
      (/(?:\d[.,]|(?:^| )[+-])$/.test(tail) && /^\d/.test(next.str)) ||
      (Math.abs(gap) <= size * TOUCHING &&
        /\d$/.test(tail) &&
        /^\d/.test(next.str)));
  if (oneNumber) return "";
  // A number is placed by its own position, never glued to the text before.
  if (/^[+-]?\d/.test(next.str)) return null;
  return spaced || gap > size * WORD_GAP ? " " : "";
}

/**
 * A run of text to its segments. Amounts at its end are placed by their right
 * edge, as statements align them, so one column ends at one character however
 * long the amount or close the text before it. pdf.js often hands over text
 * and amount as one run, whose inner edges are then estimated from its width.
 */
function segments(run: { str: string; x: number; right: number }): Segment[] {
  const { str, x, right } = run;
  const found: Segment[] = [];
  const matches = [...str.matchAll(AMOUNTS)];
  let end = str.length;
  for (let i = matches.length - 1; i >= 0; i--) {
    const [amount] = matches[i];
    const start = matches[i].index;
    if (start + amount.length !== end) break;
    const edge = x + ((right - x) * end) / str.length;
    found.push({
      str: amount,
      column: Math.round(edge / POINTS_PER_CHAR) - amount.length,
    });
    end = start;
    while (str[end - 1] === " ") end--;
  }
  if (end > 0) {
    found.push({
      str: str.slice(0, end),
      column: Math.round(x / POINTS_PER_CHAR),
    });
  }
  return found.reverse();
}

function renderLine(items: PdfItem[]): string {
  const runs: { str: string; tail: string; x: number; right: number }[] = [];
  let spaced = false;
  let previous: PdfItem | undefined;
  for (const item of [...items].sort((a, b) => a.x - b.x)) {
    if (!item.str.trim()) {
      spaced = true;
      continue;
    }
    // Fake bold: read it once.
    const near = item.height * TOUCHING;
    if (
      previous?.str === item.str &&
      Math.abs(item.x - previous.x) < near &&
      Math.abs(item.y - previous.y) < near
    )
      continue;
    previous = item;
    const run = runs.at(-1);
    const join = run
      ? joiner(run.tail, item, item.x - run.right, spaced)
      : null;
    spaced = false;
    if (run && join !== null) {
      run.str += join + item.str;
      run.tail = (run.tail + join + item.str).slice(-3);
      run.right = item.x + item.width;
    } else {
      const { str, x, width } = item;
      runs.push({ str, tail: str.slice(-3), x, right: x + width });
    }
  }

  let text = "";
  for (const { str, column } of runs.flatMap(segments)) {
    const at = Math.min(MAX_COLUMN, Math.max(0, column || 0));
    text = text ? text.padEnd(Math.max(text.length + 2, at)) : " ".repeat(at);
    text += str;
  }
  return text.trimEnd();
}

/** One page's items in rows, top to bottom; `y` grows downwards. */
function toRows(items: PdfItem[]): PdfItem[][] {
  const rows: PdfItem[][] = [];
  for (const item of [...items].sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    if (row && item.y - row[0].y <= BASELINE_SLACK) row.push(item);
    else rows.push([item]);
  }
  return rows;
}

const finite = (value: number) => (Number.isFinite(value) ? value : 0);

/** What pdf.js refused a file for. */
export function pdfFailure(error: unknown): Extract<PdfRead, { ok: false }> {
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
      // Needed to distinguish custom digit fonts from invisible search text.
      fontExtraProperties: true,
    });
    if (pdf.numPages > MAX_PAGES) return { ok: false, reason: "too_large" };

    const lines: PdfLine[] = [];
    let itemCount = 0;
    let readChars = 0;
    let lineChars = 0;
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      // The viewport turns a rotated page the way it is read.
      const viewport = page.getViewport({ scale: 1 });
      const [a, b, c, d] = viewport.transform;
      const items: PdfItem[] = [];
      // Streamed, so the caps stop the reading rather than judge it after.
      const reader = page.streamTextContent().getReader();
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const content: Awaited<ReturnType<typeof page.getTextContent>> =
          chunk.value;
        for (const item of content.items) {
          if (!("str" in item)) continue;
          itemCount++;
          readChars += item.str.length;
          if (itemCount > MAX_ITEMS || readChars > MAX_CHARS) {
            await reader.cancel(new Error("Too much text"));
            return { ok: false, reason: "too_large" };
          }
          const [tx, ty, , , e, f] = item.transform;
          // The text's direction as seen on the page.
          const dx = a * tx + c * ty;
          const dy = b * tx + d * ty;
          if (!(dx > 0 && Math.abs(dy) <= dx * MAX_SLANT)) continue;
          const [x, y] = viewport.convertToViewportPoint(e, f);
          items.push({
            str: item.str,
            font: item.fontName,
            x: finite(x),
            y: finite(y),
            width: finite(item.width),
            height: finite(item.height),
          });
        }
      }
      // Resolve embedded font names only on pages with a layered card table.
      // Keep the original runs for spatial validation, never in the AI prompt.
      const layered =
        items.some((i) => /transaction details/i.test(i.str)) &&
        items.some((i) => /SerNo/i.test(i.str));
      if (layered) {
        await page.getOperatorList();
        for (const item of items) {
          const font = page.commonObjs.has(item.font)
            ? page.commonObjs.get(item.font)
            : null;
          item.font = font?.name ?? "";
        }
      }
      for (const row of toRows(items)) {
        const text = renderLine(row);
        // A row of nothing but blanks.
        if (!text) continue;
        lineChars += text.length;
        if (lineChars > MAX_CHARS) return { ok: false, reason: "too_large" };
        lines.push({ page: number, text, ...(layered && { items: row }) });
      }
    }
    return lines.length
      ? { ok: true, lines }
      : { ok: false, reason: "no_text" };
  } catch (error) {
    return pdfFailure(error);
  } finally {
    await pdf?.loadingTask.destroy();
  }
}

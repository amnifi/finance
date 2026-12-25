/**
 * One page of a statement's PDF as a picture, drawn in memory. Kept apart from
 * `statement-pdf.ts` so the worker never loads the canvas.
 */

import { getDocumentProxy, renderPageAsImage } from "unpdf";
import {
  MAX_BYTES,
  MAX_PAGES,
  type PdfRead,
  pdfFailure,
} from "./statement-pdf";

/** Wide enough to read small print when zoomed on a phone. */
const WIDTH = 1400;
/** An A4 page at that width is 2.8 million. */
const MAX_PIXELS = 4_000_000;
/** The page and what pdf.js draws aside for transparency, all at once. */
const MAX_CANVAS_PIXELS = 4 * MAX_PIXELS;

type Refusal =
  | Exclude<Extract<PdfRead, { ok: false }>["reason"], "no_text">
  | "no_page";

export async function renderPdfPage(
  bytes: Uint8Array,
  password: string | null,
  page: number,
): Promise<
  { ok: true; png: Uint8Array; pages: number } | { ok: false; reason: Refusal }
> {
  if (bytes.byteLength > MAX_BYTES) return { ok: false, reason: "too_large" };
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
  try {
    // A copy, because pdf.js takes ownership of the buffer it is given.
    pdf = await getDocumentProxy(new Uint8Array(bytes), {
      password: password ?? undefined,
      verbosity: 0,
    });
    const pages = pdf.numPages;
    if (pages > MAX_PAGES) return { ok: false, reason: "too_large" };
    if (!Number.isInteger(page) || page < 1 || page > pages) {
      return { ok: false, reason: "no_page" };
    }
    const { width, height } = (await pdf.getPage(page)).getViewport({
      scale: 1,
    });
    // The file sets the page's size, so a very long one is drawn narrower.
    const scale = Math.min(
      WIDTH / width,
      Math.sqrt(MAX_PIXELS / (width * height)),
    );
    const png = await renderPageAsImage(pdf, page, {
      canvasImport: () => import("@napi-rs/canvas"),
      scale,
      maxCanvasPixels: MAX_CANVAS_PIXELS,
    });
    return { ok: true, png, pages };
  } catch (error) {
    const { reason } = pdfFailure(error);
    return { ok: false, reason: reason === "no_text" ? "unreadable" : reason };
  } finally {
    await pdf?.loadingTask.destroy();
  }
}

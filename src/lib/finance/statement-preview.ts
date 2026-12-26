/**
 * The pages of a statement as its bank printed them, for its owner. Each is
 * fetched from Gmail and drawn again when asked for: neither the file nor the
 * picture is kept, and the statement itself is never changed.
 *
 * Nothing here logs a caught error or passes one on: it could quote the file.
 */

import { and, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/lib/db";
import { financeStatements } from "@/lib/db/schema/finance";
import {
  filePassword,
  gmailProblem,
  pdfProblem,
  statementFile,
} from "./statement-file";
import { renderPdfPage } from "./statement-render";

/** Each holds a whole file and a page's pixels. */
const AT_ONCE = 2;
const WAITING_MAX = 6;

let running = 0;
const waiting: (() => void)[] = [];

/** Runs `task` when there is room; null when too many wait already. */
async function inTurn<T>(task: () => Promise<T>): Promise<T | null> {
  if (running >= AT_ONCE) {
    if (waiting.length >= WAITING_MAX) return null;
    // Whoever finishes hands its place over, so `running` stays as it is.
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    running++;
  }
  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

export type StatementPage =
  | { ok: true; png: Uint8Array; pages: number }
  | { ok: false; status: 404 | 409 | 429 | 502; error: string };

const refuse = (
  status: Extract<StatementPage, { ok: false }>["status"],
  error: string,
): StatementPage => ({ ok: false, status, error });

/** `page` counts from 1. */
export async function statementPage(
  ownerId: string,
  statementId: string,
  page: number,
): Promise<StatementPage> {
  const [statement] = await db
    .select()
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.id, statementId),
        eq(financeStatements.userId, ownerId),
        ne(financeStatements.status, "duplicate"),
        isNull(financeStatements.deletedAt),
      ),
    );
  if (!statement) return refuse(404, "This statement wasn't found.");

  const drawn = await inTurn(async () => {
    try {
      const file = await statementFile(statement);
      if (!file.ok) return refuse(409, file.problem[1]);
      const picture = await renderPdfPage(
        file.bytes,
        await filePassword(file.source),
        page,
      );
      if (picture.ok) return picture;
      return picture.reason === "no_page"
        ? refuse(404, "This PDF has no such page.")
        : refuse(409, pdfProblem(picture.reason, file.source)[1]);
    } catch (error) {
      const known = gmailProblem(error);
      return known
        ? refuse(409, known)
        : refuse(502, "The PDF couldn't be loaded. Try again.");
    }
  });
  return (
    drawn ??
    refuse(429, "Too many pages are being opened. Try again in a moment.")
  );
}

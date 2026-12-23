import { and, desc, eq, ne } from "drizzle-orm";
import { cache } from "react";
import { db } from "@/lib/db";
import {
  financeEmailImports,
  financeMailboxes,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  currentCycle,
  cycleReport,
  loadCardDues,
  loadCategoryNodes,
  loadCycles,
  pendingSalary,
} from "@/lib/finance/analytics";
import { loadFinance } from "@/lib/finance/queries";

/*
 * The overview streams in sections that each load what they need, and
 * several need the same reads. Each loader is cached for the request, so a
 * read shared by two sections runs once.
 */

export const financeFor = cache(loadFinance);
export const cyclesFor = cache(loadCycles);
export const nodesFor = cache(loadCategoryNodes);

export const cardDuesFor = cache(async (ownerId: string, on: string) => {
  const data = await financeFor(ownerId);
  return loadCardDues(ownerId, data.accounts, on);
});

/** The cycle running now with its report, and a salary waiting to start one. */
export const cycleStateFor = cache(async (ownerId: string) => {
  const now = new Date();
  const [cycles, nodes] = await Promise.all([
    cyclesFor(ownerId),
    nodesFor(ownerId),
  ]);
  const cycle = currentCycle(cycles, now);
  const [report, salary] = await Promise.all([
    cycle ? cycleReport(ownerId, cycles, cycle, nodes, now) : null,
    pendingSalary(ownerId, cycles, nodes, now),
  ]);
  return { now, nodes, report, salary };
});

/**
 * The latest transactions for the overview, each with the email it was
 * imported from (when it came from Gmail) so the row can carry a source
 * stamp. Manual rows have no `email`.
 */
export const latestTransactionsFor = cache(
  async (ownerId: string, limit = 8) => {
    const t = financeTransactions;
    const rows = await db
      .select({
        id: t.id,
        occurredAt: t.occurredAt,
        description: t.description,
        counterparty: t.counterparty,
        direction: t.direction,
        amount: t.amount,
        currency: t.currency,
        accountId: t.accountId,
        categoryId: t.categoryId,
        status: t.status,
        emailImportId: t.emailImportId,
        receivedAt: financeEmailImports.receivedAt,
        fromAddress: financeEmailImports.fromAddress,
        subject: financeEmailImports.subject,
        mailbox: financeMailboxes.email,
      })
      .from(t)
      .leftJoin(
        financeEmailImports,
        eq(financeEmailImports.id, t.emailImportId),
      )
      .leftJoin(
        financeMailboxes,
        eq(financeMailboxes.id, financeEmailImports.mailboxId),
      )
      .where(
        and(
          eq(t.userId, ownerId),
          eq(t.type, "transaction"),
          ne(t.status, "ignored"),
        ),
      )
      .orderBy(desc(t.occurredAt), desc(t.id))
      .limit(limit);
    return rows.map(
      ({ receivedAt, fromAddress, subject, mailbox, ...row }) => ({
        ...row,
        email:
          row.emailImportId && receivedAt
            ? { receivedAt, fromAddress, subject, mailbox }
            : null,
      }),
    );
  },
);

export type OverviewTransaction = Awaited<
  ReturnType<typeof latestTransactionsFor>
>[number];

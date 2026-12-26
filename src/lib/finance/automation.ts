import { and, count, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  financeEmailImports as mail,
  financeTransactions as tx,
} from "@/lib/db/schema/finance";
import { listFailedMail, listMailQueries } from "./mail-queries";
import { mailSyncSummary } from "./mail-sync-log";

import {
  getReconciliationSummary,
  listStatementSources,
} from "./statement-queries";

export async function importMessages(ownerId: string, ids: string[]) {
  if (!ids.length) return [];
  return db
    .select({
      id: tx.id,
      mailboxId: mail.mailboxId,
      messageId: mail.gmailMessageId,
    })
    .from(tx)
    .innerJoin(mail, eq(tx.emailImportId, mail.id))
    .where(
      and(
        eq(tx.userId, ownerId),
        eq(mail.userId, ownerId),
        eq(tx.source, "gmail"),
        inArray(tx.id, ids),
      ),
    );
}

export async function importCounts(ownerId: string) {
  const [totals, failed, rules] = await Promise.all([
    db
      .select({ status: tx.status, total: count() })
      .from(tx)
      .where(and(eq(tx.userId, ownerId), eq(tx.source, "gmail")))
      .groupBy(tx.status),
    listFailedMail(ownerId),
    listMailQueries(ownerId),
  ]);
  return {
    review: totals.find((t) => t.status === "needs_review")?.total ?? 0,
    confirmed: totals.find((t) => t.status === "confirmed")?.total ?? 0,
    failed: failed.length,
    activeRules: rules.filter((r) => r.autoImport).length,
    rules: rules.length,
  };
}

export async function automationSummary(ownerId: string) {
  const [imports, activity, statements, sources] = await Promise.all([
    importCounts(ownerId),
    mailSyncSummary(ownerId),
    getReconciliationSummary(ownerId),
    listStatementSources(ownerId),
  ]);
  return {
    imports: { ...imports, automaticallyImportedLast30Days: activity.imported },
    statements: {
      ...statements,
      ruleErrors: sources.flatMap((s) =>
        s.enabled && s.lastError
          ? [{ id: s.id, name: s.name, error: s.lastError }]
          : [],
      ),
      activeRules: sources.filter((s) => s.enabled).length,
      rules: sources.length,
    },
  };
}

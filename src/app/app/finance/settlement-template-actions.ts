"use server";

import { and, eq, inArray } from "drizzle-orm";
import type { ActionResult } from "@/lib/actions";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { db } from "@/lib/db";
import {
  financeAccounts,
  financeRecurringBills,
  financeSettlementItems,
  financeSettlements,
  financeSettlementTemplateItems,
  financeSettlementTemplates,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { audit, authorize, done } from "@/lib/finance/action-context";
import { billCards, startingBillAmounts } from "@/lib/finance/cards";
import {
  loadSettlement,
  loadTemplate,
  paidLineView,
} from "@/lib/finance/queries";
import { linesToAdd, templateAmount } from "@/lib/finance/settlement-templates";
import {
  newFinanceSettlementItemId,
  newFinanceSettlementTemplateId,
  newFinanceSettlementTemplateItemId,
} from "@/lib/ids";

const NAME_MAX = 80;
const NAME_TAKEN = "You already have a template with that name.";
const TEMPLATE_GONE = "That template no longer exists.";

function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string } })?.cause;
  return (
    (error as { code?: string })?.code === "23505" || cause?.code === "23505"
  );
}

function readName(raw: string): { name: string } | { error: string } {
  const name = raw.trim();
  if (!name) return { error: "Enter a name." };
  if (name.length > NAME_MAX) {
    return { error: `Keep the name to ${NAME_MAX} characters.` };
  }
  return { name };
}

/** The month of one of the owner's cycles, to load it as the sheet does. */
async function cycleMonth(ownerId: string, settlementId: string) {
  const [row] = await db
    .select({ month: financeSettlements.month })
    .from(financeSettlements)
    .where(
      and(
        eq(financeSettlements.id, settlementId),
        eq(financeSettlements.userId, ownerId),
      ),
    );
  return row?.month ?? null;
}

/**
 * Saves a cycle's bills and budget as a template, or over one when `id` names
 * it, which also renames it. The cycle itself doesn't change.
 */
export async function saveSettlementTemplate(input: {
  settlementId: string;
  name: string;
  id?: string | null;
}): Promise<ActionResult<{ id: string }>> {
  const ctx = await authorize("finance.settlement_template.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const read = readName(input.name);
  if ("error" in read) return { ok: false, error: read.error };

  const month = await cycleMonth(ctx.ownerId, input.settlementId);
  const cycle = month ? await loadSettlement(ctx.ownerId, month) : null;
  if (!cycle) return { ok: false, error: "That cycle no longer exists." };
  if (cycle.items.length === 0) {
    return { ok: false, error: "This cycle has no lines to save yet." };
  }

  const bills = await db
    .select({
      id: financeRecurringBills.id,
      amount: financeRecurringBills.amount,
    })
    .from(financeRecurringBills)
    .where(eq(financeRecurringBills.userId, ctx.ownerId));
  const usual = new Map(bills.map((bill) => [bill.id, bill.amount]));

  const templateId = input.id ?? newFinanceSettlementTemplateId();
  try {
    const found = await db.transaction(async (tx) => {
      if (input.id) {
        const updated = await tx
          .update(financeSettlementTemplates)
          .set({ name: read.name, updatedAt: new Date() })
          .where(
            and(
              eq(financeSettlementTemplates.id, input.id),
              eq(financeSettlementTemplates.userId, ctx.ownerId),
            ),
          )
          .returning({ id: financeSettlementTemplates.id });
        if (updated.length === 0) return false;
        await tx
          .delete(financeSettlementTemplateItems)
          .where(eq(financeSettlementTemplateItems.templateId, input.id));
      } else {
        await tx.insert(financeSettlementTemplates).values({
          id: templateId,
          userId: ctx.ownerId,
          name: read.name,
        });
      }
      await tx.insert(financeSettlementTemplateItems).values(
        cycle.items.map(({ item }, position) => ({
          id: newFinanceSettlementTemplateItemId(),
          templateId,
          userId: ctx.ownerId,
          recurringBillId: item.recurringBillId,
          section: item.section,
          name: item.name,
          type: item.type,
          accountId: item.accountId,
          targetAccountId: item.targetAccountId,
          categoryId: item.categoryId,
          amount: templateAmount(item, usual),
          notes: item.notes,
          recordTransaction: item.recordTransaction,
          countInTotal: item.countInTotal,
          sendLater: item.sendLater,
          position,
        })),
      );
      return true;
    });
    if (!found) return { ok: false, error: TEMPLATE_GONE };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: NAME_TAKEN };
    throw error;
  }

  await audit(
    ctx.user.id,
    ctx.ownerId,
    input.id
      ? "finance.settlement_template.updated"
      : "finance.settlement_template.created",
    "finance_settlement_template",
    templateId,
  );
  done();
  return { ok: true, data: { id: templateId } };
}

export async function renameSettlementTemplate(
  id: string,
  rawName: string,
): Promise<ActionResult> {
  const ctx = await authorize("finance.settlement_template.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const read = readName(rawName);
  if ("error" in read) return { ok: false, error: read.error };

  try {
    const updated = await db
      .update(financeSettlementTemplates)
      .set({ name: read.name, updatedAt: new Date() })
      .where(
        and(
          eq(financeSettlementTemplates.id, id),
          eq(financeSettlementTemplates.userId, ctx.ownerId),
        ),
      )
      .returning({ id: financeSettlementTemplates.id });
    if (updated.length === 0) return { ok: false, error: TEMPLATE_GONE };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: NAME_TAKEN };
    throw error;
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.settlement_template.updated",
    "finance_settlement_template",
    id,
  );
  return done();
}

/** Cycles already started or filled from it keep their lines. */
export async function deleteSettlementTemplate(
  id: string,
): Promise<ActionResult> {
  const ctx = await authorize("finance.settlement_template.delete");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const deleted = await db
    .delete(financeSettlementTemplates)
    .where(
      and(
        eq(financeSettlementTemplates.id, id),
        eq(financeSettlementTemplates.userId, ctx.ownerId),
      ),
    )
    .returning({ id: financeSettlementTemplates.id });
  if (deleted.length === 0) return { ok: false, error: TEMPLATE_GONE };
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.settlement_template.deleted",
    "finance_settlement_template",
    id,
  );
  return done();
}

/**
 * Fills a started cycle from a template, as `linesToAdd` decides. `replace`
 * first clears every line not yet paid or ticked done, in both sections, so
 * the cycle ends up as the template plus what is already settled. Paid lines
 * always stay. A blank card bill starts at what the card still owes, less what
 * the cycle's pending lines already plan to pay it.
 *
 * Locking the cycle makes two applies run one after the other, and locking its
 * lines makes a payment landing now finish first, so the lines are read where
 * they are locked and nothing paid is removed or added again.
 */
export async function applySettlementTemplate(input: {
  settlementId: string;
  templateId: string;
  replace?: boolean;
}): Promise<ActionResult<{ added: number; removed: number }>> {
  const ctx = await authorize("finance.settlement_template.apply");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const template = await loadTemplate(ctx.ownerId, input.templateId);
  if (!template) return { ok: false, error: TEMPLATE_GONE };

  let outcome: { added: number; removed: number } | null;
  try {
    outcome = await db.transaction(async (tx) => {
      const [cycle] = await tx
        .select({ id: financeSettlements.id })
        .from(financeSettlements)
        .where(
          and(
            eq(financeSettlements.id, input.settlementId),
            eq(financeSettlements.userId, ctx.ownerId),
          ),
        )
        .for("update");
      if (!cycle) return null;

      const rows = await tx
        .select({
          item: financeSettlementItems,
          transaction: financeTransactions,
        })
        .from(financeSettlementItems)
        .leftJoin(
          financeTransactions,
          eq(financeTransactions.id, financeSettlementItems.transactionId),
        )
        .where(
          and(
            eq(financeSettlementItems.settlementId, cycle.id),
            eq(financeSettlementItems.userId, ctx.ownerId),
          ),
        )
        .for("update", { of: financeSettlementItems });

      const lines = rows.map(({ item, transaction }) =>
        paidLineView(item, transaction),
      );
      const settled = (line: (typeof lines)[number]) =>
        Boolean(line.transactionId || line.doneAt);
      const kept = input.replace ? lines.filter(settled) : lines;
      const removable = input.replace ? lines.filter((l) => !settled(l)) : [];
      const cards = await tx
        .select({
          id: financeAccounts.id,
          type: financeAccounts.type,
          balance: financeAccounts.balance,
          limitGroupId: financeAccounts.limitGroupId,
          dueDay: financeAccounts.dueDay,
        })
        .from(financeAccounts)
        .where(
          and(
            eq(financeAccounts.userId, ctx.ownerId),
            eq(financeAccounts.type, "credit_card"),
          ),
        );
      const added = linesToAdd(template.items, kept, billCards(cards));

      // A paid line has left the card's balance already, so only pending ones
      // count against what it owes.
      const pending = kept.filter((line) => !settled(line));
      const amounts = startingBillAmounts(
        [...pending, ...added],
        cards,
        billCards(cards),
      ).slice(pending.length);
      const position = Math.max(-1, ...kept.map((line) => line.position)) + 1;

      if (removable.length > 0) {
        await tx.delete(financeSettlementItems).where(
          inArray(
            financeSettlementItems.id,
            removable.map((line) => line.id),
          ),
        );
      }
      if (added.length > 0) {
        await tx.insert(financeSettlementItems).values(
          added.map(({ id: _, templateId: __, ...line }, index) => ({
            ...line,
            amount: amounts[index] ?? null,
            id: newFinanceSettlementItemId(),
            settlementId: cycle.id,
            userId: ctx.ownerId,
            position: position + index,
          })),
        );
      }
      return { added: added.length, removed: removable.length };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        error: "This cycle changed while applying. Try again.",
      };
    }
    throw error;
  }
  if (!outcome) return { ok: false, error: "That cycle no longer exists." };

  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.settlement_template.applied",
    "finance_settlement",
    input.settlementId,
  );
  done();
  return { ok: true, data: outcome };
}

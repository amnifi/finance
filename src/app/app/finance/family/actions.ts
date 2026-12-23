"use server";

import { revalidatePath } from "next/cache";
import { type ActionResult, requireUser } from "@/lib/actions";
import {
  approveSpend,
  type DuplicateChoice,
  editPendingSpend,
  rejectSpend,
  submitSpend,
  withdrawPendingSpend,
} from "@/lib/family/spend-service";

/**
 * The Family route's actions: thin, because the rules live in
 * `lib/family/spend-service.ts`, which re-checks the Finance app, the
 * caller's family and the grant on every call. Each one acts as the signed-in
 * person; which book is on screen never chooses whose ledger is touched.
 */

function refresh(result: { ok: boolean }) {
  if (result.ok) revalidatePath("/app/finance", "layout");
}

/** Rupees as typed into the form; anything unreadable is NaN and refused. */
function rupees(value: FormDataEntryValue | null): number {
  const text = typeof value === "string" ? value.replace(/,/g, "").trim() : "";
  return text ? Number(text) : Number.NaN;
}

const text = (formData: FormData, key: string) =>
  String(formData.get(key) ?? "");

/** Submits a spend on another member's account for its owner to approve. */
export async function submitFamilySpend(
  formData: FormData,
): Promise<ActionResult> {
  const caller = await requireUser();
  const result = await submitSpend(caller, {
    accountId: text(formData, "accountId"),
    amount: rupees(formData.get("amount")),
    date: text(formData, "date"),
    description: text(formData, "description"),
  });
  refresh(result);
  return result.ok ? { ok: true } : result;
}

export async function editFamilySpend(
  id: string,
  formData: FormData,
): Promise<ActionResult> {
  const caller = await requireUser();
  const result = await editPendingSpend(caller, id, {
    amount: rupees(formData.get("amount")),
    date: text(formData, "date"),
    description: text(formData, "description"),
  });
  refresh(result);
  return result;
}

export async function withdrawFamilySpend(id: string): Promise<ActionResult> {
  const caller = await requireUser();
  const result = await withdrawPendingSpend(caller, id);
  refresh(result);
  return result;
}

/** Approves a spend on the caller's own account, with an optional category
 * from the caller's own catalog. `version` is what the caller reviewed.
 * `duplicate` answers a spend that looks already recorded: approve it anyway,
 * or link it to the existing entry instead of posting it again. */
export async function approveFamilySpend(
  id: string,
  version: string,
  categoryId: string | null,
  duplicate?: DuplicateChoice,
): Promise<ActionResult> {
  const caller = await requireUser();
  const result = await approveSpend(caller, id, version, {
    ...(categoryId ? { categoryId } : {}),
    ...(duplicate ? { duplicate } : {}),
  });
  refresh(result);
  return result;
}

export async function rejectFamilySpend(id: string): Promise<ActionResult> {
  const caller = await requireUser();
  const result = await rejectSpend(caller, id);
  refresh(result);
  return result;
}

"use client";

import {
  Check,
  Link2,
  LoaderCircle,
  TriangleAlert,
  Undo2,
  X,
} from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import type { DuplicateChoice, PendingSpend } from "@/lib/family/spend-service";
import type { CategoryLike } from "@/lib/finance/categories";
import { formatMoney } from "@/lib/finance/model";
import { CategorySelect } from "../../_components/category-select";
import {
  approveFamilySpend,
  rejectFamilySpend,
  withdrawFamilySpend,
} from "../actions";
import { EditFamilySpend } from "./family-spend-forms";

const rupees = (amount: number) => formatMoney(Math.round(amount * 100));

function SpendSummary({ spend, line }: { spend: PendingSpend; line: string }) {
  return (
    <div className="flex min-w-0 items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{spend.description}</p>
        <p className="text-xs text-pretty text-muted-foreground">{line}</p>
      </div>
      <p className="shrink-0 text-sm font-semibold tabular-nums">
        {rupees(spend.amount)}
      </p>
    </div>
  );
}

/**
 * Spends other members submitted on the person's accounts. Approving files
 * the spend under one of the person's own categories if they pick one, and
 * posts it to the account; rejecting removes it without posting.
 */
export function AwaitingApproval({
  spends,
  categories,
}: {
  spends: PendingSpend[];
  categories: CategoryLike[];
}) {
  return (
    <ul className="divide-y divide-border">
      {spends.map((spend) => (
        <AwaitingRow key={spend.id} spend={spend} categories={categories} />
      ))}
    </ul>
  );
}

function AwaitingRow({
  spend,
  categories,
}: {
  spend: PendingSpend;
  categories: CategoryLike[];
}) {
  const [categoryId, setCategoryId] = useState("");
  const [pending, startTransition] = useTransition();

  const duplicates = spend.possibleDuplicates ?? [];

  function approve(duplicate?: DuplicateChoice) {
    startTransition(async () => {
      const result = await approveFamilySpend(
        spend.id,
        spend.version,
        categoryId || null,
        duplicate,
      );
      toast.add(
        result.ok
          ? {
              type: "success",
              title:
                duplicate?.action === "link"
                  ? "Linked to the existing entry"
                  : "Approved and recorded",
            }
          : { type: "error", title: result.error },
      );
    });
  }

  return (
    <li className="space-y-3 py-3 first:pt-0 last:pb-0">
      <SpendSummary
        spend={spend}
        line={`${spend.submittedBy.name} · ${spend.date} · ${spend.account.name}`}
      />
      <CategorySelect
        aria-label="Category"
        placeholder="Category (optional)"
        categories={categories}
        kinds={["expense"]}
        extra={[{ value: "", label: "No category" }]}
        value={categoryId}
        onValueChange={setCategoryId}
        disabled={pending}
      />
      {duplicates.length > 0 ? (
        <section
          aria-label="Possible duplicate"
          className="space-y-2 rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs"
        >
          <p className="flex items-start gap-1.5 font-medium text-pretty">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            This may already be on your account. Approving posts it again.
          </p>
          <ul className="space-y-2">
            {duplicates.map((found) => (
              <li
                key={found.id}
                className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="min-w-0 text-pretty">
                  {found.description} · {found.date} · {rupees(found.amount)}
                  {found.status === "needs_review"
                    ? " · waiting for review (confirm it first to link)"
                    : ""}
                </span>
                {found.status === "confirmed" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      approve({ action: "link", transactionId: found.id })
                    }
                    className="min-h-11 shrink-0 gap-1.5 text-xs sm:min-h-8"
                  >
                    <Link2 />
                    Link to this entry
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">
            Linking marks that entry as {spend.submittedBy.name}&rsquo;s Family
            spend and records nothing new.
          </p>
        </section>
      ) : null}
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        <ConfirmDialog
          title="Reject this spend?"
          description={`${spend.submittedBy.name} sees it leave their list. Nothing is recorded.`}
          confirmLabel="Reject"
          tone="destructive"
          successMessage="Rejected"
          action={() => rejectFamilySpend(spend.id)}
          trigger={
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              className="min-h-11 gap-1.5 text-xs sm:min-h-8"
            >
              <X />
              Reject
            </Button>
          }
        />
        <Button
          size="sm"
          disabled={pending}
          onClick={() =>
            approve(
              duplicates.length > 0 ? { action: "approve_anyway" } : undefined,
            )
          }
          className="min-h-11 gap-1.5 text-xs sm:min-h-8"
        >
          {pending ? <LoaderCircle className="animate-spin" /> : <Check />}
          {duplicates.length > 0 ? "Approve anyway" : "Approve"}
        </Button>
      </div>
    </li>
  );
}

/** The person's own submissions that no one has decided yet. */
export function MySubmissions({ spends }: { spends: PendingSpend[] }) {
  return (
    <ul className="divide-y divide-border">
      {spends.map((spend) => (
        <li key={spend.id} className="space-y-3 py-3 first:pt-0 last:pb-0">
          <SpendSummary
            spend={spend}
            line={`Waiting for ${spend.owner.name} · ${spend.date} · ${spend.account.name}`}
          />
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <ConfirmDialog
              title="Withdraw this spend?"
              description="It is removed and never reaches their account."
              confirmLabel="Withdraw"
              tone="destructive"
              successMessage="Withdrawn"
              action={() => withdrawFamilySpend(spend.id)}
              trigger={
                <Button
                  size="sm"
                  variant="outline"
                  className="min-h-11 gap-1.5 text-xs sm:min-h-8"
                >
                  <Undo2 />
                  Withdraw
                </Button>
              }
            />
            <EditFamilySpend spend={spend} />
          </div>
        </li>
      ))}
    </ul>
  );
}

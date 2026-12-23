"use client";

import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type {
  FinanceCategory,
  FinanceInstrument,
} from "@/lib/db/schema/finance";
import type { AccountChoice } from "@/lib/finance/batch";
import type { FamilyScope } from "@/lib/finance/family-scope";
import type { BillLimits } from "./bill-uploader";
import { TransactionDialog } from "./finance-dialogs";

/** What the sheet and the dialog need to name accounts, methods and categories. */
export type TransactionLookups = {
  accounts: AccountChoice[];
  instruments: Pick<FinanceInstrument, "id" | "label" | "accountId">[];
  categories: Pick<FinanceCategory, "id" | "parentId" | "kind" | "name">[];
  billLimits: BillLimits;
  /** The owner's family and defaults; null when they are in none. */
  family: FamilyScope | null;
};

/**
 * The full form, for a transaction that needs more than the sheet holds: a
 * time, payment method, reference or bills.
 */
export function TransactionsToolbar({
  lookups,
}: {
  lookups: TransactionLookups;
}) {
  return (
    <TransactionDialog
      {...lookups}
      trigger={
        <Button size="sm" variant="outline" className="gap-1.5 text-xs">
          <Plus className="size-3.5" />
          Add with details
        </Button>
      }
    />
  );
}

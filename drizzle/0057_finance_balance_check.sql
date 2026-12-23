ALTER TABLE "finance_transactions" ADD COLUMN "balance_check" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Backfill: `recordBalanceGap` wrote reconciliation rows with a fixed
-- description, source `manual`, a plain transaction and `balance_after` set to
-- the checked balance. Mark exactly those (description and direction must
-- agree, so a hand-typed "Balance check..." credit or a Gmail row never
-- matches) and return any that were shared back to Personal. A row whose
-- description the owner has since edited is not recognisable and is left as
-- ordinary spending.
UPDATE "finance_transactions"
SET "balance_check" = true,
    "scope" = 'personal',
    "shared_family_id" = NULL
WHERE "source" = 'manual'
  AND "type" = 'transaction'
  AND "balance_after" IS NOT NULL
  AND "spent_by_user_id" IS NULL
  AND (
    ("direction" = 'debit' AND "description" = 'Balance check: spending not recorded')
    OR ("direction" = 'credit' AND "description" = 'Balance check: money not recorded')
  );

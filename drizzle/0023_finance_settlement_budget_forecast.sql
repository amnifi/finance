-- The budget becomes a forecast: a budget line names an account and an
-- amount, and is never paid. Lines paid before this keep their transaction as
-- an ordinary spend; only the link goes. Their kind becomes a plain payment
-- with no card, transfer target or category, which the budget doesn't use.
UPDATE "finance_settlement_items"
SET "transaction_id" = NULL,
	"type" = 'transaction',
	"target_account_id" = NULL,
	"category_id" = NULL,
	"updated_at" = now()
WHERE "section" = 'budget';--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD CONSTRAINT "finance_settlement_items_budget_unpaid" CHECK ("finance_settlement_items"."section" <> 'budget' or "finance_settlement_items"."transaction_id" is null);

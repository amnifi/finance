-- A settlement line can be ticked done without recording a transaction, for a
-- month entered after the fact, and can be left out of the sheet's totals.
ALTER TABLE "finance_settlement_items" DROP CONSTRAINT "finance_settlement_items_budget_unpaid";--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD COLUMN "record_transaction" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD COLUMN "count_in_total" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD COLUMN "done_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD CONSTRAINT "finance_settlement_items_done_once" CHECK ("finance_settlement_items"."transaction_id" is null or "finance_settlement_items"."done_at" is null);--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD CONSTRAINT "finance_settlement_items_budget_unpaid" CHECK ("finance_settlement_items"."section" <> 'budget' or ("finance_settlement_items"."transaction_id" is null and "finance_settlement_items"."done_at" is null));
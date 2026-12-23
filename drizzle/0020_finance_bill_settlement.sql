--> Transaction types: a bill settlement pays a credit card from another account.
CREATE TYPE "public"."finance_transaction_type" AS ENUM('transaction', 'bill_settlement');--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD COLUMN "type" "finance_transaction_type" DEFAULT 'transaction' NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD COLUMN "settled_account_id" text;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_settled_account_id_finance_accounts_id_fk" FOREIGN KEY ("settled_account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_transactions_settled_account_id_idx" ON "finance_transactions" USING btree ("settled_account_id");--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_settlement_shape" CHECK (("finance_transactions"."type" = 'bill_settlement') = ("finance_transactions"."settled_account_id" is not null));
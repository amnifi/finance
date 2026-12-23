-- A charge in another currency keeps what was printed and the rate it was converted to rupees at.
ALTER TABLE "finance_transactions" ADD COLUMN "original_amount" bigint;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD COLUMN "original_currency" text;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD COLUMN "exchange_rate" double precision;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD COLUMN "exchange_rate_date" date;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_conversion_shape" CHECK (("finance_transactions"."original_amount" is null) = ("finance_transactions"."original_currency" is null) and ("finance_transactions"."original_amount" is null) = ("finance_transactions"."exchange_rate" is null) and ("finance_transactions"."original_amount" is null) = ("finance_transactions"."exchange_rate_date" is null));
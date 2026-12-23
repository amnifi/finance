-- A settlement line priced in another currency keeps what was typed and the rate it was converted to rupees at.
ALTER TABLE "finance_settlement_items" ADD COLUMN "original_amount" bigint;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD COLUMN "original_currency" text;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD COLUMN "exchange_rate" double precision;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD COLUMN "exchange_rate_date" date;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD CONSTRAINT "finance_settlement_items_conversion_shape" CHECK (("finance_settlement_items"."original_amount" is null) = ("finance_settlement_items"."original_currency" is null) and ("finance_settlement_items"."original_amount" is null) = ("finance_settlement_items"."exchange_rate" is null) and ("finance_settlement_items"."original_amount" is null) = ("finance_settlement_items"."exchange_rate_date" is null));
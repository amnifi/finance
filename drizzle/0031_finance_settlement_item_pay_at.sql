-- The date a settlement line's payment happened, set before it is ticked.
ALTER TABLE "finance_settlement_items" ADD COLUMN "pay_at" timestamp with time zone;
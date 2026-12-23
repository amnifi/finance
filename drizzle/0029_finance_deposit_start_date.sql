-- The day a deposit was opened, so a recurring deposit's payout can be worked out from its installments.
ALTER TABLE "finance_accounts" ADD COLUMN "start_date" date;
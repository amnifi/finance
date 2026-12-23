-- A card bill marked paid by hand: the statement date it covers, so the bill
-- reads as paid without a payment row or a balance change.
ALTER TABLE "finance_accounts" ADD COLUMN "bill_marked_paid" date;

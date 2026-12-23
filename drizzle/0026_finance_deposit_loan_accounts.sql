-- Deposits hold money like a bank account; a loan, like a credit card, holds
-- what is owed.
ALTER TYPE "public"."finance_account_type" ADD VALUE 'fixed_deposit';--> statement-breakpoint
ALTER TYPE "public"."finance_account_type" ADD VALUE 'recurring_deposit';--> statement-breakpoint
ALTER TYPE "public"."finance_account_type" ADD VALUE 'loan';
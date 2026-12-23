-- A deposit's interest rate and monthly installment, and a loan's initial amount.
ALTER TABLE "finance_accounts" ADD COLUMN "interest_rate" integer;--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD COLUMN "installment" bigint;--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD COLUMN "loan_amount" bigint;--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_interest_rate" CHECK ("finance_accounts"."interest_rate" is null or "finance_accounts"."interest_rate" between 1 and 5000);--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_positive_amounts" CHECK (("finance_accounts"."installment" is null or "finance_accounts"."installment" > 0) and ("finance_accounts"."loan_amount" is null or "finance_accounts"."loan_amount" > 0));
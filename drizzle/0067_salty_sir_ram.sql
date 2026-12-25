ALTER TABLE "finance_statement_sources" ADD COLUMN "last_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "finance_statement_sources" ADD COLUMN "last_error" text;
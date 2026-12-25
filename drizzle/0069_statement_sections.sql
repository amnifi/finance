ALTER TYPE "public"."finance_statement_status" ADD VALUE 'skipped';--> statement-breakpoint
ALTER TABLE "finance_statements" DROP CONSTRAINT "finance_statements_user_message_part_key";--> statement-breakpoint
DROP INDEX "finance_statements_user_hash_key";--> statement-breakpoint
ALTER TABLE "finance_statements" ADD COLUMN "section" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_statements" ADD COLUMN "account_hint" text;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_statements_user_hash_key" ON "finance_statements" USING btree ("user_id","file_hash","section") WHERE "finance_statements"."file_hash" is not null;--> statement-breakpoint
ALTER TABLE "finance_statements" ADD CONSTRAINT "finance_statements_user_message_part_key" UNIQUE("user_id","gmail_message_id","part_id","section");
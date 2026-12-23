-- An email is imported once across every mailbox: Message-ID becomes unique per owner, enforced rather than only checked.
DROP INDEX "finance_email_imports_user_header_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "finance_email_imports_user_header_key" ON "finance_email_imports" USING btree ("user_id","message_id_header") WHERE "finance_email_imports"."message_id_header" is not null;
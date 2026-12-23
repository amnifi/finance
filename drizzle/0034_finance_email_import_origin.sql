-- Where an imported email came from, and its global Message-ID, so it is read once across every mailbox.
ALTER TABLE "finance_email_imports" ADD COLUMN "mailbox_id" text;--> statement-breakpoint
ALTER TABLE "finance_email_imports" ADD COLUMN "message_id_header" text;--> statement-breakpoint
ALTER TABLE "finance_email_imports" ADD CONSTRAINT "finance_email_imports_mailbox_id_finance_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."finance_mailboxes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_email_imports_user_header_idx" ON "finance_email_imports" USING btree ("user_id","message_id_header");
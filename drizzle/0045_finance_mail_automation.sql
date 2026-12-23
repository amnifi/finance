-- Saved mail queries that import (and optionally confirm) new mail as it
-- arrives, and each mailbox's Gmail push watch and history cursor.
ALTER TABLE "finance_mail_queries" ADD COLUMN "auto_import" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_mail_queries" ADD COLUMN "auto_confirm" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_mailboxes" ADD COLUMN "history_id" text;--> statement-breakpoint
ALTER TABLE "finance_mailboxes" ADD COLUMN "watch_expires_at" timestamp with time zone;
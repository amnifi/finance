-- The mail automation log: one row per automatic sync that read mail or
-- failed, and each mailbox's last automatic check.
CREATE TABLE "finance_mail_sync_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"mailbox_id" text,
	"mailbox_email" text NOT NULL,
	"trigger" text NOT NULL,
	"outcome" text NOT NULL,
	"imported" integer DEFAULT 0 NOT NULL,
	"confirmed" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"already_read" integer DEFAULT 0 NOT NULL,
	"queries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"transaction_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "finance_mailboxes" ADD COLUMN "last_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "finance_mail_sync_runs" ADD CONSTRAINT "finance_mail_sync_runs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_mail_sync_runs" ADD CONSTRAINT "finance_mail_sync_runs_mailbox_id_finance_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."finance_mailboxes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_mail_sync_runs_user_started_idx" ON "finance_mail_sync_runs" USING btree ("user_id","started_at");
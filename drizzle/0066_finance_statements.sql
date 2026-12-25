CREATE TYPE "public"."finance_statement_line_outcome" AS ENUM('matched', 'added', 'unclear', 'before_tracking', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."finance_statement_status" AS ENUM('reading', 'needs_password', 'needs_account', 'unreadable', 'not_balanced', 'duplicate', 'failed', 'checked');--> statement-breakpoint
ALTER TYPE "public"."finance_transaction_source" ADD VALUE 'statement';--> statement-breakpoint
CREATE TABLE "finance_secrets" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"value_encrypted" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_secrets_user_name_key" UNIQUE("user_id","name")
);
--> statement-breakpoint
CREATE TABLE "finance_statement_lines" (
	"id" text PRIMARY KEY NOT NULL,
	"statement_id" text NOT NULL,
	"user_id" text NOT NULL,
	"position" integer NOT NULL,
	"day" date NOT NULL,
	"description" text NOT NULL,
	"reference" text,
	"direction" "finance_transaction_direction" NOT NULL,
	"amount" bigint NOT NULL,
	"balance_after" bigint,
	"outcome" "finance_statement_line_outcome" NOT NULL,
	"transaction_id" text,
	CONSTRAINT "finance_statement_lines_statement_position_key" UNIQUE("statement_id","position"),
	CONSTRAINT "finance_statement_lines_amount_positive" CHECK ("finance_statement_lines"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "finance_statement_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"sender" text NOT NULL,
	"subject_words" text,
	"account_id" text,
	"secret_id" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_statements" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"source_id" text,
	"mailbox_id" text,
	"gmail_message_id" text NOT NULL,
	"part_id" text NOT NULL,
	"file_name" text NOT NULL,
	"file_hash" text,
	"received_at" timestamp with time zone NOT NULL,
	"account_id" text,
	"status" "finance_statement_status" NOT NULL,
	"error" text,
	"period_start" date,
	"period_end" date,
	"opening" bigint,
	"closing" bigint,
	"checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_statements_user_message_part_key" UNIQUE("user_id","gmail_message_id","part_id")
);
--> statement-breakpoint
ALTER TABLE "finance_secrets" ADD CONSTRAINT "finance_secrets_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_statement_lines" ADD CONSTRAINT "finance_statement_lines_statement_id_finance_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."finance_statements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_statement_lines" ADD CONSTRAINT "finance_statement_lines_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_statement_lines" ADD CONSTRAINT "finance_statement_lines_transaction_id_finance_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."finance_transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_statement_sources" ADD CONSTRAINT "finance_statement_sources_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_statement_sources" ADD CONSTRAINT "finance_statement_sources_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_statement_sources" ADD CONSTRAINT "finance_statement_sources_secret_id_finance_secrets_id_fk" FOREIGN KEY ("secret_id") REFERENCES "public"."finance_secrets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_statements" ADD CONSTRAINT "finance_statements_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_statements" ADD CONSTRAINT "finance_statements_source_id_finance_statement_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."finance_statement_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_statements" ADD CONSTRAINT "finance_statements_mailbox_id_finance_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."finance_mailboxes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_statements" ADD CONSTRAINT "finance_statements_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_statement_lines_transaction_idx" ON "finance_statement_lines" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "finance_statement_sources_user_idx" ON "finance_statement_sources" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "finance_statement_sources_secret_idx" ON "finance_statement_sources" USING btree ("secret_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_statements_user_hash_key" ON "finance_statements" USING btree ("user_id","file_hash") WHERE "finance_statements"."file_hash" is not null;--> statement-breakpoint
CREATE INDEX "finance_statements_user_received_idx" ON "finance_statements" USING btree ("user_id","received_at");
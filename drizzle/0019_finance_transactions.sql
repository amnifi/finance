--> Finance transactions, and the Gmail messages they may be imported from.
CREATE TYPE "public"."finance_email_import_status" AS ENUM('imported', 'skipped', 'failed');--> statement-breakpoint
CREATE TYPE "public"."finance_transaction_direction" AS ENUM('debit', 'credit');--> statement-breakpoint
CREATE TYPE "public"."finance_transaction_source" AS ENUM('manual', 'gmail');--> statement-breakpoint
CREATE TYPE "public"."finance_transaction_status" AS ENUM('confirmed', 'needs_review', 'ignored');--> statement-breakpoint
CREATE TABLE "finance_email_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"connection_id" text,
	"gmail_message_id" text NOT NULL,
	"gmail_thread_id" text,
	"from_address" text,
	"subject" text,
	"received_at" timestamp with time zone NOT NULL,
	"status" "finance_email_import_status" NOT NULL,
	"parser" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_transactions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text,
	"instrument_id" text,
	"category_id" text,
	"direction" "finance_transaction_direction" NOT NULL,
	"amount" bigint NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"description" text NOT NULL,
	"counterparty" text,
	"reference" text,
	"balance_after" bigint,
	"notes" text,
	"status" "finance_transaction_status" DEFAULT 'confirmed' NOT NULL,
	"source" "finance_transaction_source" DEFAULT 'manual' NOT NULL,
	"email_import_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_transactions_amount_positive" CHECK ("finance_transactions"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "finance_email_imports" ADD CONSTRAINT "finance_email_imports_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_email_imports" ADD CONSTRAINT "finance_email_imports_connection_id_google_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."google_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_instrument_id_finance_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."finance_instruments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_category_id_finance_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."finance_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_email_import_id_finance_email_imports_id_fk" FOREIGN KEY ("email_import_id") REFERENCES "public"."finance_email_imports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_email_imports_user_message_idx" ON "finance_email_imports" USING btree ("user_id","gmail_message_id");--> statement-breakpoint
CREATE INDEX "finance_email_imports_user_received_idx" ON "finance_email_imports" USING btree ("user_id","received_at");--> statement-breakpoint
CREATE INDEX "finance_transactions_user_occurred_idx" ON "finance_transactions" USING btree ("user_id","occurred_at");--> statement-breakpoint
CREATE INDEX "finance_transactions_user_status_idx" ON "finance_transactions" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "finance_transactions_account_id_idx" ON "finance_transactions" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "finance_transactions_category_id_idx" ON "finance_transactions" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "finance_transactions_email_import_id_idx" ON "finance_transactions" USING btree ("email_import_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_transactions_account_reference_idx" ON "finance_transactions" USING btree ("account_id","direction","reference") WHERE "finance_transactions"."reference" is not null;
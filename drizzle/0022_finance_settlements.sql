-- Month-end settlement: recurring bills, a checklist per month, and transfers
-- between your own accounts as a third transaction type.
CREATE TYPE "public"."finance_settlement_section" AS ENUM('bills', 'budget');--> statement-breakpoint
ALTER TYPE "public"."finance_transaction_type" ADD VALUE 'transfer';--> statement-breakpoint
CREATE TABLE "finance_recurring_bills" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"type" "finance_transaction_type" DEFAULT 'transaction' NOT NULL,
	"account_id" text,
	"target_account_id" text,
	"category_id" text,
	"amount" bigint,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_recurring_bills_amount_positive" CHECK ("finance_recurring_bills"."amount" is null or "finance_recurring_bills"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "finance_settlement_items" (
	"id" text PRIMARY KEY NOT NULL,
	"settlement_id" text NOT NULL,
	"user_id" text NOT NULL,
	"recurring_bill_id" text,
	"section" "finance_settlement_section" DEFAULT 'bills' NOT NULL,
	"name" text NOT NULL,
	"type" "finance_transaction_type" DEFAULT 'transaction' NOT NULL,
	"account_id" text,
	"target_account_id" text,
	"category_id" text,
	"amount" bigint,
	"notes" text,
	"position" integer DEFAULT 0 NOT NULL,
	"transaction_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_settlement_items_amount_positive" CHECK ("finance_settlement_items"."amount" is null or "finance_settlement_items"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "finance_settlements" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"month" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_settlements_user_month_key" UNIQUE("user_id","month")
);
--> statement-breakpoint
ALTER TABLE "finance_transactions" DROP CONSTRAINT "finance_transactions_settlement_shape";--> statement-breakpoint
ALTER TABLE "finance_recurring_bills" ADD CONSTRAINT "finance_recurring_bills_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_recurring_bills" ADD CONSTRAINT "finance_recurring_bills_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_recurring_bills" ADD CONSTRAINT "finance_recurring_bills_target_account_id_finance_accounts_id_fk" FOREIGN KEY ("target_account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_recurring_bills" ADD CONSTRAINT "finance_recurring_bills_category_id_finance_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."finance_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD CONSTRAINT "finance_settlement_items_settlement_id_finance_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."finance_settlements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD CONSTRAINT "finance_settlement_items_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD CONSTRAINT "finance_settlement_items_recurring_bill_id_finance_recurring_bills_id_fk" FOREIGN KEY ("recurring_bill_id") REFERENCES "public"."finance_recurring_bills"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD CONSTRAINT "finance_settlement_items_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD CONSTRAINT "finance_settlement_items_target_account_id_finance_accounts_id_fk" FOREIGN KEY ("target_account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD CONSTRAINT "finance_settlement_items_category_id_finance_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."finance_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD CONSTRAINT "finance_settlement_items_transaction_id_finance_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."finance_transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlements" ADD CONSTRAINT "finance_settlements_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_recurring_bills_user_idx" ON "finance_recurring_bills" USING btree ("user_id","position");--> statement-breakpoint
CREATE INDEX "finance_settlement_items_settlement_idx" ON "finance_settlement_items" USING btree ("settlement_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_settlement_items_transaction_idx" ON "finance_settlement_items" USING btree ("transaction_id") WHERE "finance_settlement_items"."transaction_id" is not null;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_settlement_shape" CHECK (("finance_transactions"."type" <> 'transaction') = ("finance_transactions"."settled_account_id" is not null));
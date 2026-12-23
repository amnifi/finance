-- Pay cycles, category budgets and the insights built on them: a settlement
-- now starts on the salary day and runs to the next one, budget lines plan a
-- category, categories say whether they are a need, merchants learn their
-- category, cards know their statement and due days, and finance alerts join
-- the notification events.
CREATE TYPE "public"."finance_subscription_decision" AS ENUM('keep', 'cancel');--> statement-breakpoint
ALTER TYPE "public"."notification_event" ADD VALUE 'finance_budget';--> statement-breakpoint
ALTER TYPE "public"."notification_event" ADD VALUE 'finance_large_spend';--> statement-breakpoint
ALTER TYPE "public"."notification_event" ADD VALUE 'finance_fee';--> statement-breakpoint
ALTER TYPE "public"."notification_event" ADD VALUE 'finance_card_due';--> statement-breakpoint
CREATE TABLE "finance_category_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"merchant_key" text NOT NULL,
	"category_id" text NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_preferences" (
	"user_id" text PRIMARY KEY NOT NULL,
	"large_spend_threshold" bigint NOT NULL,
	"budget_alert_percent" integer NOT NULL,
	"small_spend_threshold" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_subscriptions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"merchant_key" text NOT NULL,
	"label" text NOT NULL,
	"decision" "finance_subscription_decision" NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD COLUMN "statement_day" smallint;--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD COLUMN "due_day" smallint;--> statement-breakpoint
ALTER TABLE "finance_categories" ADD COLUMN "essential" boolean;--> statement-breakpoint
ALTER TABLE "finance_settlements" ADD COLUMN "period_start" date;--> statement-breakpoint
-- A month started before cycles existed ran on the calendar, so it starts on
-- its 1st. The owner can move it to the salary day it really started on.
UPDATE "finance_settlements" SET "period_start" = to_date("month" || '-01', 'YYYY-MM-DD');--> statement-breakpoint
ALTER TABLE "finance_settlements" ALTER COLUMN "period_start" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_settlements" ADD COLUMN "salary_transaction_id" text;--> statement-breakpoint
ALTER TABLE "finance_category_rules" ADD CONSTRAINT "finance_category_rules_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_category_rules" ADD CONSTRAINT "finance_category_rules_category_id_finance_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."finance_categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_preferences" ADD CONSTRAINT "finance_preferences_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_subscriptions" ADD CONSTRAINT "finance_subscriptions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_category_rules_user_key_idx" ON "finance_category_rules" USING btree ("user_id","merchant_key");--> statement-breakpoint
CREATE INDEX "finance_category_rules_category_id_idx" ON "finance_category_rules" USING btree ("category_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_subscriptions_user_key_idx" ON "finance_subscriptions" USING btree ("user_id","merchant_key");--> statement-breakpoint
ALTER TABLE "finance_settlements" ADD CONSTRAINT "finance_settlements_salary_transaction_id_finance_transactions_id_fk" FOREIGN KEY ("salary_transaction_id") REFERENCES "public"."finance_transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_settlement_items_budget_category_idx" ON "finance_settlement_items" USING btree ("settlement_id","category_id") WHERE "finance_settlement_items"."section" = 'budget' and "finance_settlement_items"."category_id" is not null;--> statement-breakpoint
ALTER TABLE "finance_settlements" ADD CONSTRAINT "finance_settlements_user_period_start_key" UNIQUE("user_id","period_start");--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_card_days" CHECK (("finance_accounts"."statement_day" is null or "finance_accounts"."statement_day" between 1 and 31) and ("finance_accounts"."due_day" is null or "finance_accounts"."due_day" between 1 and 31));
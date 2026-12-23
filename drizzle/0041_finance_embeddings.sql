-- pgvector ships in the pgvector/pgvector Postgres image both compose files use.
CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TYPE "public"."finance_embedding_source" AS ENUM('transaction', 'category', 'category_rule', 'settlement_item', 'recurring_bill', 'subscription');--> statement-breakpoint
CREATE TABLE "finance_embeddings" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"source" "finance_embedding_source" NOT NULL,
	"transaction_id" text,
	"category_id" text,
	"category_rule_id" text,
	"settlement_item_id" text,
	"recurring_bill_id" text,
	"subscription_id" text,
	"model" text NOT NULL,
	"content_hash" text NOT NULL,
	"embedding" vector NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_embeddings_one_source" CHECK (num_nonnulls("finance_embeddings"."transaction_id", "finance_embeddings"."category_id", "finance_embeddings"."category_rule_id", "finance_embeddings"."settlement_item_id", "finance_embeddings"."recurring_bill_id", "finance_embeddings"."subscription_id") = 1),
	CONSTRAINT "finance_embeddings_source_shape" CHECK (case "finance_embeddings"."source"
        when 'transaction' then "finance_embeddings"."transaction_id" is not null
        when 'category' then "finance_embeddings"."category_id" is not null
        when 'category_rule' then "finance_embeddings"."category_rule_id" is not null
        when 'settlement_item' then "finance_embeddings"."settlement_item_id" is not null
        when 'recurring_bill' then "finance_embeddings"."recurring_bill_id" is not null
        when 'subscription' then "finance_embeddings"."subscription_id" is not null
      end)
);
--> statement-breakpoint
ALTER TABLE "finance_embeddings" ADD CONSTRAINT "finance_embeddings_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_embeddings" ADD CONSTRAINT "finance_embeddings_transaction_id_finance_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."finance_transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_embeddings" ADD CONSTRAINT "finance_embeddings_category_id_finance_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."finance_categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_embeddings" ADD CONSTRAINT "finance_embeddings_category_rule_id_finance_category_rules_id_fk" FOREIGN KEY ("category_rule_id") REFERENCES "public"."finance_category_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_embeddings" ADD CONSTRAINT "finance_embeddings_settlement_item_id_finance_settlement_items_id_fk" FOREIGN KEY ("settlement_item_id") REFERENCES "public"."finance_settlement_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_embeddings" ADD CONSTRAINT "finance_embeddings_recurring_bill_id_finance_recurring_bills_id_fk" FOREIGN KEY ("recurring_bill_id") REFERENCES "public"."finance_recurring_bills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_embeddings" ADD CONSTRAINT "finance_embeddings_subscription_id_finance_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."finance_subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_embeddings_transaction_idx" ON "finance_embeddings" USING btree ("transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_embeddings_category_idx" ON "finance_embeddings" USING btree ("category_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_embeddings_category_rule_idx" ON "finance_embeddings" USING btree ("category_rule_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_embeddings_settlement_item_idx" ON "finance_embeddings" USING btree ("settlement_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_embeddings_recurring_bill_idx" ON "finance_embeddings" USING btree ("recurring_bill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_embeddings_subscription_idx" ON "finance_embeddings" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "finance_embeddings_user_model_source_idx" ON "finance_embeddings" USING btree ("user_id","model","source");
CREATE TABLE "finance_settlement_template_items" (
	"id" text PRIMARY KEY NOT NULL,
	"template_id" text NOT NULL,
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
	"record_transaction" boolean DEFAULT true NOT NULL,
	"count_in_total" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "finance_settlement_template_items_amount_positive" CHECK ("finance_settlement_template_items"."amount" is null or "finance_settlement_template_items"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "finance_settlement_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_settlement_templates_user_name_key" UNIQUE("user_id","name")
);
--> statement-breakpoint
ALTER TABLE "finance_settlement_template_items" ADD CONSTRAINT "finance_settlement_template_items_template_id_finance_settlement_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."finance_settlement_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_template_items" ADD CONSTRAINT "finance_settlement_template_items_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_template_items" ADD CONSTRAINT "finance_settlement_template_items_recurring_bill_id_finance_recurring_bills_id_fk" FOREIGN KEY ("recurring_bill_id") REFERENCES "public"."finance_recurring_bills"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_template_items" ADD CONSTRAINT "finance_settlement_template_items_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_template_items" ADD CONSTRAINT "finance_settlement_template_items_target_account_id_finance_accounts_id_fk" FOREIGN KEY ("target_account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_template_items" ADD CONSTRAINT "finance_settlement_template_items_category_id_finance_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."finance_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_templates" ADD CONSTRAINT "finance_settlement_templates_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_settlement_template_items_template_idx" ON "finance_settlement_template_items" USING btree ("template_id","position");
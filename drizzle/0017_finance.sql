--> Finance: institutions, the accounts they hold, the instruments that spend
--> from those accounts, and credit limits shared by several cards.
CREATE TYPE "public"."finance_account_type" AS ENUM('savings', 'current', 'cash', 'credit_card');--> statement-breakpoint
CREATE TYPE "public"."finance_instrument_type" AS ENUM('debit_card', 'upi');--> statement-breakpoint
CREATE TABLE "finance_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"institution_id" text,
	"type" "finance_account_type" NOT NULL,
	"name" text NOT NULL,
	"last4" text,
	"currency" text DEFAULT 'INR' NOT NULL,
	"balance" bigint DEFAULT 0 NOT NULL,
	"credit_limit" bigint,
	"limit_group_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_credit_limit_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"institution_id" text NOT NULL,
	"name" text NOT NULL,
	"credit_limit" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_institutions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_instruments" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"type" "finance_instrument_type" NOT NULL,
	"label" text NOT NULL,
	"identifier" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_institution_id_finance_institutions_id_fk" FOREIGN KEY ("institution_id") REFERENCES "public"."finance_institutions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_limit_group_id_finance_credit_limit_groups_id_fk" FOREIGN KEY ("limit_group_id") REFERENCES "public"."finance_credit_limit_groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_credit_limit_groups" ADD CONSTRAINT "finance_credit_limit_groups_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_credit_limit_groups" ADD CONSTRAINT "finance_credit_limit_groups_institution_id_finance_institutions_id_fk" FOREIGN KEY ("institution_id") REFERENCES "public"."finance_institutions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_institutions" ADD CONSTRAINT "finance_institutions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_instruments" ADD CONSTRAINT "finance_instruments_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_instruments" ADD CONSTRAINT "finance_instruments_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_accounts_user_id_idx" ON "finance_accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "finance_accounts_limit_group_id_idx" ON "finance_accounts" USING btree ("limit_group_id");--> statement-breakpoint
CREATE INDEX "finance_credit_limit_groups_user_id_idx" ON "finance_credit_limit_groups" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_institutions_user_name_idx" ON "finance_institutions" USING btree ("user_id","name");--> statement-breakpoint
CREATE INDEX "finance_instruments_user_id_idx" ON "finance_instruments" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "finance_instruments_account_id_idx" ON "finance_instruments" USING btree ("account_id");
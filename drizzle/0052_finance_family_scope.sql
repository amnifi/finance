CREATE TYPE "public"."finance_account_share_level" AS ENUM('view', 'use');--> statement-breakpoint
CREATE TYPE "public"."finance_family_default" AS ENUM('family', 'personal', 'ask');--> statement-breakpoint
CREATE TYPE "public"."finance_transaction_scope" AS ENUM('personal', 'family');--> statement-breakpoint
CREATE TABLE "finance_account_share" (
	"family_id" text NOT NULL,
	"account_id" text NOT NULL,
	"grantee_id" text NOT NULL,
	"level" "finance_account_share_level" NOT NULL,
	"show_balance" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_account_share_account_id_grantee_id_pk" PRIMARY KEY("account_id","grantee_id")
);
--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD COLUMN "default_scope" "finance_transaction_scope";--> statement-breakpoint
ALTER TABLE "finance_preferences" ADD COLUMN "family_default" "finance_family_default" DEFAULT 'ask' NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD COLUMN "scope" "finance_transaction_scope" DEFAULT 'personal' NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD COLUMN "shared_family_id" text;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD COLUMN "spent_by_user_id" text;--> statement-breakpoint
ALTER TABLE "finance_account_share" ADD CONSTRAINT "finance_account_share_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_account_share" ADD CONSTRAINT "finance_account_share_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_account_share" ADD CONSTRAINT "finance_account_share_grantee_id_user_id_fk" FOREIGN KEY ("grantee_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_account_share_family_idx" ON "finance_account_share" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "finance_account_share_grantee_idx" ON "finance_account_share" USING btree ("grantee_id","family_id");--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_shared_family_id_organization_id_fk" FOREIGN KEY ("shared_family_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_spent_by_user_id_user_id_fk" FOREIGN KEY ("spent_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_transactions_family_idx" ON "finance_transactions" USING btree ("shared_family_id","status","occurred_at");--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_scope_family" CHECK (("finance_transactions"."scope" = 'family') = ("finance_transactions"."shared_family_id" is not null));
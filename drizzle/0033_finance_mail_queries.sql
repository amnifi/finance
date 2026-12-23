-- Named Gmail searches a Finance account saves from the Mail page.
CREATE TABLE "finance_mail_queries" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"conditions" jsonb NOT NULL,
	"gmail_query" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_mail_queries_user_name_key" UNIQUE("user_id","name")
);
--> statement-breakpoint
ALTER TABLE "finance_mail_queries" ADD CONSTRAINT "finance_mail_queries_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
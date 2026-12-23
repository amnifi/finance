CREATE TABLE "finance_assistant_chats" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"author_id" text NOT NULL,
	"title" text NOT NULL,
	"history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pending" jsonb,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "finance_assistant_chats" ADD CONSTRAINT "finance_assistant_chats_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_assistant_chats" ADD CONSTRAINT "finance_assistant_chats_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_assistant_chats_author_idx" ON "finance_assistant_chats" USING btree ("author_id","user_id","updated_at");
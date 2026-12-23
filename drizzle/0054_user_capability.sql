CREATE TYPE "public"."capability" AS ENUM('family.create');--> statement-breakpoint
CREATE TABLE "user_capability" (
	"user_id" text NOT NULL,
	"capability" "capability" NOT NULL,
	"granted_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_capability_user_id_capability_pk" PRIMARY KEY("user_id","capability")
);
--> statement-breakpoint
ALTER TABLE "user_capability" ADD CONSTRAINT "user_capability_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_capability" ADD CONSTRAINT "user_capability_granted_by_user_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
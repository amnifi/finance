-- Teams become families. The conversion runs before the unique index so a
-- person in two teams fails this migration loudly instead of silently keeping
-- one membership: resolve what scripts/audit-legacy-orgs.ts reports first.
DO $$
DECLARE
  problem text;
BEGIN
  SELECT string_agg("role", ', ') INTO problem
  FROM (SELECT DISTINCT "role" FROM "member"
        WHERE "role" NOT IN ('owner', 'admin', 'member', 'operator', 'viewer')) AS odd;
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'families migration: unresolved member roles: %', problem;
  END IF;

  SELECT string_agg("organization_id", ', ') INTO problem
  FROM (SELECT "organization_id" FROM "member"
        GROUP BY "organization_id"
        HAVING count(*) FILTER (WHERE "role" = 'owner') <> 1) AS bad;
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'families migration: organizations without exactly one owner: %', problem;
  END IF;
END $$;--> statement-breakpoint
UPDATE "member" SET "role" = 'member' WHERE "role" IN ('operator', 'viewer');--> statement-breakpoint
UPDATE "invitation" SET "role" = 'member' WHERE "role" IN ('operator', 'viewer');--> statement-breakpoint
UPDATE "organization" SET "slug" = 'family-' || gen_random_uuid()::text
WHERE "slug" IN (SELECT "id" FROM "user");--> statement-breakpoint
DROP INDEX "member_user_id_idx";--> statement-breakpoint
ALTER TABLE "member" ALTER COLUMN "role" SET DEFAULT 'member';--> statement-breakpoint
CREATE UNIQUE INDEX "member_user_id_unique" ON "member" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "member_one_owner_per_family" ON "member" USING btree ("organization_id") WHERE "member"."role" = 'owner';

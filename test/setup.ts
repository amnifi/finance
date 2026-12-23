import { sql } from "drizzle-orm";
import { afterAll, afterEach } from "vitest";
import { closeDb, db } from "@/lib/db";

afterEach(async () => {
  await db.execute(sql`
    TRUNCATE TABLE
      audit_logs, member, invitation, organization, "user"
    RESTART IDENTITY CASCADE
  `);
});

afterAll(async () => {
  await closeDb();
});

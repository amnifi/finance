import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import {
  ADMIN_DATABASE_URL,
  TEST_DATABASE_URL,
  TEST_DB_NAME,
} from "./database-url.mts";

/**
 * Runs once in the main process before any test file. Not the dev database:
 * a fresh `finance_test` gets created if missing and migrated to head, so
 * `pnpm test` never depends on the dev DB's current schema or data.
 */
export async function setup() {
  const admin = new Pool({ connectionString: ADMIN_DATABASE_URL });
  try {
    const { rows } = await admin.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      [TEST_DB_NAME],
    );
    if (rows.length === 0) {
      await admin.query(`CREATE DATABASE ${TEST_DB_NAME}`);
    }
  } catch (error) {
    throw new Error(
      `Could not reach Postgres at ${ADMIN_DATABASE_URL}. Run "pnpm db:up" first.`,
      { cause: error },
    );
  } finally {
    await admin.end();
  }

  const pool = new Pool({ connectionString: TEST_DATABASE_URL });
  try {
    await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
  } finally {
    await pool.end();
  }
}

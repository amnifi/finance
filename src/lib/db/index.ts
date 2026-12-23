import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as accessSchema from "./schema/access";
import * as auditSchema from "./schema/audit";
import * as authSchema from "./schema/auth";
import * as connectorSchema from "./schema/connectors";
import * as financeSchema from "./schema/finance";
import * as googleSchema from "./schema/google";
import * as notificationSchema from "./schema/notifications";
import * as settingsSchema from "./schema/settings";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

export const schema = {
  ...accessSchema,
  ...authSchema,
  ...auditSchema,
  ...connectorSchema,
  ...financeSchema,
  ...googleSchema,
  ...notificationSchema,
  ...settingsSchema,
};

export const db = drizzle(pool, { schema });

/** The handle passed to a `db.transaction` callback. */
export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Closing the pool matters for the worker process, not for Next.js. */
export async function closeDb() {
  await pool.end();
}

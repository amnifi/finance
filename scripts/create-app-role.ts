import { pathToFileURL } from "node:url";
import { Client } from "pg";

/**
 * Creates `finance_app`, the login role the web app and the worker connect
 * with. It may read and write the rows of every table in `public` and use
 * their sequences. It may not create, alter or drop anything, and the drizzle
 * bookkeeping table, in its own schema, is not granted. Migrations keep
 * running as the superuser, who owns the tables.
 *
 * docker-compose.prod.yml runs it on every deploy, after migrations. The
 * password is set on every run, so changing POSTGRES_APP_PASSWORD and
 * deploying again rotates it.
 *
 *   DATABASE_URL=<superuser url> APP_PASSWORD=... tsx scripts/create-app-role.ts
 */
export const APP_ROLE = "finance_app";

export async function createAppRole(superuserUrl: string, password: string) {
  const client = new Client({ connectionString: superuserUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    const { rowCount } = await client.query(
      "SELECT 1 FROM pg_roles WHERE rolname = $1",
      [APP_ROLE],
    );
    if (!rowCount) await client.query(`CREATE ROLE ${APP_ROLE}`);
    await client.query(
      `ALTER ROLE ${APP_ROLE} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
         NOREPLICATION NOBYPASSRLS PASSWORD ${client.escapeLiteral(password)}`,
    );
    const { rows } = await client.query<{ name: string }>(
      "SELECT quote_ident(current_database()) AS name",
    );
    // Default privileges cover tables later created by the role running this,
    // which is the one that runs migrations.
    await client.query(`
      GRANT CONNECT ON DATABASE ${rows[0].name} TO ${APP_ROLE};
      GRANT USAGE ON SCHEMA public TO ${APP_ROLE};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE};
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP_ROLE};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT USAGE, SELECT ON SEQUENCES TO ${APP_ROLE};
    `);
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
}

async function main() {
  const { DATABASE_URL, APP_PASSWORD } = process.env;
  if (!DATABASE_URL || !APP_PASSWORD) {
    throw new Error("DATABASE_URL and APP_PASSWORD must be set");
  }
  await createAppRole(DATABASE_URL, APP_PASSWORD);
  console.log(`${APP_ROLE} is ready`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

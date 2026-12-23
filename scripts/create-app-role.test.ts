import { Client } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { APP_ROLE, createAppRole } from "./create-app-role";

const superuserUrl = process.env.DATABASE_URL as string;

async function as<T>(password: string, run: (client: Client) => Promise<T>) {
  const url = new URL(superuserUrl);
  url.username = APP_ROLE;
  url.password = password;
  const client = new Client({ connectionString: url.href });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function superuser(sql: string) {
  const client = new Client({ connectionString: superuserUrl });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

describe("createAppRole", () => {
  afterEach(() =>
    superuser(
      `DROP TABLE IF EXISTS app_role_probe; DROP OWNED BY ${APP_ROLE}; DROP ROLE ${APP_ROLE}`,
    ),
  );

  it("lets the role read and write rows, and nothing more", async () => {
    await createAppRole(superuserUrl, "it's a pass'word");
    // A table a later migration adds is covered without another run.
    await superuser("CREATE TABLE app_role_probe (id serial, note text)");
    await as("it's a pass'word", async (client) => {
      await client.query("INSERT INTO app_role_probe (note) VALUES ('a')");
      await client.query("UPDATE app_role_probe SET note = 'b'");
      await client.query("DELETE FROM app_role_probe");
      await client.query('SELECT count(*) FROM "user"');
      for (const refused of [
        "DROP TABLE app_role_probe",
        "CREATE TABLE mine (id int)",
        "CREATE ROLE other",
        "COPY audit_logs TO PROGRAM 'id'",
      ]) {
        await expect(client.query(refused), refused).rejects.toThrow(
          /permission denied|must be owner/,
        );
      }
    });
  });

  it("changes the password when run again", async () => {
    await createAppRole(superuserUrl, "first");
    await createAppRole(superuserUrl, "second");
    await expect(as("first", async () => {})).rejects.toThrow(/password/);
    await as("second", async () => {});
  });
});

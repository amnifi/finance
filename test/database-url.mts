/**
 * Where the test Postgres lives.
 *
 * Defaults to the `docker-compose.dev.yml` container that `pnpm db:up`
 * starts on localhost. CI can override the host: a service container is
 * reached by its service name, never by localhost.
 *
 * Deliberately not read from `DATABASE_URL`. That variable points at the dev
 * database in a normal shell and in `.env`, and a test run must never touch
 * it — `afterEach` in `test/setup.ts` truncates every table it connects to.
 */
const host = process.env.TEST_POSTGRES_HOST ?? "localhost";
const port = process.env.TEST_POSTGRES_PORT ?? "5432";

/** Set to run parts of the suite at once, each in a database of its own. */
export const TEST_DB_NAME = process.env.TEST_POSTGRES_DB ?? "finance_test";

if (!/^finance_test\w*$/.test(TEST_DB_NAME)) {
  throw new Error("TEST_POSTGRES_DB must start with finance_test.");
}

/** Connects to the built-in `postgres` database, only to CREATE the test one. */
export const ADMIN_DATABASE_URL = `postgres://postgres:postgres@${host}:${port}/postgres`;

export const TEST_DATABASE_URL = `postgres://postgres:postgres@${host}:${port}/${TEST_DB_NAME}`;

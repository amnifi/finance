import { Client } from "pg";

/**
 * Session-scoped Postgres advisory lock.
 *
 * Deliberately on its own `Client` rather than the shared pool: a session lock
 * belongs to a connection, and a pooled query may run on a different
 * connection than the one that took the lock. That failure is silent — two
 * workers would each believe they hold it.
 */
export class AdvisoryLock {
  private client: Client | null = null;
  private held = false;

  constructor(
    private readonly key: number,
    private readonly connectionString = process.env.DATABASE_URL,
  ) {}

  private async connect() {
    if (this.client) return this.client;
    if (!this.connectionString) throw new Error("DATABASE_URL is not set");
    const client = new Client({ connectionString: this.connectionString });
    await client.connect();
    this.client = client;
    return client;
  }

  /** Returns false when another worker already holds the lock. */
  async tryAcquire(): Promise<boolean> {
    const client = await this.connect();
    const { rows } = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock($1) AS locked",
      [this.key],
    );
    this.held = rows[0]?.locked === true;
    return this.held;
  }

  async release() {
    if (!this.held || !this.client) return;
    await this.client.query("SELECT pg_advisory_unlock($1)", [this.key]);
    this.held = false;
  }

  async close() {
    await this.release();
    await this.client?.end();
    this.client = null;
  }
}

/** Arbitrary but fixed. Changing it lets two generations of worker overlap.
 * 884_120_001 and 884_120_004 belonged to the retired sweeper and scheduler. */
export const RETENTION_LOCK_KEY = 884_120_002;
export const GOOGLE_VALIDATE_LOCK_KEY = 884_120_003;
export const NOTIFY_LOCK_KEY = 884_120_005;
export const EMBED_LOCK_KEY = 884_120_006;
export const MAIL_WATCH_LOCK_KEY = 884_120_007;
export const REMATCH_LOCK_KEY = 884_120_008;

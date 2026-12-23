import { closeDb } from "@/lib/db";
import { syncFinanceEmbeddings } from "@/lib/finance/embedding-store";
import { AdvisoryLock, EMBED_LOCK_KEY } from "./lock";

/**
 * Embeds every finance row that has no vector yet, or one from another
 * model, then exits: `pnpm finance:embed`. The worker's `embed` job does the
 * same a batch at a time; this is for not waiting on it after first picking
 * an embedding model, or after switching to another.
 *
 * Not a migration: embedding calls the provider with the key a site admin
 * saved, which a migration has no business reading. Holds the worker's lock,
 * so the two never embed the same rows at once.
 */

const lock = new AdvisoryLock(EMBED_LOCK_KEY);

async function main() {
  if (!(await lock.tryAcquire())) {
    console.error(
      "[embed] the worker is embedding right now; try again shortly",
    );
    return 1;
  }
  let total = 0;
  for (;;) {
    const stats = await syncFinanceEmbeddings();
    total += stats.embedded;
    console.log(`[embed] embedded ${stats.embedded}, ${stats.left} left`);
    if (stats.error) {
      console.error(`[embed] stopped: ${stats.error}`);
      return 1;
    }
    // Nothing embedded and nothing waiting: done, or no model set up.
    if (stats.embedded === 0 && stats.left === 0) break;
  }
  console.log(
    total > 0
      ? `[embed] done, ${total} embedded`
      : "[embed] nothing to embed (is an embedding model chosen in Settings?)",
  );
  return 0;
}

main()
  .then(async (code) => {
    await lock.close();
    await closeDb();
    process.exit(code);
  })
  .catch(async (error) => {
    console.error("[embed] failed", error);
    await lock.close().catch(() => {});
    await closeDb().catch(() => {});
    process.exit(1);
  });

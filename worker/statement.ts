import { DelayedError, type Job } from "bullmq";
import type {
  StatementCheckJob,
  StatementJob,
  StatementJobName,
  StatementReadJob,
} from "@/lib/finance/mail-queue";
import {
  checkSource,
  readStatement,
  StatementLimitError,
} from "@/lib/finance/statement-importer";

/** What a statement job needs of BullMQ's job, so it runs without Redis. */
type Runnable = Pick<
  Job<StatementJob, void, StatementJobName>,
  "data" | "attemptsMade" | "moveToDelayed"
> & { name: string; opts: { attempts?: number } };

/** One job of the statement queue. */
export async function runStatementJob(
  job: Runnable,
  token?: string,
): Promise<void> {
  try {
    if (job.name === "statement-check") {
      const { sourceId, since } = job.data as StatementCheckJob;
      await checkSource(sourceId, since);
    } else if (job.name === "statement-read") {
      const { statementId } = job.data as StatementReadJob;
      await readStatement(statementId, {
        lastAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
      });
    } else {
      throw new Error(`unknown statement job: ${job.name}`);
    }
  } catch (error) {
    if (!(error instanceof StatementLimitError)) throw error;
    // Put back for when the limit clears, without using up an attempt.
    await job.moveToDelayed(Date.now() + error.waitMs, token);
    throw new DelayedError();
  }
}

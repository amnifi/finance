import type { NextRequest } from "next/server";
import { mailboxesForAddress } from "@/lib/finance/mail-automation";
import {
  mailPushConfig,
  parsePushBody,
  pushTokenProblem,
} from "@/lib/finance/mail-push";
import { enqueueMailSync } from "@/lib/finance/mail-queue";

export const dynamic = "force-dynamic";

/** How often one kind of rejection is logged; the rest are counted. */
const REJECT_LOG_EVERY_MS = 60_000;
const rejections = new Map<string, { loggedAt: number; suppressed: number }>();

/**
 * Pub/Sub resends a rejected message until it expires, so a misconfigured
 * subscription — or anyone posting here — would otherwise write a line per
 * request. Keyed by the reason without what the token claimed, which a
 * stranger chooses freely and would make every line new.
 */
function logRejection(problem: string) {
  const key = problem.replace(/ \(token: .*\)$/, "");
  const now = Date.now();
  const seen = rejections.get(key);
  if (seen && now - seen.loggedAt < REJECT_LOG_EVERY_MS) {
    seen.suppressed++;
    return;
  }
  const more = seen?.suppressed
    ? ` (${seen.suppressed} more like it in the last minute)`
    : "";
  console.warn(`[mail] push rejected: ${problem}${more}`);
  rejections.set(key, { loggedAt: now, suppressed: 0 });
}

/**
 * Gmail push notifications, via a Cloud Pub/Sub push subscription. Says only
 * "this mailbox changed", so all it does is queue a sync for the worker and
 * answer at once: Pub/Sub retries anything slower than its ack deadline.
 *
 * Any 2xx acknowledges the message. A body that will never parse, or an
 * address no mailbox has any more, is acknowledged too — retrying it would
 * only repeat the same answer. A failure to queue is not, so Pub/Sub tries
 * again.
 */
export async function POST(request: NextRequest) {
  const config = mailPushConfig();
  if (!config) return new Response(null, { status: 404 });
  const problem = await pushTokenProblem(
    config,
    request.headers.get("authorization"),
  );
  if (problem) {
    logRejection(problem);
    return new Response(null, { status: 401 });
  }

  const push = parsePushBody(await request.json().catch(() => null));
  if (!push) return new Response(null, { status: 204 });

  try {
    await enqueueMailSync(await mailboxesForAddress(push.emailAddress), "push");
  } catch (error) {
    console.error("[mail] queueing a push sync failed", error);
    return new Response(null, { status: 503 });
  }
  return new Response(null, { status: 204 });
}

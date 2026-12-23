import { AsyncLocalStorage } from "node:async_hooks";

/**
 * better-auth awaits `sendResetPassword` and then swallows whatever it
 * throws (`runInBackgroundOrAwait` only logs), so `requestPasswordReset`
 * resolves even when the email was never sent. A caller that must know wraps
 * the request in `trackResetEmail`; `sendResetPassword` reports its outcome
 * through `noteResetEmail`. The store is per call, so concurrent requests
 * never see each other's result.
 */
const store = new AsyncLocalStorage<{ failed: boolean }>();

/** Runs `work`, and says whether a set-password email it asked for failed. */
export async function trackResetEmail<T>(
  work: () => Promise<T>,
): Promise<{ value: T; emailFailed: boolean }> {
  const outcome = { failed: false };
  const value = await store.run(outcome, work);
  return { value, emailFailed: outcome.failed };
}

/** Called by the auth config's `sendResetPassword` with how sending went. */
export function noteResetEmail(sent: boolean): void {
  const outcome = store.getStore();
  if (outcome && !sent) outcome.failed = true;
}

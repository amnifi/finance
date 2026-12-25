/**
 * Tells the analytics script, if there is one, who is signed in: their random
 * user id, never an email, or null once they sign out. The script keeps it in
 * memory only.
 */
export function identifyForAnalytics(id: string | null): void {
  const { amnifi } = window as {
    amnifi?: { identify?: (id: string | null) => void };
  };
  amnifi?.identify?.(id);
}

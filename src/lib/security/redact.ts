/**
 * Strips known secret shapes from text before it lands in `audit_logs` or a
 * stored payload: a backstop for an error message or metadata that quotes a
 * credential. The `agt_` shape is the retired System Manager agent's token,
 * kept so an old one pasted anywhere is still masked.
 */

const PATTERNS: { find: RegExp; replace: string }[] = [
  // agt_<prefix>.<secret> — the agent's own bearer credential.
  { find: /agt_[A-Za-z0-9]+\.[A-Za-z0-9]+/g, replace: "agt_[REDACTED]" },
  // PGPASSWORD=<value>, as it would appear in an echoed subprocess env or a
  // shell-quoted command in an error string.
  { find: /(PGPASSWORD)=\S+/gi, replace: "$1=[REDACTED]" },
  // Signed-URL and resumable-upload-session query parameters: S3's SigV4
  // presign, and Drive's `upload_id`.
  {
    find: /(X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|upload_id)=[^&\s"']+/gi,
    replace: "$1=[REDACTED]",
  },
  // A bearer token embedded in a wrapped HTTP error.
  { find: /(Bearer) [A-Za-z0-9\-_.]+/gi, replace: "$1 [REDACTED]" },
];

/** Replaces every known secret shape in `text` with a fixed placeholder. */
export function redactString(text: string): string {
  let out = text;
  for (const { find, replace } of PATTERNS) {
    out = out.replace(find, replace);
  }
  return out;
}

/** Bounds `redactDeep`'s walk so a pathological payload can't hang a request. */
const MAX_DEPTH = 8;

/**
 * Recursively redacts every string leaf of `value`, leaving its shape,
 * numbers, booleans and null/undefined untouched. Used for `job_events.data`
 * and `audit_logs.metadata`, both free-form JSON assembled from many call
 * sites — a single string field added later is covered automatically,
 * without every caller having to remember to call `redactString` itself.
 */
export function redactDeep<T>(value: T, depth = 0): T {
  if (depth >= MAX_DEPTH || value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return redactString(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, depth + 1)) as T;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = redactDeep(item, depth + 1);
    }
    return out as T;
  }
  return value;
}

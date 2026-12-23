/** Structured mid-run detail `backup.run` reports during its upload stage. */
export type BackupProgressDetail = {
  bytesDone: number;
  bytesTotal: number | null;
};

/** `jobs.progress_detail` is untyped jsonb; this is the guard for that shape. */
export function parseBackupProgressDetail(
  value: unknown,
): BackupProgressDetail | null {
  if (typeof value !== "object" || value === null) return null;
  const bytesDone = (value as Record<string, unknown>).bytesDone;
  if (typeof bytesDone !== "number") return null;
  const bytesTotal = (value as Record<string, unknown>).bytesTotal;
  return {
    bytesDone,
    bytesTotal: typeof bytesTotal === "number" ? bytesTotal : null,
  };
}

const UNITS = ["B", "KB", "MB", "GB", "TB", "PB"] as const;

export function formatBytes(bytes: number | null | undefined, digits = 1) {
  if (!bytes || bytes <= 0) return "0 B";
  const exponent = Math.min(
    UNITS.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(exponent === 0 ? 0 : digits)} ${UNITS[exponent]}`;
}

export function formatPercent(used: number, total: number) {
  if (!total) return "—";
  return `${Math.round((used / total) * 100)}%`;
}

export function formatUptime(seconds: number | null | undefined) {
  if (!seconds || seconds <= 0) return "—";
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function formatDuration(from: Date | null, to: Date | null) {
  if (!from || !to) return "—";
  const ms = to.getTime() - from.getTime();
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

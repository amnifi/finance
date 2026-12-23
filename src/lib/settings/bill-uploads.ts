/**
 * Limits and destinations for bills attached to finance transactions, set by
 * a site admin. Pure: the stored jsonb goes through `parseBillUploadSettings`,
 * so a missing row, a row from an older build or a hand-edited value all read
 * as something valid.
 */

export const BILL_UPLOAD_SETTINGS_KEY = "finance.bill_uploads";

/**
 * Hard ceilings an admin cannot raise. A file is held in memory while it is
 * written to each destination, so the size cap bounds the server's memory
 * per upload, not just the bill.
 */
export const BILL_MAX_FILES_LIMIT = 20;
export const BILL_MAX_FILE_SIZE_MB_LIMIT = 25;

export type BillUploadSettings = {
  /** Files one transaction may carry. */
  maxFiles: number;
  /** Per file, in megabytes. */
  maxFileSizeMb: number;
  /**
   * Global `google_drive` and `s3` connectors every upload is written to.
   * Empty means uploads are off: there is nowhere to put them.
   */
  connectorIds: string[];
};

export const DEFAULT_BILL_UPLOAD_SETTINGS: BillUploadSettings = {
  maxFiles: 5,
  maxFileSizeMb: 10,
  connectorIds: [],
};

function clampInt(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === "number" && Number.isInteger(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

export function parseBillUploadSettings(value: unknown): BillUploadSettings {
  const raw = (value ?? {}) as Partial<
    Record<keyof BillUploadSettings, unknown>
  >;
  const defaults = DEFAULT_BILL_UPLOAD_SETTINGS;
  return {
    maxFiles: clampInt(
      raw.maxFiles,
      1,
      BILL_MAX_FILES_LIMIT,
      defaults.maxFiles,
    ),
    maxFileSizeMb: clampInt(
      raw.maxFileSizeMb,
      1,
      BILL_MAX_FILE_SIZE_MB_LIMIT,
      defaults.maxFileSizeMb,
    ),
    connectorIds: Array.isArray(raw.connectorIds)
      ? [
          ...new Set(
            raw.connectorIds.filter(
              (id): id is string => typeof id === "string",
            ),
          ),
        ]
      : defaults.connectorIds,
  };
}

export function maxFileSizeBytes(settings: BillUploadSettings): number {
  return settings.maxFileSizeMb * 1024 * 1024;
}

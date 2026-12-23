/** Enough of a `connectors` row to read, write or delete one of its objects. */
export type ConnectorRow = {
  id: string;
  type: string;
  config: unknown;
  /** AES-256-GCM envelope (secretbox.ts). Null for `google_drive`; required for `s3`. */
  credentialsEncrypted: string | null;
};

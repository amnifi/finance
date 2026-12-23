import { relations } from "drizzle-orm";
import {
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { user } from "./auth";

/**
 * Storage destinations a site admin configures once for the whole install:
 * Google Drive and S3-compatible buckets. Finance writes bills attached to
 * transactions to every connector chosen in the bill-upload settings.
 */

/**
 * Who a connector belongs to. Every connector is `global`: configured once by
 * a site admin and shared by every account. `server` remains only because
 * Postgres cannot drop an enum value in place; it belonged to the retired
 * System Manager's server-local backup targets and no row uses it.
 */
export const connectorScopeEnum = pgEnum("connector_scope", [
  "global",
  "server",
]);

/** `{ connectionId }` for a Drive connector — the connection holds the token and folder. */
export type GoogleDriveConnectorConfig = { connectionId: string };
/**
 * An S3-compatible connector (AWS, Backblaze B2, Cloudflare R2, MinIO).
 * `endpoint` is omitted for real AWS; set for any S3-compatible provider.
 * The access key and secret live in `credentialsEncrypted`, never here.
 */
export type S3ConnectorConfig = {
  endpoint?: string;
  region: string;
  bucket: string;
  /** Relative key prefix every object is written under, no leading/trailing slash. */
  prefix?: string;
};
export type ConnectorConfig = GoogleDriveConnectorConfig | S3ConnectorConfig;

export const connectors = pgTable(
  "connectors",
  {
    id: text("id").primaryKey(),
    /** Always `global`; see `connectorScopeEnum`. */
    scope: connectorScopeEnum("scope").notNull(),
    /**
     * Null for a `global` connector — nobody owns it, every account may use
     * it, and only a site admin may change it. See `createdBy` for who set it
     * up.
     */
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    /**
     * Who created the row, for display and audit. Distinct from `userId`:
     * a global connector has no owner but still records its author, and
     * `set null` keeps that connector working after the admin who added it
     * is deleted — the whole install depends on it, not just one account.
     */
    createdBy: text("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    /** Kept as text, not an enum: new connector types must not need a migration. */
    type: text("type").notNull(),
    name: text("name").notNull(),
    /** No secrets. `{ connectionId }` for google_drive, bucket details for s3. */
    config: jsonb("config").$type<ConnectorConfig>().notNull(),
    /** AES-256-GCM envelope (secretbox.ts). Unused by `google_drive`. */
    credentialsEncrypted: text("credentials_encrypted"),
    status: text("status"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    index("connectors_user_id_idx").on(table.userId),
    index("connectors_scope_idx").on(table.scope),
  ],
);

export const connectorsRelations = relations(connectors, ({ one }) => ({
  owner: one(user, { fields: [connectors.userId], references: [user.id] }),
  author: one(user, {
    fields: [connectors.createdBy],
    references: [user.id],
  }),
}));

export type Connector = typeof connectors.$inferSelect;

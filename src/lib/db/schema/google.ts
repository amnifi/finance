import { relations } from "drizzle-orm";
import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { GoogleService } from "@/lib/google/services";
import { user } from "./auth";

/**
 * Milestone 4 schema: a connected Google *account*. Drive is one service it
 * can be used for — the one backing a `google_drive` connector — and Gmail,
 * Calendar and Sheets attach to the same row through incremental
 * authorization rather than as separate connections (see
 * `lib/google/services.ts`).
 *
 * Separate from better-auth's sign-in session — a storage token never mixes
 * into a login session, and the connected Google account can differ from the
 * sign-in account.
 *
 * Site-wide, like the `global` connectors it backs: one row per Google
 * account for the whole install, connected by a site admin. Reconnecting the
 * same account replaces the row instead of adding one, so a
 * revoked-then-reconnected account never leaves an old refresh token counting
 * against Google's per-client limit.
 */

export const googleConnections = pgTable(
  "google_connections",
  {
    id: text("id").primaryKey(),
    /**
     * The admin who connected the account, for display and audit — not an
     * owner. `set null` rather than `cascade`: deleting that admin must not
     * take down a connection every account's bills and mail sync go through.
     */
    createdBy: text("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    googleAccountEmail: text("google_account_email").notNull(),
    /** AES-256-GCM envelope (secretbox.ts) under GOOGLE_TOKEN_ENCRYPTION_KEY. Never sent to the browser. */
    refreshTokenEncrypted: text("refresh_token_encrypted").notNull(),
    /** Space-separated scopes actually granted, as returned by Google. */
    scope: text("scope").notNull(),
    /**
     * Which services this install actually uses, a subset of what `scope`
     * was granted for. The two are deliberately separate: Google has no
     * per-scope revoke — revoking touches the whole grant, and
     * `include_granted_scopes` only ever widens one — so turning a service
     * off has to be an app-side decision. The UI says as much, and points at
     * the account's own permissions page for removing the grant itself.
     */
    servicesEnabled: jsonb("services_enabled")
      .$type<GoogleService[]>()
      .default(["drive"])
      .notNull(),
    /**
     * The `Finance Backups` folder id. Created once; reconnecting reuses
     * it. Null on an account connected for Gmail/Calendar/Sheets only — the
     * folder is created the first time Drive is granted, not before.
     */
    driveFolderId: text("drive_folder_id"),
    /** `"active"` or `"needs_reauth"`. */
    status: text("status").default("active").notNull(),
    lastError: text("last_error"),
    /** Set by a successful reconnect and by the daily worker validation. */
    lastValidatedAt: timestamp("last_validated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    index("google_connections_created_by_idx").on(table.createdBy),
    // One connection per Google account for the whole install. Was keyed on
    // (user, email) while connections were per-account; site-wide, the email
    // alone is the identity, and a NULL-tolerant composite key would let the
    // same account be connected twice.
    uniqueIndex("google_connections_email_idx").on(table.googleAccountEmail),
    index("google_connections_status_idx").on(table.status),
  ],
);

export const googleConnectionsRelations = relations(
  googleConnections,
  ({ one }) => ({
    author: one(user, {
      fields: [googleConnections.createdBy],
      references: [user.id],
    }),
  }),
);

export type GoogleConnection = typeof googleConnections.$inferSelect;
export type GoogleConnectionStatus = "active" | "needs_reauth";

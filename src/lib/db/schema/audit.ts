import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { user } from "./auth";

/**
 * Who did something. `agent` is kept for the audit rows the retired System
 * Manager wrote: Postgres cannot drop an enum value in place, and history
 * should still read.
 */
export const auditActorTypeEnum = pgEnum("audit_actor_type", [
  "user",
  "agent",
  "system",
]);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    actorType: auditActorTypeEnum("actor_type").notNull(),
    /** User id, agent id, or a worker name for `system`. */
    actorId: text("actor_id"),
    /** Set when the action is attributable to an account. */
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    metadata: jsonb("metadata"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("audit_logs_created_at_idx").on(table.createdAt),
    index("audit_logs_target_idx").on(table.targetType, table.targetId),
    index("audit_logs_user_id_idx").on(table.userId),
  ],
);

/**
 * Fixed-window rate limit counters. Kept in Postgres rather than in process
 * memory because the web tier is horizontally scaled and a per-instance map
 * would multiply every limit by the replica count.
 */
export const rateLimitCounters = pgTable(
  "rate_limit_counters",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").default(0).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.key, table.windowStart] }),
    index("rate_limit_counters_window_idx").on(table.windowStart),
  ],
);

export type AuditLog = typeof auditLogs.$inferSelect;

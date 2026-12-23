import { relations } from "drizzle-orm";
import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { user } from "./auth";

/**
 * Milestone 11: tells an account when something needs their attention.
 *
 * Email is the only channel for now; the type enum is open-ended so webhook,
 * Discord, Slack and Telegram (section 33 of the platform plan) are additive
 * later, not a migration.
 */
export const notificationChannelTypeEnum = pgEnum("notification_channel_type", [
  "email",
]);

export const notificationEventEnum = pgEnum("notification_event", [
  // A Drive connector bills are written to has lost its Google grant.
  "connector_needs_reauth",
  // Finance: a budget line nearing or past its plan, one large spend, a
  // bank or card charge, and a card bill coming due.
  "finance_budget",
  "finance_large_spend",
  "finance_fee",
  "finance_card_due",
]);

export type EmailChannelConfig = {
  /** Empty means "the account's own login email" — resolved at send time,
   * so a later email change is picked up without editing the channel. */
  email?: string;
};

export const notificationChannels = pgTable(
  "notification_channels",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    type: notificationChannelTypeEnum("type").notNull(),
    config: jsonb("config").$type<EmailChannelConfig>().default({}).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("notification_channels_user_id_idx").on(table.userId)],
);

export const notificationRules = pgTable(
  "notification_rules",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    event: notificationEventEnum("event").notNull(),
    channelId: text("channel_id")
      .notNull()
      .references(() => notificationChannels.id, { onDelete: "cascade" }),
    /** Minimum time between two sends of the same (rule, dedupe key) pair. */
    throttleMinutes: integer("throttle_minutes").notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("notification_rules_user_id_idx").on(table.userId),
    index("notification_rules_event_idx").on(table.event),
  ],
);

/**
 * One send, for dedup and throttling. `dedupeKey` identifies the specific
 * occurrence — a backup id, an audit log row id, an agent id, an agent+mount
 * pair — so a flapping agent or a long outage sends at most one email per
 * `throttleMinutes`, not one per worker tick.
 */
export const notificationSends = pgTable(
  "notification_sends",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ruleId: text("rule_id")
      .notNull()
      .references(() => notificationRules.id, { onDelete: "cascade" }),
    dedupeKey: text("dedupe_key").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("notification_sends_rule_dedupe_idx").on(
      table.ruleId,
      table.dedupeKey,
      table.sentAt,
    ),
  ],
);

/**
 * An alert found by the worker and waiting to be emailed. The (rule, dedupe
 * key) is claimed in `notification_sends` when the alert is queued, so it is
 * never queued twice. An urgent alert is emailed on the tick that found it,
 * grouped with the others for the same address; the rest wait for the
 * person's daily summary. `sentAt` stays null until the email went out, so a
 * failed send is retried rather than lost.
 */
export const notificationQueue = pgTable(
  "notification_queue",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    ruleId: text("rule_id")
      .notNull()
      .references(() => notificationRules.id, { onDelete: "cascade" }),
    event: notificationEventEnum("event").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    toEmail: text("to_email").notNull(),
    urgent: boolean("urgent").notNull(),
    /** The subject the alert would have had alone. */
    subject: text("subject").notNull(),
    /** Headline and html body fragment, as one line of a combined email. */
    title: text("title").notNull(),
    body: text("body").notNull(),
    queuedAt: timestamp("queued_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (table) => [
    index("notification_queue_pending_idx").on(
      table.userId,
      table.urgent,
      table.sentAt,
    ),
  ],
);

export const notificationChannelsRelations = relations(
  notificationChannels,
  ({ one, many }) => ({
    owner: one(user, {
      fields: [notificationChannels.userId],
      references: [user.id],
    }),
    rules: many(notificationRules),
  }),
);

export const notificationRulesRelations = relations(
  notificationRules,
  ({ one, many }) => ({
    owner: one(user, {
      fields: [notificationRules.userId],
      references: [user.id],
    }),
    channel: one(notificationChannels, {
      fields: [notificationRules.channelId],
      references: [notificationChannels.id],
    }),
    sends: many(notificationSends),
  }),
);

export const notificationSendsRelations = relations(
  notificationSends,
  ({ one }) => ({
    rule: one(notificationRules, {
      fields: [notificationSends.ruleId],
      references: [notificationRules.id],
    }),
  }),
);

export type NotificationChannel = typeof notificationChannels.$inferSelect;
export type NotificationRule = typeof notificationRules.$inferSelect;
export type NotificationEvent =
  (typeof notificationEventEnum.enumValues)[number];

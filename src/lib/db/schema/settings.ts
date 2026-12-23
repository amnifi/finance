import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { user } from "./auth";

/**
 * Install-wide settings a site admin changes at runtime, one row per area.
 * `value` is jsonb read through a parser that fills in defaults (see
 * `lib/settings`), so a setting added later needs no migration and a row
 * written by an older build still reads.
 */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: text("updated_by").references(() => user.id, {
    onDelete: "set null",
  }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

import {
  boolean,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { APP_SLUGS } from "@/lib/app-slugs";
import { organization, user } from "./auth";

export const appSlugEnum = pgEnum("app_slug", APP_SLUGS);

/**
 * Which apps a signed-in user may open. Site admins carry no rows: they have
 * every app by role (see `src/lib/app-access.ts`), so a row for one would
 * only ever be stale.
 */
export const appAccess = pgTable(
  "app_access",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    app: appSlugEnum("app").notNull(),
    grantedBy: text("granted_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.app] })],
);

/** Per-user permissions a site admin hands out, beyond app access. A row is a
 * grant; no row means off, so nothing is on by default. Site admins carry no
 * rows: they hold every capability by role (see `src/lib/capabilities.ts`). */
export const CAPABILITIES = ["family.create"] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const capabilityEnum = pgEnum("capability", CAPABILITIES);

export const userCapability = pgTable(
  "user_capability",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    capability: capabilityEnum("capability").notNull(),
    grantedBy: text("granted_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.capability] })],
);

/**
 * Per-family switches, one row per family that has ever changed one; no row
 * reads as the default (sharing on). Kept apart from `organization`, which
 * Better Auth owns. Turning sharing off only hides it: marks, grants and
 * defaults stay in their own tables untouched.
 */
export const familySettings = pgTable("family_settings", {
  familyId: text("family_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  sharingEnabled: boolean("sharing_enabled").default(true).notNull(),
  updatedBy: text("updated_by").references(() => user.id, {
    onDelete: "set null",
  }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

import { eq } from "drizzle-orm";
import { decryptString } from "@/lib/crypto/secretbox";
import { type DbTransaction, db } from "@/lib/db";
import { appSettings } from "@/lib/db/schema/settings";
import {
  AI_SETTINGS_KEY,
  type AiModelKind,
  type AiProvider,
  type AiSettings,
  parseAiSettings,
  providerIds,
} from "./ai";
import {
  BILL_UPLOAD_SETTINGS_KEY,
  type BillUploadSettings,
  parseBillUploadSettings,
} from "./bill-uploads";
import {
  FAMILY_SETTINGS_KEY,
  type FamilySiteSettings,
  parseFamilySettings,
} from "./families";
import {
  NOTIFICATION_SETTINGS_KEY,
  type NotificationSettings,
  parseNotificationSettings,
} from "./notifications";
import {
  parseSignupSettings,
  SIGNUP_SETTINGS_KEY,
  type SignupSettings,
} from "./signup";
import {
  parseWebSearchEnv,
  parseWebSearchSettings,
  WEB_SEARCH_SETTINGS_KEY,
  type WebSearchSettings,
  type WebSearchTarget,
} from "./web-search";

export async function getBillUploadSettings(): Promise<BillUploadSettings> {
  const [row] = await db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, BILL_UPLOAD_SETTINGS_KEY));
  return parseBillUploadSettings(row?.value);
}

export async function setBillUploadSettings(
  settings: BillUploadSettings,
  updatedBy: string,
): Promise<void> {
  const value = parseBillUploadSettings(settings);
  await db
    .insert(appSettings)
    .values({ key: BILL_UPLOAD_SETTINGS_KEY, value, updatedBy })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value, updatedBy, updatedAt: new Date() },
    });
}

export async function getNotificationSettings(): Promise<NotificationSettings> {
  const [row] = await db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, NOTIFICATION_SETTINGS_KEY));
  return parseNotificationSettings(row?.value);
}

export async function setNotificationSettings(
  settings: NotificationSettings,
  updatedBy: string,
): Promise<void> {
  const value = parseNotificationSettings(settings);
  await db
    .insert(appSettings)
    .values({ key: NOTIFICATION_SETTINGS_KEY, value, updatedBy })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value, updatedBy, updatedAt: new Date() },
    });
}

export async function getAiSettings(): Promise<AiSettings> {
  const [row] = await db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, AI_SETTINGS_KEY));
  return parseAiSettings(row?.value);
}

/** Serialize independent card edits, including the first two saves on a fresh install. */
export async function updateAiSettings(
  updatedBy: string,
  edit: (
    settings: AiSettings,
  ) => { error: string } | { metadata: Record<string, unknown> },
) {
  return db.transaction(async (tx) => {
    await tx
      .insert(appSettings)
      .values({ key: AI_SETTINGS_KEY, value: parseAiSettings(null), updatedBy })
      .onConflictDoNothing();
    const [row] = await tx
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, AI_SETTINGS_KEY))
      .for("update");
    const settings = parseAiSettings(row.value);
    const result = edit(settings);
    if ("error" in result) return result;
    await tx
      .update(appSettings)
      .set({ value: settings, updatedBy, updatedAt: new Date() })
      .where(eq(appSettings.key, AI_SETTINGS_KEY));
    return result;
  });
}

/** One job, ready to call: its provider, endpoint, decrypted key and model. */
export type AiTarget = {
  provider: AiProvider;
  baseUrl: string;
  apiKey: string;
  model: string;
};

export type AiConfig = {
  /** Null for a job with no model, or whose provider has no key. */
  models: Record<AiModelKind, AiTarget | null>;
};

export type AiProviderAccess = {
  provider: AiProvider;
  baseUrl: string;
  apiKey: string;
};

export function providerAccess(settings: AiSettings): AiProviderAccess[] {
  return providerIds(settings.providers).flatMap((provider) => {
    const envelope = settings.providers[provider].apiKeyEncrypted;
    return envelope
      ? [
          {
            provider,
            baseUrl: settings.providers[provider].baseUrl,
            apiKey: decryptString(envelope),
          },
        ]
      : [];
  });
}

/** Server-only: each provider that has a key, with the key decrypted. */
export async function getAiProviderAccess(): Promise<AiProviderAccess[]> {
  return providerAccess(await getAiSettings());
}

/**
 * Server-only: each job's provider with its key decrypted. Null until a site
 * admin has saved at least one key.
 */
export async function getAiConfig(): Promise<AiConfig | null> {
  const settings = await getAiSettings();
  const access = providerAccess(settings);
  const keys = new Map(access.map((a) => [a.provider, a.apiKey] as const));
  if (!keys.size) return null;
  const target = (kind: AiModelKind): AiTarget | null => {
    const { provider, model } = settings.models[kind];
    const apiKey = keys.get(provider);
    return model && apiKey
      ? {
          provider,
          baseUrl: settings.providers[provider].baseUrl,
          apiKey,
          model,
        }
      : null;
  };
  return {
    models: {
      text: target("text"),
      vision: target("vision"),
      embedding: target("embedding"),
    },
  };
}

export async function getWebSearchSettings(): Promise<WebSearchSettings> {
  const [row] = await db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, WEB_SEARCH_SETTINGS_KEY));
  return parseWebSearchSettings(row?.value);
}

export async function setWebSearchSettings(
  settings: WebSearchSettings,
  updatedBy: string,
): Promise<void> {
  const value = parseWebSearchSettings(settings);
  await db
    .insert(appSettings)
    .values({ key: WEB_SEARCH_SETTINGS_KEY, value, updatedBy })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value, updatedBy, updatedAt: new Date() },
    });
}

/** Server-only: SearXNG from the environment, or null while web search is off. */
export async function getWebSearchConfig(): Promise<WebSearchTarget | null> {
  const read = parseWebSearchEnv(process.env);
  if ("problem" in read) return null;
  return (await getWebSearchSettings()).enabled ? read.target : null;
}

/** `x` is the caller's transaction when it holds one: a read on the global
 * pool there needs a second connection and can starve the pool. */
export async function getFamilySiteSettings(
  x: typeof db | DbTransaction = db,
): Promise<FamilySiteSettings> {
  const [row] = await x
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, FAMILY_SETTINGS_KEY));
  return parseFamilySettings(row?.value);
}

export async function setFamilySiteSettings(
  settings: FamilySiteSettings,
  updatedBy: string,
): Promise<void> {
  const value = parseFamilySettings(settings);
  await db
    .insert(appSettings)
    .values({ key: FAMILY_SETTINGS_KEY, value, updatedBy })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value, updatedBy, updatedAt: new Date() },
    });
}

export async function getSignupSettings(): Promise<SignupSettings> {
  const [row] = await db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, SIGNUP_SETTINGS_KEY));
  return parseSignupSettings(row?.value);
}

export async function setSignupSettings(
  settings: SignupSettings,
  updatedBy: string,
): Promise<void> {
  const value = parseSignupSettings(settings);
  await db
    .insert(appSettings)
    .values({ key: SIGNUP_SETTINGS_KEY, value, updatedBy })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value, updatedBy, updatedAt: new Date() },
    });
}

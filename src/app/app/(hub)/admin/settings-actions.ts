"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/actions";
import { ADMIN_DENIED_ERROR, requireSiteAdmin } from "@/lib/admin/guard";
import { AiModelsError, listProviderModels } from "@/lib/ai/models";
import { searchWeb, WebSearchError } from "@/lib/ai/web-search";
import { recordAudit } from "@/lib/audit";
import { decryptString, encryptString } from "@/lib/crypto/secretbox";
import { db } from "@/lib/db";
import { connectors } from "@/lib/db/schema/connectors";
import { setSiteFamiliesEnabled } from "@/lib/family/service";
import { BILL_CONNECTOR_TYPES } from "@/lib/finance/attachments";
import {
  AI_MODEL_KINDS,
  AI_PROVIDERS,
  type AiModelChoice,
  type AiModelKind,
  type AiModelOption,
  type AiProvider,
  type AiProviderSettings,
  apiKeyHint,
  normalizeBaseUrl,
  normalizeModelId,
  parseAiProvider,
  providerServes,
} from "@/lib/settings/ai";
import {
  BILL_MAX_FILE_SIZE_MB_LIMIT,
  BILL_MAX_FILES_LIMIT,
} from "@/lib/settings/bill-uploads";
import { googleSignInConfigured } from "@/lib/settings/signup";
import {
  getAiSettings,
  getSignupSettings,
  setAiSettings,
  setBillUploadSettings,
  setNotificationSettings,
  setSignupSettings,
  setWebSearchSettings,
} from "@/lib/settings/store";
import {
  parseWebSearchEnv,
  WEB_SEARCH_ENV_PROBLEMS,
} from "@/lib/settings/web-search";

function wholeNumber(formData: FormData, key: string): number | null {
  const raw = String(formData.get(key) ?? "").trim();
  return /^\d+$/.test(raw) ? Number(raw) : null;
}

/** How many bills a transaction takes, how big each may be, and where they go. */
export async function saveBillUploadSettings(
  formData: FormData,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("settings.bill_uploads.save");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const maxFiles = wholeNumber(formData, "maxFiles");
  if (maxFiles === null || maxFiles < 1 || maxFiles > BILL_MAX_FILES_LIMIT) {
    return {
      ok: false,
      error: `Files per transaction must be 1 to ${BILL_MAX_FILES_LIMIT}.`,
    };
  }
  const maxFileSizeMb = wholeNumber(formData, "maxFileSizeMb");
  if (
    maxFileSizeMb === null ||
    maxFileSizeMb < 1 ||
    maxFileSizeMb > BILL_MAX_FILE_SIZE_MB_LIMIT
  ) {
    return {
      ok: false,
      error: `File size must be 1 to ${BILL_MAX_FILE_SIZE_MB_LIMIT} MB.`,
    };
  }

  const requested = [
    ...new Set(formData.getAll("connectorIds").map(String).filter(Boolean)),
  ];
  const usable = requested.length
    ? await db
        .select({ id: connectors.id })
        .from(connectors)
        .where(
          and(
            inArray(connectors.id, requested),
            eq(connectors.scope, "global"),
            inArray(connectors.type, [...BILL_CONNECTOR_TYPES]),
          ),
        )
    : [];
  if (usable.length !== requested.length) {
    return {
      ok: false,
      error: "A chosen connector no longer exists. Reload and try again.",
    };
  }

  await setBillUploadSettings(
    { maxFiles, maxFileSizeMb, connectorIds: requested },
    admin.id,
  );
  await recordAudit({
    actorType: "user",
    actorId: admin.id,
    userId: admin.id,
    action: "settings.bill_uploads.updated",
    targetType: "site",
    targetId: "bill_uploads",
    metadata: { maxFiles, maxFileSizeMb, connectorIds: requested },
  });
  revalidatePath("/app/admin/settings");
  revalidatePath("/app/finance", "layout");
  return { ok: true };
}

/** The install-wide switch for alert emails the worker sends. */
export async function saveNotificationSettings(
  formData: FormData,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("settings.notifications.save");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const emailEnabled = formData.get("emailEnabled") === "1";
  await setNotificationSettings({ emailEnabled }, admin.id);
  await recordAudit({
    actorType: "user",
    actorId: admin.id,
    userId: admin.id,
    action: "settings.notifications.updated",
    targetType: "site",
    targetId: "notifications",
    metadata: { emailEnabled },
  });
  revalidatePath("/app/admin/settings");
  return { ok: true };
}

const API_KEY_MAX = 1024;

/**
 * The endpoint a provider talks to: whatever the admin typed for an
 * OpenAI-compatible one, always Anthropic's own for Claude.
 */
function resolveBaseUrl(
  provider: AiProvider,
  typed: unknown,
  stored: AiProviderSettings,
): string | null {
  return provider === "anthropic" ? stored.baseUrl : normalizeBaseUrl(typed);
}

/**
 * The key to talk to `baseUrl` with: the one typed, else the stored one —
 * but only while the endpoint is unchanged. A stored key is never sent to a
 * URL it wasn't saved for, so changing the base URL means typing the key
 * again.
 */
function resolveApiKey(
  typed: string,
  baseUrl: string,
  stored: AiProviderSettings,
): { apiKey: string | null } | { error: string } {
  if (typed) {
    if (typed.length > API_KEY_MAX || /\s/.test(typed)) {
      return { error: "That API key doesn't look right." };
    }
    return { apiKey: typed };
  }
  if (!stored.apiKeyEncrypted) return { apiKey: null };
  if (stored.baseUrl !== baseUrl) {
    return { error: "Enter the API key again for the new base URL." };
  }
  return { apiKey: decryptString(stored.apiKeyEncrypted) };
}

/** The provider's models for the pickers, without saving anything. */
export async function listAiModels(input: {
  provider: string;
  baseUrl: string;
  apiKey: string;
}): Promise<ActionResult<{ models: AiModelOption[] }>> {
  const admin = await requireSiteAdmin("settings.ai.list_models");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const provider = parseAiProvider(input.provider);
  if (!provider) return { ok: false, error: "Pick a provider." };
  const stored = (await getAiSettings()).providers[provider];
  const baseUrl = resolveBaseUrl(provider, input.baseUrl, stored);
  if (!baseUrl) return { ok: false, error: "Enter an http(s) base URL." };
  const key = resolveApiKey(String(input.apiKey ?? "").trim(), baseUrl, stored);
  if ("error" in key) return { ok: false, error: key.error };

  try {
    const models = await listProviderModels(provider, baseUrl, key.apiKey);
    return { ok: true, data: { models } };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof AiModelsError
          ? error.message
          : "Couldn't load models from the provider.",
    };
  }
}

const PROVIDER_LABELS: Record<AiProvider, string> = {
  openrouter: "OpenRouter",
  anthropic: "Claude",
};
const KIND_LABELS: Record<AiModelKind, string> = {
  text: "Text",
  vision: "Vision",
  embedding: "Embeddings",
};

/** One provider's endpoint and key, from fields prefixed with its name. */
function readProvider(
  formData: FormData,
  provider: AiProvider,
  stored: AiProviderSettings,
):
  | {
      settings: AiProviderSettings;
      apiKey: "cleared" | "replaced" | "unchanged";
    }
  | { error: string } {
  const label = PROVIDER_LABELS[provider];
  const baseUrl = resolveBaseUrl(
    provider,
    formData.get(`${provider}.baseUrl`),
    stored,
  );
  if (!baseUrl) return { error: `Enter an http(s) base URL for ${label}.` };

  const typedKey = String(formData.get(`${provider}.apiKey`) ?? "").trim();
  if (formData.get(`${provider}.clearApiKey`) === "1") {
    return {
      settings: { baseUrl, apiKeyEncrypted: null, apiKeyHint: null },
      apiKey: "cleared",
    };
  }
  if (typedKey) {
    const key = resolveApiKey(typedKey, baseUrl, stored);
    if ("error" in key) return { error: key.error };
    return {
      settings: {
        baseUrl,
        apiKeyEncrypted: encryptString(typedKey),
        apiKeyHint: apiKeyHint(typedKey),
      },
      apiKey: "replaced",
    };
  }
  if (stored.apiKeyEncrypted && stored.baseUrl !== baseUrl) {
    return { error: `Enter the ${label} API key again for the new base URL.` };
  }
  return { settings: { ...stored, baseUrl }, apiKey: "unchanged" };
}

/**
 * Both providers' endpoints and encrypted keys, and for each job the
 * provider and model that serve it.
 */
export async function saveAiSettings(
  formData: FormData,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("settings.ai.save");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const stored = await getAiSettings();
  const providers = {} as Record<AiProvider, AiProviderSettings>;
  const keyChanges = {} as Record<AiProvider, string>;
  for (const provider of AI_PROVIDERS) {
    const read = readProvider(formData, provider, stored.providers[provider]);
    if ("error" in read) return { ok: false, error: read.error };
    providers[provider] = read.settings;
    keyChanges[provider] = read.apiKey;
  }

  const models = {} as Record<AiModelKind, AiModelChoice>;
  for (const kind of AI_MODEL_KINDS) {
    const provider = parseAiProvider(formData.get(`${kind}.provider`));
    if (!provider || !providerServes(provider, kind)) {
      return {
        ok: false,
        error: `Pick a provider that offers ${KIND_LABELS[kind].toLowerCase()} models.`,
      };
    }
    const model = normalizeModelId(formData.get(`${kind}.model`));
    if (model && !providers[provider].apiKeyEncrypted) {
      return {
        ok: false,
        error: `${KIND_LABELS[kind]} uses ${PROVIDER_LABELS[provider]}, which has no API key. Add one, or pick the other provider.`,
      };
    }
    models[kind] = { provider, model };
  }

  await setAiSettings({ providers, models }, admin.id);
  await recordAudit({
    actorType: "user",
    actorId: admin.id,
    userId: admin.id,
    action: "settings.ai.updated",
    targetType: "site",
    targetId: "ai",
    metadata: {
      openrouterBaseUrl: providers.openrouter.baseUrl,
      apiKeys: keyChanges,
      models,
    },
  });
  revalidatePath("/app/admin/settings");
  revalidatePath("/app/finance", "layout");
  return { ok: true };
}

/** The admin's switch for web search; where it goes is set in the env. */
export async function saveWebSearchSettings(
  formData: FormData,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("settings.web_search.save");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const enabled = formData.get("enabled") === "1";
  await setWebSearchSettings({ enabled }, admin.id);
  await recordAudit({
    actorType: "user",
    actorId: admin.id,
    userId: admin.id,
    action: "settings.web_search.updated",
    targetType: "site",
    targetId: "web_search",
    metadata: { enabled },
  });
  revalidatePath("/app/admin/settings");
  revalidatePath("/app/finance", "layout");
  return { ok: true };
}

/** The site-wide "Families" switch. Off hides the feature for everyone
 * without deleting a family, a mark or a grant. */
export async function saveFamilySettings(
  formData: FormData,
): Promise<ActionResult> {
  const result = await setSiteFamiliesEnabled(formData.get("enabled") === "1");
  if (!result.ok) return result;
  revalidatePath("/app/admin/settings");
  revalidatePath("/app", "layout");
  return { ok: true };
}

/** The sign-up switch as an admin sees it, for the assistant and MCP. */
export async function readSignupSettings(): Promise<
  ActionResult<{ enabled: boolean; googleSignIn: boolean }>
> {
  const admin = await requireSiteAdmin("settings.signup.read");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };
  const { enabled } = await getSignupSettings();
  return {
    ok: true,
    data: { enabled, googleSignIn: googleSignInConfigured(process.env) },
  };
}

/** The site-wide sign-up switch: whether people may create their own account
 * with email and password or Google. Off (the default) still lets everyone
 * who has an account sign in, and admins still create accounts. */
export async function saveSignupSettings(
  formData: FormData,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("settings.signup.save");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const enabled = formData.get("enabled") === "1";
  const before = await getSignupSettings();
  await setSignupSettings({ enabled }, admin.id);
  await recordAudit({
    actorType: "user",
    actorId: admin.id,
    userId: admin.id,
    action: "settings.signup.updated",
    targetType: "site",
    targetId: "signup",
    metadata: { enabled, was: before.enabled },
  });
  revalidatePath("/app/admin/settings");
  return { ok: true };
}

/** One search against the SearXNG the environment names, switch or not. */
export async function testWebSearch(): Promise<
  ActionResult<{ results: number; first: string | null }>
> {
  const admin = await requireSiteAdmin("settings.web_search.test");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const read = parseWebSearchEnv(process.env);
  if ("problem" in read) {
    return { ok: false, error: WEB_SEARCH_ENV_PROBLEMS[read.problem] };
  }
  try {
    const answer = await searchWeb(read.target, {
      query: "Reserve Bank of India",
    });
    return {
      ok: true,
      data: {
        results: answer.results.length,
        first: answer.results[0]?.title || null,
      },
    };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof WebSearchError
          ? error.message
          : "Couldn't reach the search server.",
    };
  }
}

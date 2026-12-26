"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/actions";
import { ADMIN_DENIED_ERROR, requireSiteAdmin } from "@/lib/admin/guard";
import {
  AiModelsError,
  checkProviderConnection,
  listProviderModels,
} from "@/lib/ai/models";
import { searchWeb, WebSearchError } from "@/lib/ai/web-search";
import { recordAudit } from "@/lib/audit";
import { decryptString, encryptString } from "@/lib/crypto/secretbox";
import { db } from "@/lib/db";
import { connectors } from "@/lib/db/schema/connectors";
import { setSiteFamiliesEnabled } from "@/lib/family/service";
import { BILL_CONNECTOR_TYPES } from "@/lib/finance/attachments";
import {
  AI_MODEL_KINDS,
  type AiModelKind,
  type AiModelOption,
  type AiProvider,
  type AiProviderSettings,
  apiKeyHint,
  isCustomProvider,
  normalizeBaseUrl,
  normalizeModelId,
  parseAiProvider,
  providerIds,
  providerLabel,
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
  setBillUploadSettings,
  setNotificationSettings,
  setSignupSettings,
  setWebSearchSettings,
  updateAiSettings,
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
 * OpenAI and Claude always use their own endpoints.
 */
function resolveBaseUrl(
  provider: AiProvider,
  typed: unknown,
  stored: AiProviderSettings,
): string | null {
  return provider === "openrouter" || isCustomProvider(provider)
    ? normalizeBaseUrl(typed)
    : stored.baseUrl;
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

type ProviderInput = { provider: string; baseUrl: string; apiKey: string };

async function providerConnection(
  input: ProviderInput,
  action: string,
): Promise<
  ActionResult<{ provider: AiProvider; baseUrl: string; apiKey: string | null }>
> {
  const admin = await requireSiteAdmin(action);
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };
  const provider = parseAiProvider(input.provider);
  if (!provider) return { ok: false, error: "Pick a provider." };
  const stored = (await getAiSettings()).providers[provider];
  if (!stored) return { ok: false, error: "Unknown provider." };
  const baseUrl = resolveBaseUrl(provider, input.baseUrl, stored);
  if (!baseUrl) return { ok: false, error: "Enter an http(s) base URL." };
  const key = resolveApiKey(String(input.apiKey ?? "").trim(), baseUrl, stored);
  if ("error" in key) return { ok: false, error: key.error };

  return { ok: true, data: { provider, baseUrl, apiKey: key.apiKey } };
}

export async function testAiConnection(
  input: ProviderInput,
): Promise<ActionResult<{ message: string }>> {
  try {
    const connection = await providerConnection(
      input,
      "settings.ai.test_connection",
    );
    if (!connection.ok) return connection;
    const { provider, baseUrl, apiKey } = connection.data;
    if (!apiKey)
      return { ok: false, error: "Enter an API key to test the connection." };
    const message = await checkProviderConnection(provider, baseUrl, apiKey);
    return { ok: true, data: { message } };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof AiModelsError
          ? error.message
          : "Couldn’t test the connection. Check the endpoint and try again.",
    };
  }
}

/** The provider's models for the pickers, without saving anything. */
export async function listAiModels(
  input: ProviderInput,
): Promise<ActionResult<{ models: AiModelOption[] }>> {
  const connection = await providerConnection(input, "settings.ai.list_models");
  if (!connection.ok) return connection;
  const { provider, baseUrl, apiKey } = connection.data;
  try {
    const models = await listProviderModels(provider, baseUrl, apiKey);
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

const KIND_LABELS: Record<AiModelKind, string> = {
  text: "Text",
  vision: "Vision",
  embedding: "Embeddings",
};

async function editAiSettings(
  edit: Parameters<typeof updateAiSettings>[1],
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("settings.ai.save");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };
  const result = await updateAiSettings(admin.id, edit);
  if ("error" in result) return { ok: false, error: result.error };
  await recordAudit({
    actorType: "user",
    actorId: admin.id,
    userId: admin.id,
    action: "settings.ai.updated",
    targetType: "site",
    targetId: "ai",
    metadata: result.metadata,
  });
  revalidatePath("/app/admin/settings");
  revalidatePath("/app/finance", "layout");
  return { ok: true };
}

export async function addAiProvider(data: FormData): Promise<ActionResult> {
  return saveCustomProvider(data, false);
}

export async function editAiProvider(data: FormData): Promise<ActionResult> {
  return saveCustomProvider(data, true);
}

function saveCustomProvider(
  data: FormData,
  editing: boolean,
): Promise<ActionResult> {
  return editAiSettings(({ providers }) => {
    const provider = editing
      ? data.get("provider")
      : `custom-${crypto.randomUUID()}`;
    if (!isCustomProvider(provider) || (editing && !providers[provider]))
      return { error: "Choose an existing custom provider." };
    const stored = providers[provider];
    const name = data.has("name")
      ? String(data.get("name")).trim()
      : stored?.name;
    if (!name || name.length > 60)
      return { error: "Enter a provider name of up to 60 characters." };
    if (
      providerIds(providers).some(
        (id) =>
          id !== provider &&
          providerLabel(id, providers[id]).toLowerCase() === name.toLowerCase(),
      )
    )
      return { error: "That provider name is already in use." };
    const baseUrl = data.has("baseUrl")
      ? normalizeBaseUrl(data.get("baseUrl"))
      : stored?.baseUrl;
    if (!baseUrl)
      return {
        error:
          "Enter an HTTP or HTTPS API base URL without credentials, query or fragment.",
      };
    const typed = String(data.get("apiKey") ?? "").trim();
    if (stored?.apiKeyEncrypted && stored.baseUrl !== baseUrl && !typed)
      return {
        error:
          "Enter a key for the new base URL or remove the saved key first.",
      };
    if (typed) {
      const key = resolveApiKey(
        typed,
        baseUrl,
        stored ?? { baseUrl, apiKeyEncrypted: null, apiKeyHint: null },
      );
      if ("error" in key) return key;
    }
    providers[provider] = {
      name,
      baseUrl,
      apiKeyEncrypted: typed
        ? encryptString(typed)
        : (stored?.apiKeyEncrypted ?? null),
      apiKeyHint: typed ? apiKeyHint(typed) : (stored?.apiKeyHint ?? null),
    };
    return {
      metadata: {
        provider,
        name,
        baseUrl,
        change: editing ? "provider_edited" : "provider_added",
        keyReplaced: !!typed,
      },
    };
  });
}

export async function removeAiProvider(data: FormData): Promise<ActionResult> {
  return editAiSettings(({ providers, models }) => {
    const provider = data.get("provider");
    if (!isCustomProvider(provider) || !providers[provider])
      return { error: "Choose an existing custom provider." };
    if (
      AI_MODEL_KINDS.some(
        (kind) => models[kind].provider === provider && models[kind].model,
      )
    )
      return {
        error:
          "Switch or clear this provider’s models and save your choices before removing it.",
      };
    for (const kind of AI_MODEL_KINDS) {
      if (models[kind].provider === provider)
        models[kind] = { provider: "openrouter", model: null };
    }
    delete providers[provider];
    return { metadata: { provider, change: "provider_removed" } };
  });
}

export async function saveAiKey(data: FormData): Promise<ActionResult> {
  return editAiSettings(({ providers }) => {
    const provider = parseAiProvider(data.get("provider"));
    if (!provider || !providers[provider]) return { error: "Pick a provider." };
    const stored = providers[provider];
    const baseUrl = resolveBaseUrl(provider, data.get("baseUrl"), stored);
    if (!baseUrl) return { error: "Enter an http(s) base URL." };
    const typed = String(data.get("apiKey") ?? "").trim();
    if (!typed) return { error: "Enter an API key." };
    const key = resolveApiKey(typed, baseUrl, stored);
    if ("error" in key) return key;
    providers[provider] = {
      ...stored,
      baseUrl,
      apiKeyEncrypted: encryptString(typed),
      apiKeyHint: apiKeyHint(typed),
    };
    return { metadata: { provider, baseUrl, change: "key_saved" } };
  });
}

export async function removeAiKey(data: FormData): Promise<ActionResult> {
  return editAiSettings(({ providers }) => {
    const provider = parseAiProvider(data.get("provider"));
    if (!provider || !providers[provider]) return { error: "Pick a provider." };
    providers[provider] = {
      ...providers[provider],
      apiKeyEncrypted: null,
      apiKeyHint: null,
    };
    return { metadata: { provider, change: "key_removed" } };
  });
}

/** Only submitted jobs change. A job paused by key removal keeps its selection. */
export async function saveAiSettings(data: FormData): Promise<ActionResult> {
  return editAiSettings(({ providers, models }) => {
    for (const kind of AI_MODEL_KINDS) {
      if (!data.has(`${kind}.provider`) && !data.has(`${kind}.model`)) continue;
      const provider = parseAiProvider(data.get(`${kind}.provider`));
      if (
        !provider ||
        !providers[provider] ||
        !providerServes(provider, kind)
      ) {
        return {
          error: `Pick a provider that offers ${KIND_LABELS[kind].toLowerCase()} models.`,
        };
      }
      const model = normalizeModelId(data.get(`${kind}.model`));
      if (models[kind].provider === provider && models[kind].model === model)
        continue;
      if (model && !providers[provider].apiKeyEncrypted) {
        return {
          error: `Save a ${providerLabel(provider, providers[provider])} API key before using it for ${KIND_LABELS[kind].toLowerCase()}.`,
        };
      }
      models[kind] = { provider, model };
    }
    return { metadata: { models } };
  });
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

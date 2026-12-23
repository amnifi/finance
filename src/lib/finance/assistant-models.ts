import { AiModelsError, listProviderModels } from "@/lib/ai/models";
import type { AiProvider } from "@/lib/settings/ai";
import {
  type AiProviderAccess,
  type AiTarget,
  getAiProviderAccess,
  getAiSettings,
} from "@/lib/settings/store";

/**
 * The models the assistant may run on: the text models of every provider a
 * site admin has given a key, that can call tools (the assistant can't work
 * without them). A conversation names one of these, or none to follow the
 * install's text model. Server-only.
 */

export const PROVIDER_LABEL: Record<AiProvider, string> = {
  openrouter: "OpenRouter",
  anthropic: "Claude",
};

export type AssistantModel = { id: string; name: string | null };

export type AssistantProviderModels = {
  provider: AiProvider;
  label: string;
  models: AssistantModel[];
  /** Set when the provider's list couldn't be read. */
  error?: string;
};

export type AssistantModelChoice = { provider: AiProvider; model: string };

/** Listing a provider's models is slow and changes rarely. */
const CACHE_MS = 10 * 60_000;
const cache = new Map<
  string,
  { at: number; models: AssistantModel[] | Promise<AssistantModel[]> }
>();

async function toolModels(access: AiProviderAccess): Promise<AssistantModel[]> {
  // The key's tail is part of the cache key, so a new key reads afresh.
  const key = `${access.provider}|${access.baseUrl}|${access.apiKey.slice(-6)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.models;
  const loading = listProviderModels(
    access.provider,
    access.baseUrl,
    access.apiKey,
  ).then((options) =>
    options
      // A server that doesn't say is given the benefit of the doubt.
      .filter((o) => o.kinds.includes("text") && o.tools !== false)
      .map((o) => ({ id: o.id, name: o.name })),
  );
  cache.set(key, { at: Date.now(), models: loading });
  try {
    const models = await loading;
    cache.set(key, { at: Date.now(), models });
    return models;
  } catch (error) {
    cache.delete(key);
    throw error;
  }
}

export async function listAssistantModels(): Promise<{
  /** What a conversation with no choice runs on. */
  fallback: AssistantModelChoice | null;
  providers: AssistantProviderModels[];
}> {
  const [settings, access] = await Promise.all([
    getAiSettings(),
    getAiProviderAccess(),
  ]);
  const text = settings.models.text;
  const providers = await Promise.all(
    access.map(async (a): Promise<AssistantProviderModels> => {
      const label = PROVIDER_LABEL[a.provider];
      try {
        return { provider: a.provider, label, models: await toolModels(a) };
      } catch (error) {
        return {
          provider: a.provider,
          label,
          models: [],
          error:
            error instanceof AiModelsError
              ? error.message
              : `Couldn't list ${label} models.`,
        };
      }
    }),
  );
  return {
    fallback:
      text.model && access.some((a) => a.provider === text.provider)
        ? { provider: text.provider, model: text.model }
        : null,
    providers,
  };
}

/**
 * The model a conversation asked for, ready to call, when its provider
 * still has a key and still lists it. Null otherwise, so a stale or forged
 * choice falls back to the install's text model rather than reaching an
 * arbitrary model id.
 */
export async function resolveAssistantModel(
  choice: AssistantModelChoice | null,
): Promise<AiTarget | null> {
  if (!choice) return null;
  const access = (await getAiProviderAccess()).find(
    (a) => a.provider === choice.provider,
  );
  if (!access) return null;
  const models = await toolModels(access).catch(() => []);
  if (!models.some((m) => m.id === choice.model)) return null;
  return { ...access, model: choice.model };
}

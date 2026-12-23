import Anthropic from "@anthropic-ai/sdk";
import {
  type AiModelOption,
  type AiProvider,
  classifyClaudeModels,
  classifyModels,
} from "@/lib/settings/ai";

const TIMEOUT_MS = 15_000;

export class AiModelsError extends Error {}

async function getList(
  url: string,
  apiKey: string | null,
): Promise<unknown[] | null> {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new AiModelsError("The provider rejected the API key.");
    }
    return null;
  }
  const body = (await response.json().catch(() => null)) as {
    data?: unknown;
  } | null;
  return Array.isArray(body?.data) ? body.data : null;
}

/** Anthropic's models, newest first, as the API lists them. */
async function listClaudeModels(apiKey: string): Promise<AiModelOption[]> {
  const client = new Anthropic({ apiKey, timeout: TIMEOUT_MS, maxRetries: 1 });
  try {
    const models: Anthropic.ModelInfo[] = [];
    for await (const model of client.models.list({ limit: 1000 })) {
      models.push(model);
    }
    return classifyClaudeModels(models);
  } catch (error) {
    if (
      error instanceof Anthropic.AuthenticationError ||
      error instanceof Anthropic.PermissionDeniedError
    ) {
      throw new AiModelsError("Anthropic rejected the API key.");
    }
    if (error instanceof Anthropic.APIConnectionError) {
      throw new AiModelsError("Couldn't reach Anthropic.");
    }
    throw new AiModelsError("Anthropic didn't return a model list.");
  }
}

/**
 * The provider's models, sorted into the pickers. Claude needs a key to list
 * anything; an OpenAI-compatible server may answer without one.
 */
export async function listProviderModels(
  provider: AiProvider,
  baseUrl: string,
  apiKey: string | null,
): Promise<AiModelOption[]> {
  if (provider === "anthropic") {
    if (!apiKey) {
      throw new AiModelsError("Enter an Anthropic API key to list models.");
    }
    return listClaudeModels(apiKey);
  }
  return listCompatibleModels(baseUrl, apiKey);
}

/**
 * An OpenAI-compatible provider's models, sorted into the text, vision and
 * embedding pickers.
 * `GET /models` is the OpenAI-compatible listing; OpenRouter leaves embedding
 * models out of it and serves them from `/embeddings/models`, which other
 * providers simply 404, so that one is best effort.
 */
async function listCompatibleModels(
  baseUrl: string,
  apiKey: string | null,
): Promise<AiModelOption[]> {
  let models: unknown[] | null;
  try {
    const [chat, embeddings] = await Promise.all([
      getList(`${baseUrl}/models`, apiKey),
      getList(`${baseUrl}/embeddings/models`, apiKey).catch(() => null),
    ]);
    models = chat ? [...chat, ...(embeddings ?? [])] : null;
  } catch (error) {
    if (error instanceof AiModelsError) throw error;
    throw new AiModelsError("Couldn't reach the provider. Check the base URL.");
  }
  if (!models) {
    throw new AiModelsError(
      "The provider didn't return a model list. Check the base URL.",
    );
  }
  return classifyModels(models);
}

/**
 * The install-wide AI setup. Two providers: `openrouter`, any endpoint that
 * speaks the OpenAI API (OpenRouter by default), and `anthropic`, Claude
 * through Anthropic's own API. Each holds only its endpoint and key. Every
 * job (text, vision, embeddings) then names its own provider and model, so
 * text can run on OpenRouter while vision runs on Claude. Pure: the stored
 * jsonb goes through `parseAiSettings`, so a missing row or a hand-edited
 * value reads as something valid.
 *
 * API keys are stored only as secretbox envelopes (`lib/crypto/secretbox`)
 * and never leave the server. Pages get `AiSettingsView`, which says whether
 * a key is set and shows its last four characters, nothing more.
 */

export const AI_SETTINGS_KEY = "ai.provider";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";

export const AI_PROVIDERS = ["openrouter", "anthropic"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const AI_MODEL_KINDS = ["text", "vision", "embedding"] as const;
export type AiModelKind = (typeof AI_MODEL_KINDS)[number];

/** Anthropic has no embeddings API, so Claude can't serve that job. */
export const AI_PROVIDER_KINDS: Record<AiProvider, readonly AiModelKind[]> = {
  openrouter: AI_MODEL_KINDS,
  anthropic: ["text", "vision"],
};

export function providerServes(provider: AiProvider, kind: AiModelKind) {
  return AI_PROVIDER_KINDS[provider].includes(kind);
}

export type AiProviderSettings = {
  /** API root, without a trailing slash, e.g. `.../api/v1`. */
  baseUrl: string;
  /** secretbox envelope of the API key, or null when none is set. */
  apiKeyEncrypted: string | null;
  /** Last four characters of the key, so an admin can tell which one it is. */
  apiKeyHint: string | null;
};

/** One job's model and the provider that serves it. */
export type AiModelChoice = { provider: AiProvider; model: string | null };

export type AiSettings = {
  providers: Record<AiProvider, AiProviderSettings>;
  models: Record<AiModelKind, AiModelChoice>;
};

/** What a page may see of one provider: everything except the key itself. */
export type AiProviderSettingsView = Omit<
  AiProviderSettings,
  "apiKeyEncrypted"
> & { hasApiKey: boolean };

export type AiSettingsView = {
  providers: Record<AiProvider, AiProviderSettingsView>;
  models: Record<AiModelKind, AiModelChoice>;
};

export const DEFAULT_AI_SETTINGS: AiSettings = {
  providers: {
    openrouter: {
      baseUrl: OPENROUTER_BASE_URL,
      apiKeyEncrypted: null,
      apiKeyHint: null,
    },
    anthropic: {
      baseUrl: ANTHROPIC_BASE_URL,
      apiKeyEncrypted: null,
      apiKeyHint: null,
    },
  },
  models: {
    text: { provider: "openrouter", model: null },
    vision: { provider: "openrouter", model: null },
    embedding: { provider: "openrouter", model: null },
  },
};

const MODEL_ID_MAX = 200;

function optionalString(value: unknown, max = MODEL_ID_MAX): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}

/**
 * An `http(s)` URL with no trailing slash, or null. Credentials in the URL
 * and other schemes are refused: the key is sent to whatever this names.
 */
export function normalizeBaseUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return url.toString().replace(/\/+$/, "");
}

export function normalizeModelId(value: unknown): string | null {
  return optionalString(value);
}

function parseProviderSettings(
  value: unknown,
  provider: AiProvider,
): AiProviderSettings {
  const raw = (value ?? {}) as Partial<
    Record<keyof AiProviderSettings, unknown>
  >;
  const fallback = DEFAULT_AI_SETTINGS.providers[provider];
  return {
    // Claude is always Anthropic's own endpoint: the key is never sent
    // anywhere else.
    baseUrl:
      provider === "anthropic"
        ? fallback.baseUrl
        : (normalizeBaseUrl(raw.baseUrl) ?? fallback.baseUrl),
    apiKeyEncrypted: optionalString(raw.apiKeyEncrypted, 4096),
    apiKeyHint: optionalString(raw.apiKeyHint, 8),
  };
}

export function parseAiProvider(value: unknown): AiProvider | null {
  return AI_PROVIDERS.find((p) => p === value) ?? null;
}

/** An unknown provider, or one that can't serve the job, drops the choice. */
function parseChoice(value: unknown, kind: AiModelKind): AiModelChoice {
  const raw = (value ?? {}) as { provider?: unknown; model?: unknown };
  const provider = parseAiProvider(raw.provider);
  return provider && providerServes(provider, kind)
    ? { provider, model: optionalString(raw.model) }
    : DEFAULT_AI_SETTINGS.models[kind];
}

export function parseAiSettings(value: unknown): AiSettings {
  const raw = (value ?? {}) as Record<string, unknown>;
  // Before Claude was offered the row held one OpenAI-compatible provider
  // flat: its endpoint, key and a model per job. Read that as OpenRouter.
  if (!("providers" in raw)) {
    return {
      providers: {
        openrouter: parseProviderSettings(raw, "openrouter"),
        anthropic: DEFAULT_AI_SETTINGS.providers.anthropic,
      },
      models: {
        text: parseChoice(
          { provider: "openrouter", model: raw.textModel },
          "text",
        ),
        vision: parseChoice(
          { provider: "openrouter", model: raw.visionModel },
          "vision",
        ),
        embedding: parseChoice(
          { provider: "openrouter", model: raw.embeddingModel },
          "embedding",
        ),
      },
    };
  }
  const providers = (raw.providers ?? {}) as Record<string, unknown>;
  const models = (raw.models ?? {}) as Record<string, unknown>;
  return {
    providers: {
      openrouter: parseProviderSettings(providers.openrouter, "openrouter"),
      anthropic: parseProviderSettings(providers.anthropic, "anthropic"),
    },
    models: {
      text: parseChoice(models.text, "text"),
      vision: parseChoice(models.vision, "vision"),
      embedding: parseChoice(models.embedding, "embedding"),
    },
  };
}

function toProviderView(settings: AiProviderSettings): AiProviderSettingsView {
  const { apiKeyEncrypted, ...rest } = settings;
  return { ...rest, hasApiKey: apiKeyEncrypted !== null };
}

export function toAiSettingsView(settings: AiSettings): AiSettingsView {
  return {
    providers: {
      openrouter: toProviderView(settings.providers.openrouter),
      anthropic: toProviderView(settings.providers.anthropic),
    },
    models: settings.models,
  };
}

export function apiKeyHint(apiKey: string): string {
  return apiKey.slice(-4);
}

export type AiModelOption = {
  id: string;
  name: string | null;
  /** Which pickers list it. */
  kinds: AiModelKind[];
  /**
   * Whether it can call tools, when the provider says: OpenRouter lists each
   * model's supported parameters; a bare OpenAI-compatible server doesn't,
   * and every Claude model can.
   */
  tools?: boolean;
};

type RawModel = {
  id?: unknown;
  name?: unknown;
  architecture?: {
    input_modalities?: unknown;
    output_modalities?: unknown;
  };
  supported_parameters?: unknown;
};

function stringList(value: unknown): string[] | null {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : null;
}

/**
 * Sorts a `/models` listing into the three pickers. OpenRouter describes each
 * model's modalities, so those decide; a plain OpenAI-compatible server lists
 * bare ids, so the name is the only hint: anything with "embed" in it is an
 * embedding model and everything else is offered for both text and vision.
 */
export function classifyModel(raw: RawModel): AiModelOption | null {
  const id = normalizeModelId(raw.id);
  if (!id) return null;
  const name = optionalString(raw.name, 300);
  const input = stringList(raw.architecture?.input_modalities);
  const output = stringList(raw.architecture?.output_modalities);
  const parameters = stringList(raw.supported_parameters);
  const tools = parameters ? { tools: parameters.includes("tools") } : {};

  if (input && output) {
    const kinds: AiModelKind[] = [];
    if (output.includes("embeddings")) kinds.push("embedding");
    if (output.includes("text")) {
      kinds.push("text");
      if (input.includes("image")) kinds.push("vision");
    }
    return kinds.length ? { id, name, kinds, ...tools } : null;
  }

  return /embed/i.test(id)
    ? { id, name, kinds: ["embedding"], ...tools }
    : { id, name, kinds: ["text", "vision"], ...tools };
}

/** Classified, de-duplicated and sorted by id. */
export function classifyModels(raws: unknown[]): AiModelOption[] {
  const byId = new Map<string, AiModelOption>();
  for (const raw of raws) {
    if (!raw || typeof raw !== "object") continue;
    const option = classifyModel(raw as RawModel);
    if (!option) continue;
    const existing = byId.get(option.id);
    byId.set(
      option.id,
      existing
        ? {
            ...existing,
            kinds: [...new Set([...existing.kinds, ...option.kinds])],
          }
        : option,
    );
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

type RawClaudeModel = {
  id?: unknown;
  display_name?: unknown;
  capabilities?: { image_input?: { supported?: unknown } } | null;
};

/**
 * Sorts Anthropic's `/v1/models` listing into the text and vision pickers.
 * Every Claude model writes text; `capabilities` says which read images, and
 * a model listed without capabilities is offered for both.
 */
export function classifyClaudeModels(raws: RawClaudeModel[]): AiModelOption[] {
  const options: AiModelOption[] = [];
  for (const raw of raws) {
    const id = normalizeModelId(raw.id);
    if (!id) continue;
    const vision = raw.capabilities?.image_input?.supported !== false;
    options.push({
      id,
      name: optionalString(raw.display_name, 300),
      kinds: vision ? ["text", "vision"] : ["text"],
      tools: true,
    });
  }
  return options;
}

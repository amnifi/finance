import { describe, expect, it } from "vitest";
import {
  ANTHROPIC_BASE_URL,
  classifyClaudeModels,
  classifyModels,
  DEFAULT_AI_SETTINGS,
  normalizeBaseUrl,
  OPENROUTER_BASE_URL,
  parseAiSettings,
  toAiSettingsView,
} from "./ai";

describe("parseAiSettings", () => {
  it("defaults to OpenRouter with nothing chosen", () => {
    const settings = parseAiSettings(undefined);
    expect(settings).toEqual(DEFAULT_AI_SETTINGS);
    expect(settings.providers.openrouter.baseUrl).toBe(OPENROUTER_BASE_URL);
    expect(settings.providers.anthropic.baseUrl).toBe(ANTHROPIC_BASE_URL);
    expect(settings.models.text).toEqual({
      provider: "openrouter",
      model: null,
    });
  });

  it("drops junk and keeps valid fields", () => {
    expect(
      parseAiSettings({
        providers: {
          openrouter: { baseUrl: "ftp://example.com", apiKeyEncrypted: 42 },
        },
        models: {
          text: { provider: "openrouter", model: "  openai/gpt-5  " },
          vision: { provider: "nope", model: "x" },
        },
      }),
    ).toEqual({
      ...DEFAULT_AI_SETTINGS,
      models: {
        ...DEFAULT_AI_SETTINGS.models,
        text: { provider: "openrouter", model: "openai/gpt-5" },
      },
    });
  });

  it("reads the old flat row as OpenRouter for every job", () => {
    const settings = parseAiSettings({
      baseUrl: "https://api.openai.com/v1",
      apiKeyEncrypted: "envelope",
      apiKeyHint: "abcd",
      textModel: "gpt-4o",
      embeddingModel: "text-embedding-3-small",
    });
    expect(settings.providers.openrouter).toEqual({
      baseUrl: "https://api.openai.com/v1",
      apiKeyEncrypted: "envelope",
      apiKeyHint: "abcd",
    });
    expect(settings.providers.anthropic).toEqual(
      DEFAULT_AI_SETTINGS.providers.anthropic,
    );
    expect(settings.models).toEqual({
      text: { provider: "openrouter", model: "gpt-4o" },
      vision: { provider: "openrouter", model: null },
      embedding: { provider: "openrouter", model: "text-embedding-3-small" },
    });
  });

  it("mixes providers per job", () => {
    const settings = parseAiSettings({
      providers: {},
      models: {
        text: { provider: "openrouter", model: "openai/gpt-5" },
        vision: { provider: "anthropic", model: "claude-opus-5-5" },
      },
    });
    expect(settings.models.text.provider).toBe("openrouter");
    expect(settings.models.vision).toEqual({
      provider: "anthropic",
      model: "claude-opus-5-5",
    });
  });

  it("pins Claude to Anthropic's endpoint and never to embeddings", () => {
    const settings = parseAiSettings({
      providers: { anthropic: { baseUrl: "https://evil.example.com" } },
      models: { embedding: { provider: "anthropic", model: "something" } },
    });
    expect(settings.providers.anthropic.baseUrl).toBe(ANTHROPIC_BASE_URL);
    expect(settings.models.embedding).toEqual({
      provider: "openrouter",
      model: null,
    });
  });
});

describe("normalizeBaseUrl", () => {
  it("strips a trailing slash", () => {
    expect(normalizeBaseUrl("https://api.openai.com/v1/")).toBe(
      "https://api.openai.com/v1",
    );
  });

  it("refuses other schemes and embedded credentials", () => {
    expect(normalizeBaseUrl("file:///etc/passwd")).toBeNull();
    expect(normalizeBaseUrl("https://user:pw@example.com/v1")).toBeNull();
    expect(normalizeBaseUrl("not a url")).toBeNull();
  });
});

describe("toAiSettingsView", () => {
  it("never carries the encrypted key", () => {
    const view = toAiSettingsView({
      ...DEFAULT_AI_SETTINGS,
      providers: {
        ...DEFAULT_AI_SETTINGS.providers,
        anthropic: {
          ...DEFAULT_AI_SETTINGS.providers.anthropic,
          apiKeyEncrypted: "secret",
          apiKeyHint: "abcd",
        },
      },
    });
    expect(view.providers.anthropic).not.toHaveProperty("apiKeyEncrypted");
    expect(view.providers.anthropic.hasApiKey).toBe(true);
    expect(view.providers.openrouter.hasApiKey).toBe(false);
  });
});

describe("classifyModels", () => {
  it("uses OpenRouter modalities", () => {
    const models = classifyModels([
      {
        id: "a/text",
        architecture: {
          input_modalities: ["text"],
          output_modalities: ["text"],
        },
      },
      {
        id: "b/vision",
        architecture: {
          input_modalities: ["text", "image"],
          output_modalities: ["text"],
        },
      },
      {
        id: "c/embed",
        architecture: {
          input_modalities: ["text"],
          output_modalities: ["embeddings"],
        },
      },
      {
        id: "d/image-gen",
        architecture: {
          input_modalities: ["text"],
          output_modalities: ["image"],
        },
      },
    ]);
    expect(models.map((m) => [m.id, m.kinds])).toEqual([
      ["a/text", ["text"]],
      ["b/vision", ["text", "vision"]],
      ["c/embed", ["embedding"]],
    ]);
  });

  it("falls back to the id for bare OpenAI listings", () => {
    const models = classifyModels([
      { id: "gpt-4o" },
      { id: "text-embedding-3-small" },
      { id: "gpt-4o" },
      null,
      { id: 7 },
    ]);
    expect(models.map((m) => [m.id, m.kinds])).toEqual([
      ["gpt-4o", ["text", "vision"]],
      ["text-embedding-3-small", ["embedding"]],
    ]);
  });
});

describe("classifyClaudeModels", () => {
  it("keeps the API's order and reads image support", () => {
    const models = classifyClaudeModels([
      {
        id: "claude-opus-5-5",
        display_name: "Claude Opus 5.5",
        capabilities: { image_input: { supported: true } },
      },
      {
        id: "claude-text-only",
        display_name: "Text only",
        capabilities: { image_input: { supported: false } },
      },
      { id: "claude-unknown", display_name: "Unknown", capabilities: null },
      { id: "" },
    ]);
    expect(models.map((m) => [m.id, m.name, m.kinds])).toEqual([
      ["claude-opus-5-5", "Claude Opus 5.5", ["text", "vision"]],
      ["claude-text-only", "Text only", ["text"]],
      ["claude-unknown", "Unknown", ["text", "vision"]],
    ]);
  });
});

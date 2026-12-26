import Anthropic from "@anthropic-ai/sdk";
import { OPENAI_BASE_URL } from "@/lib/settings/ai";
import { type AiTarget, getAiConfig } from "@/lib/settings/store";

/**
 * One chat completion against the install's AI provider: any server that
 * speaks the OpenAI API, or Claude through Anthropic's own. Server-only: the
 * key is read and decrypted here.
 */

/** Reasoning models can think for most of a minute before answering. */
const TIMEOUT_MS = 90_000;

export class AiUnavailableError extends Error {}

const RETRYABLE = new Set([429, 502, 503]);
const RETRIES = 2;
/** Longest wait between retries; a longer ask is reported instead. */
const MAX_WAIT_MS = 10_000;

/**
 * Room for a reasoning model's thinking on top of what the caller expects
 * to read back: providers count those tokens against `max_tokens`, and a
 * model that thinks past the cap answers with nothing at all. Only tokens
 * actually produced are billed, so the headroom costs nothing when unused.
 */
const REASONING_ROOM = 3000;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** `Retry-After` in seconds or as a date, else a short backoff. */
export function retryDelay(header: string | null, attempt: number): number {
  const seconds = Number(header);
  const asked = header
    ? Number.isFinite(seconds)
      ? seconds * 1000
      : Date.parse(header) - Date.now()
    : Number.NaN;
  const wait =
    Number.isFinite(asked) && asked > 0 ? asked : 2000 * 2 ** attempt;
  return Math.min(wait, MAX_WAIT_MS);
}

/** What to tell the person when the provider still says no. */
export function failure(status: number, model: string): string {
  if (status === 401 || status === 403) {
    return "The AI provider rejected the API key.";
  }
  if (status === 429) {
    return model.endsWith(":free")
      ? `${model} is a free model and its rate limit is used up. Wait a minute and try again, or pick a paid model in admin settings.`
      : "The AI provider is rate limiting requests. Wait a minute and try again.";
  }
  if (status === 404) {
    return `The AI provider has no model called ${model} any more. A site admin can pick another in Settings.`;
  }
  if (status === 402) {
    return "The AI provider account is out of credit.";
  }
  if (status >= 500) {
    return "The AI provider is having trouble right now. Try again shortly.";
  }
  return `The AI provider answered ${status}.`;
}

export type ChatMessage = { role: "system" | "user"; content: string };

type ChatOptions = { json?: boolean; maxTokens?: number };

export async function chat(
  messages: ChatMessage[],
  options: ChatOptions = {},
): Promise<string> {
  const target = (await getAiConfig())?.models.text;
  if (!target) {
    throw new AiUnavailableError(
      "No AI model is set up. A site admin can choose one in Settings.",
    );
  }
  return target.provider === "anthropic"
    ? chatClaude(target, target.model, messages, options)
    : chatCompatible(target, target.model, messages, options);
}

/** OpenAI reasoning models reject legacy token limits and fixed sampling. */
export function completionOptions(config: AiTarget, limit: number) {
  return config.provider === "openai" || config.baseUrl === OPENAI_BASE_URL
    ? { max_completion_tokens: limit }
    : { temperature: 0.2, max_tokens: limit };
}

async function chatCompatible(
  config: AiTarget,
  model: string,
  messages: ChatMessage[],
  options: ChatOptions,
): Promise<string> {
  const send = () =>
    fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        ...completionOptions(
          config,
          (options.maxTokens ?? 800) + REASONING_ROOM,
        ),
        // These asks are extraction, not puzzles: thinking only burns the
        // token cap. OpenRouter honors this where a model can switch off.
        ...(config.baseUrl.includes("openrouter.ai")
          ? { reasoning: { enabled: false } }
          : {}),
        ...(options.json ? { response_format: { type: "json_object" } } : {}),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  // A timeout or dropped connection is the provider's trouble, reported
  // like any other, not a crash of the action that asked.
  const request = () =>
    send().catch((error: unknown) => {
      throw new AiUnavailableError(
        error instanceof Error && error.name === "TimeoutError"
          ? `${model} took too long to answer. Try again.`
          : "The AI provider could not be reached.",
      );
    });

  let response = await request();
  // Rate limited or briefly overloaded: wait as asked and try again. Free
  // models on OpenRouter allow only a few requests a minute.
  for (
    let attempt = 0;
    attempt < RETRIES && RETRYABLE.has(response.status);
    attempt++
  ) {
    await sleep(retryDelay(response.headers.get("retry-after"), attempt));
    response = await request();
  }
  if (!response.ok)
    throw new AiUnavailableError(failure(response.status, model));
  const body = (await response.json().catch(() => null)) as {
    choices?: { finish_reason?: unknown; message?: { content?: unknown } }[];
  } | null;
  const choice = body?.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    if (choice?.finish_reason === "length") {
      throw new AiUnavailableError(
        `${model} ran out of room before answering. Try again, or pick a model that thinks less in admin settings.`,
      );
    }
    throw new AiUnavailableError("The AI provider sent back no answer.");
  }
  return content;
}

/**
 * Whether a Claude model takes `effort: "low"`, looked up once per model per
 * process. Current models think by default and some can't be told not to;
 * low effort is how these extraction asks keep thinking short. Older models
 * reject the field, and a failed lookup just leaves it out.
 */
const lowEffort = new Map<string, boolean>();

async function supportsLowEffort(
  client: Anthropic,
  model: string,
): Promise<boolean> {
  const known = lowEffort.get(model);
  if (known !== undefined) return known;
  try {
    const info = await client.models.retrieve(model);
    const supported = info.capabilities?.effort.low.supported === true;
    lowEffort.set(model, supported);
    return supported;
  } catch {
    return false;
  }
}

async function chatClaude(
  config: AiTarget,
  model: string,
  messages: ChatMessage[],
  options: ChatOptions,
): Promise<string> {
  // The SDK retries 429, 529 and 5xx itself, honoring `retry-after`.
  const client = new Anthropic({
    apiKey: config.apiKey,
    timeout: TIMEOUT_MS,
    maxRetries: RETRIES,
  });
  // Claude has no JSON mode; asked plainly, it answers with the object and
  // `parseJsonAnswer` copes with any stray prose. No `temperature` either:
  // current models refuse sampling parameters.
  const system = [
    ...messages.filter((m) => m.role === "system").map((m) => m.content),
    ...(options.json
      ? ["Answer with a single JSON object and nothing else."]
      : []),
  ].join("\n\n");

  let response: Anthropic.Message;
  try {
    response = await client.messages.create({
      model,
      max_tokens: (options.maxTokens ?? 800) + REASONING_ROOM,
      ...(system ? { system } : {}),
      messages: messages
        .filter((m) => m.role === "user")
        .map((m) => ({ role: "user" as const, content: m.content })),
      ...((await supportsLowEffort(client, model))
        ? { output_config: { effort: "low" as const } }
        : {}),
    });
  } catch (error) {
    if (error instanceof Anthropic.APIConnectionTimeoutError) {
      throw new AiUnavailableError(
        `${model} took too long to answer. Try again.`,
      );
    }
    if (error instanceof Anthropic.APIConnectionError) {
      throw new AiUnavailableError("The AI provider could not be reached.");
    }
    if (error instanceof Anthropic.APIError && error.status) {
      throw new AiUnavailableError(failure(error.status, model));
    }
    throw error;
  }

  const content = response.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
  if (!content.trim()) {
    if (response.stop_reason === "max_tokens") {
      throw new AiUnavailableError(
        `${model} ran out of room before answering. Try again, or pick a model that thinks less in admin settings.`,
      );
    }
    if (response.stop_reason === "refusal") {
      throw new AiUnavailableError(`${model} declined to answer this one.`);
    }
    throw new AiUnavailableError("The AI provider sent back no answer.");
  }
  return content;
}

/**
 * Reads the first JSON object out of a model's answer: models asked for JSON
 * still wrap it in prose or a code fence now and then.
 */
export function parseJsonAnswer(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

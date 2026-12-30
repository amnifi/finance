import Anthropic from "@anthropic-ai/sdk";
import { type AiTarget, getAiConfig } from "@/lib/settings/store";
import {
  AiUnavailableError,
  completionOptions,
  failure,
  retryDelay,
} from "./chat";

/**
 * One model turn with tools, against the install's text model: any server
 * that speaks the OpenAI API, or Claude through Anthropic's own. The caller
 * runs the tools and loops; this only translates the conversation to each
 * provider's shape and back. Server-only: the key is read and decrypted here.
 */

const TIMEOUT_MS = 120_000;
const RETRYABLE = new Set([429, 502, 503]);
const RETRIES = 2;
/** Answers here are short, but tool inputs and thinking share the cap. */
const MAX_TOKENS = 16_000;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export type AgentToolCall = {
  id: string;
  name: string;
  input: Record<string, unknown>;
};

export type AgentToolResult = {
  id: string;
  name: string;
  content: string;
  error?: boolean;
};

export type AgentMessage =
  | { role: "user"; text: string }
  | {
      role: "assistant";
      text: string;
      calls: AgentToolCall[];
      /**
       * Claude's content blocks exactly as sent. Current models think by
       * default and expect their thinking blocks back unchanged on the next
       * turn, so a Claude turn is replayed from these, not rebuilt.
       */
      raw?: unknown[];
      /** A form supplied the call. Its result completes the turn locally. */
      dashboard?: boolean;
    }
  | { role: "tool"; results: AgentToolResult[] };

export type AssistantTurn = Extract<AgentMessage, { role: "assistant" }>;

export type AgentToolSpec = {
  name: string;
  description: string;
  /** JSON Schema for the input object. */
  parameters: Record<string, unknown>;
};

/**
 * `chosen` runs the turn on a model picked for this conversation; without
 * it, the install's text model answers.
 */
export async function agentTurn(
  system: string,
  messages: AgentMessage[],
  tools: AgentToolSpec[],
  chosen?: AiTarget | null,
): Promise<AssistantTurn> {
  const target = chosen ?? (await getAiConfig())?.models.text;
  if (!target) {
    throw new AiUnavailableError(
      "No AI model is set up. A site admin can choose one in Settings.",
    );
  }
  return target.provider === "anthropic"
    ? turnClaude(target, system, messages, tools)
    : turnCompatible(target, system, messages, tools);
}

/** A tool call's arguments, or an empty object for anything unreadable. */
export function parseArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

// ------------------------------------------------------- OpenAI-compatible

type CompatibleMessage =
  | { role: "system" | "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

export function toCompatibleMessages(
  system: string,
  messages: AgentMessage[],
): CompatibleMessage[] {
  const out: CompatibleMessage[] = [{ role: "system", content: system }];
  for (const message of messages) {
    if (message.role === "user") {
      out.push({ role: "user", content: message.text });
    } else if (message.role === "assistant") {
      out.push({
        role: "assistant",
        content: message.text || null,
        ...(message.calls.length > 0
          ? {
              tool_calls: message.calls.map((call) => ({
                id: call.id,
                type: "function" as const,
                function: {
                  name: call.name,
                  arguments: JSON.stringify(call.input),
                },
              })),
            }
          : {}),
      });
    } else {
      for (const result of message.results) {
        out.push({
          role: "tool",
          tool_call_id: result.id,
          content: result.content,
        });
      }
    }
  }
  return out;
}

async function turnCompatible(
  config: AiTarget,
  system: string,
  messages: AgentMessage[],
  tools: AgentToolSpec[],
): Promise<AssistantTurn> {
  const model = config.model;
  const send = () =>
    fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: toCompatibleMessages(system, messages),
        tools: tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        })),
        tool_choice: "auto",
        ...completionOptions(config, MAX_TOKENS),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  const request = () =>
    send().catch((error: unknown) => {
      throw new AiUnavailableError(
        error instanceof Error && error.name === "TimeoutError"
          ? `${model} took too long to answer. Try again.`
          : "The AI provider could not be reached.",
      );
    });

  let response = await request();
  for (
    let attempt = 0;
    attempt < RETRIES && RETRYABLE.has(response.status);
    attempt++
  ) {
    await sleep(retryDelay(response.headers.get("retry-after"), attempt));
    response = await request();
  }
  if (!response.ok) {
    // Most of OpenRouter's catalogue can't call tools; it says so with a 404.
    if (response.status === 404 || response.status === 400) {
      const body = await response.text().catch(() => "");
      if (/tool/i.test(body)) {
        throw new AiUnavailableError(
          `${model} can't use tools, which the assistant needs. A site admin can pick another text model in Settings.`,
        );
      }
    }
    throw new AiUnavailableError(failure(response.status, model));
  }
  const body = (await response.json().catch(() => null)) as {
    choices?: {
      finish_reason?: unknown;
      message?: {
        content?: unknown;
        tool_calls?: {
          id?: unknown;
          function?: { name?: unknown; arguments?: unknown };
        }[];
      };
    }[];
  } | null;
  const choice = body?.choices?.[0];
  const text =
    typeof choice?.message?.content === "string" ? choice.message.content : "";
  const calls: AgentToolCall[] = (choice?.message?.tool_calls ?? []).flatMap(
    (call, index) =>
      typeof call.function?.name === "string"
        ? [
            {
              id:
                typeof call.id === "string" && call.id
                  ? call.id
                  : `call_${Date.now()}_${index}`,
              name: call.function.name,
              input: parseArguments(call.function.arguments),
            },
          ]
        : [],
  );
  if (!text.trim() && calls.length === 0) {
    if (choice?.finish_reason === "length") {
      throw new AiUnavailableError(
        `${model} ran out of room before answering. Try again.`,
      );
    }
    throw new AiUnavailableError("The AI provider sent back no answer.");
  }
  return { role: "assistant", text, calls };
}

// ------------------------------------------------------------------ Claude

export function toClaudeMessages(
  messages: AgentMessage[],
): Anthropic.MessageParam[] {
  return messages.map((message): Anthropic.MessageParam => {
    if (message.role === "user") {
      return { role: "user", content: message.text };
    }
    if (message.role === "assistant") {
      if (message.raw && message.raw.length > 0) {
        return {
          role: "assistant",
          content: message.raw as Anthropic.ContentBlockParam[],
        };
      }
      // A turn another provider answered: rebuilt from what it said.
      return {
        role: "assistant",
        content: [
          ...(message.text
            ? [{ type: "text" as const, text: message.text }]
            : []),
          ...message.calls.map((call) => ({
            type: "tool_use" as const,
            id: call.id,
            name: call.name,
            input: call.input,
          })),
        ],
      };
    }
    // Every result of one turn goes back in a single message.
    return {
      role: "user",
      content: message.results.map((result) => ({
        type: "tool_result" as const,
        tool_use_id: result.id,
        content: result.content,
        ...(result.error ? { is_error: true } : {}),
      })),
    };
  });
}

/** Whether a Claude model takes `effort: "low"`, looked up once per model. */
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

async function turnClaude(
  config: AiTarget,
  system: string,
  messages: AgentMessage[],
  tools: AgentToolSpec[],
): Promise<AssistantTurn> {
  const model = config.model;
  const client = new Anthropic({
    apiKey: config.apiKey,
    timeout: TIMEOUT_MS,
    maxRetries: RETRIES,
  });

  let response: Anthropic.Message;
  try {
    response = await client.messages.create({
      model,
      max_tokens: MAX_TOKENS,
      system,
      messages: toClaudeMessages(messages),
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters as Anthropic.Tool.InputSchema,
      })),
      tool_choice: { type: "auto" },
      // Looking up and filing records is routine work: keep thinking short.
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

  if (response.stop_reason === "refusal") {
    throw new AiUnavailableError(`${model} declined to answer this one.`);
  }
  const text = response.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
  const calls = response.content.flatMap((block) =>
    block.type === "tool_use"
      ? [{ id: block.id, name: block.name, input: parseArguments(block.input) }]
      : [],
  );
  if (!text.trim() && calls.length === 0) {
    throw new AiUnavailableError(
      response.stop_reason === "max_tokens"
        ? `${model} ran out of room before answering. Try again.`
        : "The AI provider sent back no answer.",
    );
  }
  if (response.stop_reason === "max_tokens" && calls.length > 0) {
    // A call cut off mid-input would run with half its arguments.
    throw new AiUnavailableError(
      `${model} ran out of room mid-step. Try a smaller ask.`,
    );
  }
  return {
    role: "assistant",
    text,
    calls,
    raw: JSON.parse(JSON.stringify(response.content)),
  };
}

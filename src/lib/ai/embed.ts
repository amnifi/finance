import { providerServes } from "@/lib/settings/ai";
import { type AiTarget, getAiConfig } from "@/lib/settings/store";
import { AiUnavailableError, failure, retryDelay } from "./chat";

/**
 * Embeddings against the install's embedding job: any server that speaks the
 * OpenAI `/embeddings` API. Claude has none, so `lib/settings/ai.ts` never
 * lets that job name Anthropic. Server-only: the key is read and decrypted
 * here.
 */

const TIMEOUT_MS = 60_000;
const RETRYABLE = new Set([429, 502, 503]);
const RETRIES = 2;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The embedding job, ready to call, or null when none is set up. */
export async function embeddingTarget(): Promise<AiTarget | null> {
  const target = (await getAiConfig())?.models.embedding ?? null;
  return target && providerServes(target.provider, "embedding") ? target : null;
}

/**
 * The vectors in an `/embeddings` answer, in the order the inputs were sent.
 * Providers may return `data` out of order, so `index` decides. Null when
 * any input is missing or any vector is malformed: a partial answer is no
 * answer, since the caller pairs each vector with its row by position.
 */
export function parseEmbeddings(body: unknown, count: number) {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return null;
  // Filled, not `new Array(count)`: `some` skips holes.
  const vectors: (number[] | undefined)[] = Array.from({ length: count });
  data.forEach((item: { index?: unknown; embedding?: unknown }, position) => {
    const index = typeof item?.index === "number" ? item.index : position;
    const vector = item?.embedding;
    if (
      index >= 0 &&
      index < count &&
      Array.isArray(vector) &&
      vector.length > 0 &&
      vector.every((v) => typeof v === "number" && Number.isFinite(v))
    ) {
      vectors[index] = vector as number[];
    }
  });
  if (vectors.some((v) => !v)) return null;
  const width = (vectors[0] as number[]).length;
  return vectors.every((v) => v?.length === width)
    ? (vectors as number[][])
    : null;
}

/** One vector per text, in order. Throws `AiUnavailableError`. */
export async function embed(
  target: AiTarget,
  texts: readonly string[],
): Promise<number[][]> {
  if (texts.length === 0) return [];
  const send = () =>
    fetch(`${target.baseUrl}/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${target.apiKey}`,
      },
      body: JSON.stringify({ model: target.model, input: texts }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    }).catch((error: unknown) => {
      throw new AiUnavailableError(
        error instanceof Error && error.name === "TimeoutError"
          ? `${target.model} took too long to answer. Try again.`
          : "The AI provider could not be reached.",
      );
    });

  let response = await send();
  for (
    let attempt = 0;
    attempt < RETRIES && RETRYABLE.has(response.status);
    attempt++
  ) {
    await sleep(retryDelay(response.headers.get("retry-after"), attempt));
    response = await send();
  }
  if (!response.ok) {
    throw new AiUnavailableError(failure(response.status, target.model));
  }
  const vectors = parseEmbeddings(
    await response.json().catch(() => null),
    texts.length,
  );
  if (!vectors) {
    throw new AiUnavailableError(
      `${target.model} did not send back an embedding for every input.`,
    );
  }
  return vectors;
}

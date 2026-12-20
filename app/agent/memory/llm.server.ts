/* ───────────────────────────────────────────────────────────
   OpenRouter calls the memory layer makes: query and memory
   embeddings, and the small JSON tasks behind writing and
   refinement. Server only, key from the environment, never in
   a prompt or a log.

   Every call has a deadline and a typed failure, because the
   chat path must degrade to plain search, and then to the
   bundled notes, rather than wait or throw.
   ─────────────────────────────────────────────────────────── */

const CHAT_ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const EMBEDDING_ENDPOINT = "https://openrouter.ai/api/v1/embeddings";

export const EMBEDDING_DIMENSIONS = 1536;
const DEFAULT_EMBEDDING_MODEL = "openai/text-embedding-3-small";
/* Background work only (writing memories, judging and refining). The chat
   reply itself keeps its own model in api.chat.ts. */
const DEFAULT_TASK_MODEL = "openai/gpt-6-luna";

/* The same boundary api.chat.ts draws: no Anthropic models, no auto-router
   that could pick one silently. */
function allowedModel(configured: string | undefined, fallback: string) {
  const value = configured?.trim();
  if (!value) return fallback;
  if (/anthropic|claude|openrouter\/auto/i.test(value)) return fallback;
  return value;
}

export function openRouterKey() {
  return (
    process.env.PORTFOLIO_OPENROUTER_API_KEY?.trim() ||
    process.env.ALTHERAIL_MODEL_OPENROUTER_API_KEY?.trim() ||
    ""
  );
}

export function embeddingModel() {
  return allowedModel(process.env.PORTFOLIO_EMBEDDING_MODEL, DEFAULT_EMBEDDING_MODEL);
}

export function taskModel() {
  return allowedModel(process.env.PORTFOLIO_MEMORY_MODEL, DEFAULT_TASK_MODEL);
}

function headers(apiKey: string) {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "HTTP-Referer": process.env.PORTFOLIO_SITE_URL ?? "https://haseebarshad.me",
    "X-OpenRouter-Title": "Haseeb Arshad Portfolio Memory",
  };
}

/* Running spend for scripts that must stay under a cap. */
export class SpendMeter {
  spentUsd = 0;
  calls = 0;
  constructor(readonly capUsd = Number.POSITIVE_INFINITY) {}

  add(costUsd: number | undefined) {
    this.calls += 1;
    if (typeof costUsd === "number" && Number.isFinite(costUsd)) this.spentUsd += costUsd;
  }

  assertBudget() {
    if (this.spentUsd >= this.capUsd) {
      throw new Error(`Spend cap reached: $${this.spentUsd.toFixed(4)} of $${this.capUsd.toFixed(2)}.`);
    }
  }
}

async function postJson(url: string, body: unknown, timeoutMs: number, signal?: AbortSignal) {
  const apiKey = openRouterKey();
  if (!apiKey) throw new Error("OpenRouter is not configured.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: headers(apiKey),
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`OpenRouter returned ${response.status}.`);
    }
    return (await response.json()) as Record<string, unknown>;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

type EmbeddingResponse = {
  data?: { index?: number; embedding?: unknown }[];
  usage?: { cost?: number };
};

function validVector(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === EMBEDDING_DIMENSIONS &&
    value.every((item) => typeof item === "number" && Number.isFinite(item))
  );
}

/* Embeds up to 64 texts in one request. Order is preserved by index. */
export async function embedTexts(
  texts: readonly string[],
  options: { timeoutMs?: number; signal?: AbortSignal; meter?: SpendMeter } = {}
) {
  if (!texts.length) return [] as number[][];
  if (texts.length > 64) throw new Error("Embed at most 64 texts per request.");
  options.meter?.assertBudget();
  const body = (await postJson(
    EMBEDDING_ENDPOINT,
    {
      model: embeddingModel(),
      input: texts.map((text) => text.slice(0, 8_000)),
      dimensions: EMBEDDING_DIMENSIONS,
      encoding_format: "float",
      provider: { data_collection: "deny" },
    },
    options.timeoutMs ?? 15_000,
    options.signal
  )) as EmbeddingResponse;
  options.meter?.add(body.usage?.cost);

  const vectors = new Array<number[] | null>(texts.length).fill(null);
  for (const item of body.data ?? []) {
    const index = typeof item.index === "number" ? item.index : -1;
    if (index >= 0 && index < texts.length && validVector(item.embedding)) vectors[index] = item.embedding;
  }
  if (vectors.some((vector) => !vector)) throw new Error("The embedding response was incomplete.");
  return vectors as number[][];
}

/* Query embeddings are cached: the suggested-prompt chips send the same
   questions again and again, and a cache hit costs nothing and no time. */
const queryCache = new Map<string, { vector: number[]; at: number }>();
const QUERY_CACHE_LIMIT = 500;
const QUERY_CACHE_MS = 6 * 60 * 60 * 1000;

export async function embedQuery(text: string, options: { timeoutMs?: number; signal?: AbortSignal } = {}) {
  const key = `${embeddingModel()}\u0000${text.trim().toLowerCase()}`;
  const hit = queryCache.get(key);
  if (hit && Date.now() - hit.at < QUERY_CACHE_MS) {
    queryCache.delete(key);
    queryCache.set(key, hit);
    return hit.vector;
  }
  const [vector] = await embedTexts([text], options);
  queryCache.set(key, { vector, at: Date.now() });
  while (queryCache.size > QUERY_CACHE_LIMIT) {
    const oldest = queryCache.keys().next().value;
    if (oldest === undefined) break;
    queryCache.delete(oldest);
  }
  return vector;
}

/* pgvector's text form: "[0.1,0.2,…]". */
export function vectorLiteral(vector: readonly number[]) {
  return `[${vector.map((value) => (Number.isFinite(value) ? Number(value.toFixed(7)) : 0)).join(",")}]`;
}

type ChatResponse = {
  choices?: { message?: { content?: unknown } }[];
  usage?: { cost?: number };
};

function parseJsonObject(content: unknown): Record<string, unknown> | null {
  if (typeof content !== "string") return null;
  const trimmed = content.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      const parsed = JSON.parse(trimmed.slice(start, end + 1));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
}

export type JsonTask = (input: {
  system: string;
  user: string;
  maxTokens?: number;
}) => Promise<Record<string, unknown> | null>;

/* A JSON task on the background model. Temperature 0, minimal reasoning,
   JSON output, cost reported back to the meter. */
export function openRouterJsonTask(options: { meter?: SpendMeter; timeoutMs?: number; model?: string } = {}): JsonTask {
  return async ({ system, user, maxTokens }) => {
    options.meter?.assertBudget();
    const body = (await postJson(
      CHAT_ENDPOINT,
      {
        model: options.model ?? taskModel(),
        temperature: 0,
        max_tokens: maxTokens ?? 900,
        reasoning: { effort: "minimal" },
        response_format: { type: "json_object" },
        usage: { include: true },
        provider: { data_collection: "deny", allow_fallbacks: true },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      },
      options.timeoutMs ?? 60_000
    )) as ChatResponse;
    options.meter?.add(body.usage?.cost);
    return parseJsonObject(body.choices?.[0]?.message?.content);
  };
}

/* Exported for tests. */
export const __test = { parseJsonObject, allowedModel };

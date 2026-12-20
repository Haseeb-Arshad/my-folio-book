import type { EntityKind, MemoryEntity, MemoryPromptContext, MemoryRecord, MemorySnapshot, RetrievedMemory } from "./types";
import { renderDossier, renderExtras } from "./render";
import { buildRetrievalQuery, detectEntities, type QueryMessage } from "./query";
import { searchSnapshot, vectorCoverage } from "./search";
import { estimateTokens } from "./text";
import { embedQuery, openRouterKey } from "./llm.server";
import { loadSnapshot, searchMemories } from "./store.server";

/* ───────────────────────────────────────────────────────────
   One turn's memory.

   1. The router (unchanged, in prompt.server.ts) still decides
      which sections a question needs. Each section is now built
      from live memory, so owner updates and supersessions apply
      without editing the notes file.
   2. Search by meaning adds the entries the router could not
      have known to include: the cross-topic fact, the
      paraphrased question, the thing added last week. It runs in
      process over the warm snapshot (Postgres's hybrid search is
      the fallback while vectors are still loading).
   3. Every entity that appears brings its rules with it.

   The query embedding is the only network call on the way, so it
   starts first and has a deadline. Without it, no search extras
   are added at all: measured on real data, word matching alone
   ("engineer" against "Lead Truth Engine") is more noise than
   signal. No snapshot means null, and the caller uses the bundled
   notes, which is exactly the pre-memory behavior.
   ─────────────────────────────────────────────────────────── */

/* Measured from the start of the turn. A repeated question costs nothing
   (cached); a new one usually costs a few hundred milliseconds. */
const EMBED_TIMEOUT_MS = 1_500;
/* Only a cold server waits for its first snapshot; later turns never do. */
const SNAPSHOT_TIMEOUT_MS = 2_500;
const SEARCH_TIMEOUT_MS = 1_200;
const SECTION_BUDGET_TOKENS = 8_000;
const EXTRA_BUDGET_TOKENS = 1_200;
const MAX_EXTRAS = 10;

/* From text-embedding-3-small on this corpus: entries that answer a question
   score 0.45 to 0.7, related ones 0.35 to 0.45, noise under 0.3. */
export const SIMILARITY_FLOOR = 0.35;
/* A rare exact word (a book title, a tool name) earns a lower bar. */
export const RARE_TERM_FLOOR = 0.25;
const STRONG_SIMILARITY = 0.5;

/* Which kinds of entity a topic may pull in through search. The personal
   topic is deliberately narrow, as its section routing always was: a music
   question should not come back carrying the employment history. */
const TOPIC_KINDS: Record<string, readonly EntityKind[] | "any" | "none"> = {
  "small-talk": "none",
  contact: "none",
  "current-work": "any",
  projects: ["project", "summary", "employer", "skillset"],
  experience: ["employer", "summary", "project", "education", "skillset"],
  "technical-fit": "any",
  education: ["education", "identity"],
  personal: ["personal", "identity", "other"],
  general: "any",
};

/* Sections memory adds on its own when they exist, for questions about the
   present. "now" is where status updates and recent activity live. */
const TOPIC_EXTRA_ENTITIES: Record<string, readonly string[]> = {
  "current-work": ["now"],
  general: ["now"],
};

function withDeadline<T>(work: Promise<T>, ms: number, label: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), Math.max(0, ms));
    }),
  ]).finally(() => clearTimeout(timer));
}

function sectionKeyMap(entities: readonly MemoryEntity[]) {
  const map = new Map<string, string>();
  for (const entity of entities) {
    map.set(entity.name.toLowerCase(), entity.key);
    if (entity.heading) map.set(entity.heading.toLowerCase(), entity.key);
  }
  return map;
}

/* Is this search hit worth showing? Only meaning decides. */
export function relevant(hit: RetrievedMemory, hasEmbedding: boolean) {
  if (!hasEmbedding || hit.similarity === null) return false;
  if (hit.similarity >= SIMILARITY_FLOOR) return true;
  return Boolean(hit.exactRareTerm) && hit.similarity >= RARE_TERM_FLOOR;
}

export function selectExtras(input: {
  hits: readonly RetrievedMemory[];
  hasEmbedding: boolean;
  topic: string;
  shownEntityKeys: ReadonlySet<string>;
  entities: ReadonlyMap<string, MemoryEntity>;
}) {
  const allowed = TOPIC_KINDS[input.topic] ?? "any";
  if (allowed === "none") return [] as RetrievedMemory[];
  const picked: RetrievedMemory[] = [];
  let tokens = 0;
  for (const hit of input.hits) {
    if (picked.length >= MAX_EXTRAS) break;
    if (hit.kind === "guardrail") continue;
    if (hit.entityKey && input.shownEntityKeys.has(hit.entityKey)) continue;
    if (!relevant(hit, input.hasEmbedding)) continue;
    const kind = hit.entityKey ? input.entities.get(hit.entityKey)?.kind : undefined;
    const strong = hit.similarity !== null && hit.similarity >= STRONG_SIMILARITY;
    if (allowed !== "any" && kind && !allowed.includes(kind) && !strong) continue;
    const cost = estimateTokens(hit.content) + 12;
    if (tokens + cost > EXTRA_BUDGET_TOKENS) continue;
    tokens += cost;
    picked.push(hit);
  }
  return picked;
}

function rulesFor(snapshot: MemorySnapshot, entityKeys: Iterable<string>) {
  const keys = new Set(entityKeys);
  return snapshot.memories.filter((memory) => memory.kind === "guardrail" && memory.entityKey && keys.has(memory.entityKey));
}

export type RetrieveInput = {
  messages: readonly QueryMessage[];
  topic: string;
  /* The routed section titles, e.g. ["Identity and contact", "Work: REMAP AI"]. */
  sectionTitles: readonly string[];
  /* Recent user text the router used, for spotting names memory knows. */
  searchText: string;
  /* Renders a section from the bundled notes when memory has no entity for it. */
  bundledSection: (title: string) => string;
};

/* Seams for tests; production uses Supabase and OpenRouter. */
export type RetrieveDeps = {
  loadSnapshot: () => Promise<MemorySnapshot | null>;
  /* Database search, used only while the snapshot's vectors are loading. */
  search: typeof searchMemories;
  embed: (query: string) => Promise<number[]>;
  semanticEnabled: () => boolean;
};

const defaultDeps: RetrieveDeps = {
  loadSnapshot: () => loadSnapshot(),
  search: searchMemories,
  embed: (query) => embedQuery(query),
  semanticEnabled: () => Boolean(openRouterKey()) && process.env.PORTFOLIO_MEMORY_SEMANTIC?.trim() !== "0",
};

type Settled = { ok: true; vector: number[] } | { ok: false };

export async function retrieveMemoryContext(
  input: RetrieveInput,
  deps: RetrieveDeps = defaultDeps
): Promise<MemoryPromptContext | null> {
  const startedAt = Date.now();
  const degraded: string[] = [];
  const timings: MemoryPromptContext["timings"] = { totalMs: 0 };

  // The embedding is the slowest step, so it starts before anything else.
  // A general question may turn out to be about a project, but both allow
  // search, so the routed topic is enough to decide.
  const searchable = (TOPIC_KINDS[input.topic] ?? "any") !== "none";
  const query = searchable ? buildRetrievalQuery(input.messages) : "";
  const semantic = Boolean(query) && deps.semanticEnabled();
  const embedding: Promise<Settled> | null = semantic
    ? deps.embed(query).then(
        (vector) => ({ ok: true as const, vector }),
        () => ({ ok: false as const })
      )
    : null;
  if (query && !semantic) degraded.push("semantic_off");

  let snapshot: MemorySnapshot | null;
  try {
    snapshot = await withDeadline(deps.loadSnapshot(), SNAPSHOT_TIMEOUT_MS, "snapshot");
  } catch {
    snapshot = null;
  }
  if (!snapshot) return null;

  const entities = new Map(snapshot.entities.map((entity) => [entity.key, entity]));
  const byTitle = sectionKeyMap(snapshot.entities);
  const memoriesByEntity = new Map<string, MemoryRecord[]>();
  for (const memory of snapshot.memories) {
    if (!memory.entityKey) continue;
    memoriesByEntity.set(memory.entityKey, [...(memoriesByEntity.get(memory.entityKey) ?? []), memory]);
  }

  const latestUser = [...input.messages].reverse().find((message) => message.role === "user")?.content ?? "";

  // Names memory knows that the static router does not (a project added
  // last week) still deserve their own section.
  const named = detectEntities(input.searchText, snapshot.entities).filter((key) => memoriesByEntity.has(key));
  let topicOverride: string | undefined;
  if (input.topic === "general") {
    const latestNamed = detectEntities(latestUser, snapshot.entities)
      .map((key) => entities.get(key))
      .filter((entity): entity is MemoryEntity => Boolean(entity));
    if (latestNamed.some((entity) => entity.kind === "project")) topicOverride = "projects";
    else if (latestNamed.some((entity) => entity.kind === "employer")) topicOverride = "experience";
  }
  const topic = topicOverride ?? input.topic;

  // Routed sections first, in the router's order, then named and topical ones.
  const sectionKeys: string[] = [];
  const bundledParts: string[] = [];
  for (const title of input.sectionTitles) {
    const key = byTitle.get(title.toLowerCase());
    if (key && memoriesByEntity.has(key)) {
      if (!sectionKeys.includes(key)) sectionKeys.push(key);
    } else {
      const bundled = input.bundledSection(title);
      if (bundled) bundledParts.push(bundled);
    }
  }
  // Only where the router itself follows names. Personal, education and
  // contact turns keep their narrow sections even if an employer came up
  // two questions ago.
  if (["projects", "experience", "technical-fit", "current-work", "general"].includes(topic)) {
    for (const key of named) if (!sectionKeys.includes(key)) sectionKeys.push(key);
  }
  for (const key of TOPIC_EXTRA_ENTITIES[topic] ?? []) {
    if (memoriesByEntity.has(key) && !sectionKeys.includes(key)) sectionKeys.push(key);
  }

  // Search by meaning.
  let hits: RetrievedMemory[] = [];
  let vector: number[] | null = null;
  if (embedding) {
    try {
      const settled = await withDeadline(embedding, EMBED_TIMEOUT_MS - (Date.now() - startedAt), "embedding");
      if (settled.ok) vector = settled.vector;
      else degraded.push("embedding");
    } catch {
      degraded.push("embedding_slow");
    }
    timings.embedMs = Date.now() - startedAt;
  }
  if (vector) {
    const searchStarted = Date.now();
    if (vectorCoverage(snapshot) >= 0.9) {
      hits = searchSnapshot(snapshot, query, vector, { limit: 24 });
    } else {
      // Vectors still loading on a fresh server: ask Postgres instead.
      try {
        hits = await withDeadline(deps.search(query, vector, { matchCount: 24 }), SEARCH_TIMEOUT_MS, "search");
        degraded.push("vectors_loading");
      } catch {
        degraded.push("search");
      }
    }
    timings.searchMs = Date.now() - searchStarted;
  }

  // Sections, kept inside a budget: the named and routed-first ones stay
  // whole; trailing context sections shrink to their key lines if needed.
  const namedSet = new Set(named);
  const depth = new Map(sectionKeys.map((key) => [key, "full" as "full" | "brief"]));
  const renderSections = () =>
    sectionKeys.map((key) => renderDossier(entities.get(key)!, memoriesByEntity.get(key) ?? [], { depth: depth.get(key) }));
  let sections = renderSections();
  let total = sections.reduce((sum, section) => sum + estimateTokens(section.text), 0);
  for (let index = sectionKeys.length - 1; index >= 0 && total > SECTION_BUDGET_TOKENS; index -= 1) {
    const key = sectionKeys[index];
    if (namedSet.has(key) || index < 2) continue;
    depth.set(key, "brief");
    sections = renderSections();
    total = sections.reduce((sum, section) => sum + estimateTokens(section.text), 0);
  }

  const shown = new Set(sectionKeys);
  const extras = selectExtras({ hits, hasEmbedding: Boolean(vector), topic, shownEntityKeys: shown, entities });
  const extraEntityKeys = new Set(extras.map((hit) => hit.entityKey).filter((key): key is string => Boolean(key)));
  const extraBlock = renderExtras(extras, entities, rulesFor(snapshot, [...extraEntityKeys].filter((key) => !shown.has(key))));

  const notes = [...bundledParts, ...sections.map((section) => section.text), extraBlock.text]
    .filter(Boolean)
    .join("\n\n");

  timings.totalMs = Date.now() - startedAt;
  return {
    notes,
    memoryIds: [...new Set([...sections.flatMap((section) => section.memoryIds), ...extraBlock.memoryIds])],
    entityKeys: [...new Set([...sectionKeys, ...extraEntityKeys])],
    retrievedIds: extras.map((hit) => hit.id),
    degraded,
    topicOverride,
    timings,
  };
}

import { supabaseServer } from "../../lib/supabase.server";
import type {
  EntityKind,
  MemoryEntity,
  MemoryKind,
  MemoryRecord,
  MemorySnapshot,
  MemorySource,
  MemoryStatus,
  MemoryVisibility,
  RefinableSkill,
  RetrievedMemory,
  SkillOverlays,
} from "./types";
import { REFINABLE_SKILLS } from "./types";
import { memoryHash } from "./text";
import { vectorLiteral } from "./llm.server";

/* ───────────────────────────────────────────────────────────
   Supabase access for memory. Server only (service role).

   Reads that the chat path depends on are cached and fail soft:
   a missing table, an unconfigured project or an outage returns
   null and the agent answers from the bundled notes exactly as
   it did before memory existed. Writes report their failures,
   because a caller that stores something must know it did not.
   ─────────────────────────────────────────────────────────── */

const SNAPSHOT_MS = 60_000;
const FAILURE_BACKOFF_MS = 30_000;
const PAGE = 1000;
const MAX_ROWS = 10_000;

const MEMORY_COLUMNS =
  "id,entity_key,kind,facet,content,visibility,status,importance,confidence,ordinal,valid_from,valid_to,source,source_ref,supersedes,content_hash,created_at";

type Row = Record<string, any>;

function client() {
  return supabaseServer();
}

export function memoryConfigured() {
  return client() !== null;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function toEntity(row: Row): MemoryEntity {
  return {
    key: String(row.key),
    name: String(row.name),
    heading: row.heading ? String(row.heading) : null,
    kind: row.kind as EntityKind,
    aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
    importance: Number(row.importance ?? 3),
    sortOrder: Number(row.sort_order ?? 1000),
  };
}

function toRecord(row: Row): MemoryRecord {
  return {
    id: String(row.id),
    entityKey: row.entity_key ? String(row.entity_key) : null,
    kind: row.kind as MemoryKind,
    facet: row.facet ? String(row.facet) : null,
    content: String(row.content),
    visibility: row.visibility as MemoryVisibility,
    status: row.status as MemoryStatus,
    importance: Number(row.importance ?? 3),
    confidence: Number(row.confidence ?? 1),
    ordinal: Number(row.ordinal ?? 0),
    validFrom: row.valid_from ? String(row.valid_from) : null,
    validTo: row.valid_to ? String(row.valid_to) : null,
    source: row.source as MemorySource,
    sourceRef: row.source_ref ? String(row.source_ref) : null,
    supersedes: row.supersedes ? String(row.supersedes) : null,
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
  };
}

function toRetrieved(row: Row): RetrievedMemory {
  return {
    id: String(row.id),
    entityKey: row.entity_key ? String(row.entity_key) : null,
    kind: row.kind as MemoryKind,
    facet: row.facet ? String(row.facet) : null,
    content: String(row.content),
    importance: Number(row.importance ?? 3),
    validFrom: row.valid_from ? String(row.valid_from) : null,
    validTo: row.valid_to ? String(row.valid_to) : null,
    source: row.source as MemorySource,
    createdAt: String(row.created_at),
    similarity: row.similarity === null || row.similarity === undefined ? null : Number(row.similarity),
    textRank: Number(row.text_rank ?? 0),
    score: Number(row.score ?? 0),
  };
}

async function allRows(build: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: unknown }>) {
  const rows: Row[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

function errorMessage(error: unknown) {
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message);
  return error instanceof Error ? error.message : "unknown error";
}

/* The memory migration has not been applied. Postgres says 42P01/42883;
   the Supabase Data API says PGRST205 (table) or PGRST202 (function). */
export function isMissingRelation(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
  return (
    ["42P01", "42883", "PGRST205", "PGRST202"].includes(code) ||
    /does not exist|schema cache|could not find the (table|function)/i.test(errorMessage(error))
  );
}

/* ─── Warm snapshot: everything public and live ───

   Text first, vectors behind it. A memory's statement never changes under
   its id (a change is a new row), so a vector, once fetched, is cached for
   the life of the process and only new memories are ever downloaded. A
   stale snapshot is served while a fresh one loads, so no visitor waits on
   a reload; only a cold server's very first turn does. */

const vectorCache = new Map<string, Float32Array>();
let vectorFill: Promise<void> | null = null;

function parseVector(value: unknown) {
  try {
    const numbers = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
    if (!Array.isArray(numbers) || !numbers.length) return null;
    return Float32Array.from(numbers as number[]);
  } catch {
    return null;
  }
}

async function fillVectors(target: Map<string, Float32Array>, ids: readonly string[]) {
  const supabase = client();
  if (!supabase || !ids.length) return;
  for (let index = 0; index < ids.length; index += 100) {
    const { data, error } = await supabase
      .from("agent_memories")
      .select("id,embedding")
      .in("id", ids.slice(index, index + 100))
      .not("embedding", "is", null);
    if (error) throw error;
    for (const row of (data ?? []) as Row[]) {
      const vector = parseVector(row.embedding);
      if (!vector) continue;
      vectorCache.set(String(row.id), vector);
      target.set(String(row.id), vector);
    }
  }
}

function attachVectors(memories: readonly MemoryRecord[]) {
  const live = new Set(memories.map((memory) => memory.id));
  for (const id of vectorCache.keys()) if (!live.has(id)) vectorCache.delete(id);
  const vectors = new Map<string, Float32Array>();
  const missing: string[] = [];
  for (const memory of memories) {
    const cached = vectorCache.get(memory.id);
    if (cached) vectors.set(memory.id, cached);
    else missing.push(memory.id);
  }
  if (missing.length) {
    vectorFill ??= fillVectors(vectors, missing)
      .catch((error) => console.error("[memory] vectors not loaded:", errorMessage(error)))
      .finally(() => {
        vectorFill = null;
      });
  }
  return vectors;
}

/* For tests and the CLI: wait until the current vector download is done. */
export async function vectorsSettled() {
  await vectorFill;
}

let snapshot: MemorySnapshot | null = null;
/* When the store was last found empty (migrated, not seeded yet). */
let emptyCheckedAt = 0;
let snapshotLoad: Promise<MemorySnapshot | null> | null = null;
let lastFailureAt = 0;
let failureBackoffMs = FAILURE_BACKOFF_MS;
/* The migration has not been applied: nothing will change soon, so check
   rarely and say so once instead of on every request. */
const MISSING_TABLE_BACKOFF_MS = 10 * 60 * 1000;

/* After a write: refresh now, in the background. Until it lands, turns keep
   using the previous snapshot rather than waiting. */
export function invalidateSnapshot() {
  emptyCheckedAt = 0;
  if (snapshot) {
    snapshot = { ...snapshot, loadedAt: 0 };
    void refreshSnapshot();
  }
}

async function readSnapshot(): Promise<MemorySnapshot | null> {
  const supabase = client();
  if (!supabase) return null;
  const [entityRows, memoryRows] = await Promise.all([
    allRows((from, to) =>
      supabase.from("agent_entities").select("*").order("sort_order", { ascending: true }).range(from, to)
    ),
    allRows((from, to) =>
      supabase
        .from("agent_memories")
        .select(MEMORY_COLUMNS)
        .eq("status", "active")
        .eq("visibility", "public")
        .or(`valid_to.is.null,valid_to.gte.${today()}`)
        .order("entity_key", { ascending: true })
        .order("ordinal", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to)
    ),
  ]);
  // An empty store has not been seeded: behave as if memory did not exist.
  if (!memoryRows.length) return null;
  const memories = memoryRows.map(toRecord);
  return { entities: entityRows.map(toEntity), memories, loadedAt: Date.now(), vectors: attachVectors(memories) };
}

export async function loadSnapshot(options: { force?: boolean } = {}): Promise<MemorySnapshot | null> {
  if (!options.force) {
    if (snapshot && Date.now() - snapshot.loadedAt < SNAPSHOT_MS) return snapshot;
    if (!snapshot && Date.now() - emptyCheckedAt < SNAPSHOT_MS) return null;
    if (Date.now() - lastFailureAt < failureBackoffMs) return snapshot;
    if (snapshot) {
      // Stale: refresh behind the scenes and answer from what is here.
      void refreshSnapshot();
      return snapshot;
    }
  }
  return refreshSnapshot();
}

function refreshSnapshot(): Promise<MemorySnapshot | null> {
  snapshotLoad ??= readSnapshot()
    .then((value) => {
      snapshot = value;
      emptyCheckedAt = value ? 0 : Date.now();
      failureBackoffMs = FAILURE_BACKOFF_MS;
      return value;
    })
    .catch((error) => {
      lastFailureAt = Date.now();
      if (isMissingRelation(error)) {
        if (failureBackoffMs !== MISSING_TABLE_BACKOFF_MS) {
          console.warn("[memory] memory tables are not migrated yet; answering from the bundled notes.");
        }
        failureBackoffMs = MISSING_TABLE_BACKOFF_MS;
      } else {
        failureBackoffMs = FAILURE_BACKOFF_MS;
        console.error("[memory] snapshot unavailable:", errorMessage(error));
      }
      // Serve the last good snapshot through a blip rather than dropping memory.
      return snapshot;
    })
    .finally(() => {
      snapshotLoad = null;
    });
  return snapshotLoad;
}

/* ─── Search ─── */

export async function searchMemories(
  queryText: string,
  embedding: readonly number[] | null,
  options: { matchCount?: number; includePrivate?: boolean } = {}
): Promise<RetrievedMemory[]> {
  const supabase = client();
  if (!supabase) return [];
  const { data, error } = await supabase.rpc("match_agent_memories", {
    query_text: queryText,
    query_embedding: embedding ? vectorLiteral(embedding) : null,
    match_count: options.matchCount ?? 24,
    include_private: options.includePrivate ?? false,
  });
  if (error) throw new Error(`memory search failed: ${errorMessage(error)}`);
  return ((data ?? []) as Row[]).map(toRetrieved);
}

/* ─── Entities ─── */

export async function listEntities(): Promise<MemoryEntity[]> {
  const supabase = client();
  if (!supabase) return [];
  const rows = await allRows((from, to) =>
    supabase.from("agent_entities").select("*").order("sort_order", { ascending: true }).range(from, to)
  );
  return rows.map(toEntity);
}

export async function upsertEntities(entities: readonly MemoryEntity[]) {
  const supabase = client();
  if (!supabase || !entities.length) return;
  const { error } = await supabase.from("agent_entities").upsert(
    entities.map((entity) => ({
      key: entity.key,
      name: entity.name,
      heading: entity.heading,
      kind: entity.kind,
      aliases: entity.aliases,
      importance: entity.importance,
      sort_order: entity.sortOrder,
    })),
    { onConflict: "key" }
  );
  if (error) throw new Error(`entity upsert failed: ${errorMessage(error)}`);
}

export function searchHintFor(entity: Pick<MemoryEntity, "name" | "aliases"> | null | undefined, facet: string | null) {
  return [entity?.name, ...(entity?.aliases ?? []), facet].filter(Boolean).join(" ").slice(0, 400);
}

/* ─── Memories ─── */

export type NewMemory = {
  entityKey: string | null;
  kind: MemoryKind;
  facet?: string | null;
  content: string;
  visibility?: MemoryVisibility;
  status?: MemoryStatus;
  importance?: number;
  confidence?: number;
  ordinal?: number;
  validFrom?: string | null;
  validTo?: string | null;
  source: MemorySource;
  sourceRef?: string | null;
  supersedes?: string | null;
  searchHint?: string;
  embedding?: readonly number[] | null;
  embeddingModel?: string | null;
};

export type EventActor = MemorySource | "system";

function memoryRow(memory: NewMemory) {
  return {
    entity_key: memory.entityKey,
    kind: memory.kind,
    facet: memory.facet ?? null,
    content: memory.content.trim(),
    search_hint: memory.searchHint ?? "",
    visibility: memory.visibility ?? "public",
    status: memory.status ?? "active",
    importance: Math.min(5, Math.max(1, Math.round(memory.importance ?? 3))),
    confidence: Math.min(1, Math.max(0, memory.confidence ?? 1)),
    ordinal: memory.ordinal ?? 0,
    valid_from: memory.validFrom ?? null,
    valid_to: memory.validTo ?? null,
    source: memory.source,
    source_ref: memory.sourceRef ?? null,
    supersedes: memory.supersedes ?? null,
    content_hash: memoryHash(memory.entityKey, memory.content),
    embedding: memory.embedding ? vectorLiteral(memory.embedding) : null,
    embedding_model: memory.embedding ? memory.embeddingModel ?? null : null,
  };
}

export async function logEvents(
  events: readonly { memoryId: string | null; action: string; actor: EventActor; detail?: Record<string, unknown> }[]
) {
  const supabase = client();
  if (!supabase || !events.length) return;
  const { error } = await supabase.from("agent_memory_events").insert(
    events.map((event) => ({
      memory_id: event.memoryId,
      action: event.action,
      actor: event.actor,
      detail: event.detail ?? {},
    }))
  );
  if (error) console.error("[memory] event log failed:", errorMessage(error));
}

/* Inserts in batches. Rows whose statement is already live are skipped and
   reported, not treated as failures. */
export async function insertMemories(memories: readonly NewMemory[], actor: EventActor) {
  const supabase = client();
  if (!supabase) throw new Error("Supabase is not configured.");
  const inserted: MemoryRecord[] = [];
  const duplicates: NewMemory[] = [];
  for (let index = 0; index < memories.length; index += 100) {
    const batch = memories.slice(index, index + 100);
    const { data, error } = await supabase.from("agent_memories").insert(batch.map(memoryRow)).select(MEMORY_COLUMNS);
    if (!error) {
      inserted.push(...((data ?? []) as Row[]).map(toRecord));
      continue;
    }
    if ((error as { code?: string }).code !== "23505") throw new Error(`memory insert failed: ${errorMessage(error)}`);
    // A duplicate in the batch: fall back to one row at a time.
    for (const memory of batch) {
      const single = await supabase.from("agent_memories").insert(memoryRow(memory)).select(MEMORY_COLUMNS);
      if (!single.error) inserted.push(...((single.data ?? []) as Row[]).map(toRecord));
      else if ((single.error as { code?: string }).code === "23505") duplicates.push(memory);
      else throw new Error(`memory insert failed: ${errorMessage(single.error)}`);
    }
  }
  await logEvents(
    inserted.map((memory) => ({
      memoryId: memory.id,
      action: "created",
      actor,
      detail: { source: memory.source, kind: memory.kind, entity: memory.entityKey, visibility: memory.visibility },
    }))
  );
  invalidateSnapshot();
  return { inserted, duplicates };
}

/* Replace one statement with another. The old row stays, marked superseded,
   so the history of what was believed and when is never lost. */
export async function supersedeMemory(oldId: string, replacement: NewMemory, actor: EventActor, reason: string) {
  const supabase = client();
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data: retired, error: retireError } = await supabase
    .from("agent_memories")
    .update({ status: "superseded" })
    .eq("id", oldId)
    .in("status", ["active", "pending"])
    .select("id");
  if (retireError) throw new Error(`supersede failed: ${errorMessage(retireError)}`);
  if (!retired?.length) throw new Error("That memory is no longer live; nothing was replaced.");
  try {
    const { inserted, duplicates } = await insertMemories([{ ...replacement, supersedes: oldId }], actor);
    if (!inserted.length && duplicates.length) {
      // The replacement already exists as a live memory, so the old one is
      // simply retired in its favour.
      await logEvents([{ memoryId: oldId, action: "superseded", actor, detail: { reason, by: "existing" } }]);
      return null;
    }
    await logEvents([{ memoryId: oldId, action: "superseded", actor, detail: { reason, by: inserted[0]?.id } }]);
    return inserted[0] ?? null;
  } catch (error) {
    await supabase.from("agent_memories").update({ status: "active" }).eq("id", oldId);
    throw error;
  }
}

export async function retractMemory(id: string, actor: EventActor, reason: string) {
  const supabase = client();
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data, error } = await supabase
    .from("agent_memories")
    .update({ status: "retracted" })
    .eq("id", id)
    .in("status", ["active", "pending"])
    .select("id");
  if (error) throw new Error(`retract failed: ${errorMessage(error)}`);
  if (data?.length) await logEvents([{ memoryId: id, action: "retracted", actor, detail: { reason } }]);
  invalidateSnapshot();
  return Boolean(data?.length);
}

export async function setMemoryVisibility(id: string, visibility: MemoryVisibility, actor: EventActor) {
  const supabase = client();
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data, error } = await supabase.from("agent_memories").update({ visibility }).eq("id", id).select("id");
  if (error) throw new Error(`visibility change failed: ${errorMessage(error)}`);
  if (data?.length) await logEvents([{ memoryId: id, action: "visibility", actor, detail: { visibility } }]);
  invalidateSnapshot();
  return Boolean(data?.length);
}

export async function activatePending(id: string, actor: EventActor) {
  const supabase = client();
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data, error } = await supabase
    .from("agent_memories")
    .update({ status: "active" })
    .eq("id", id)
    .eq("status", "pending")
    .select("id");
  if (error) throw new Error(`activation failed: ${errorMessage(error)}`);
  if (data?.length) await logEvents([{ memoryId: id, action: "restored", actor, detail: { from: "pending" } }]);
  invalidateSnapshot();
  return Boolean(data?.length);
}

export async function getMemories(ids: readonly string[]) {
  const supabase = client();
  if (!supabase || !ids.length) return [] as MemoryRecord[];
  const rows: Row[] = [];
  for (let index = 0; index < ids.length; index += 200) {
    const { data, error } = await supabase.from("agent_memories").select(MEMORY_COLUMNS).in("id", ids.slice(index, index + 200));
    if (error) throw new Error(`memory read failed: ${errorMessage(error)}`);
    rows.push(...((data ?? []) as Row[]));
  }
  return rows.map(toRecord);
}

/* Everything with this exact statement, live or not. Seeding uses it so a
   statement the owner superseded is never brought back by a re-seed. */
export async function hashesSeen(hashes: readonly string[]) {
  const supabase = client();
  if (!supabase || !hashes.length) return new Set<string>();
  const seen = new Set<string>();
  for (let index = 0; index < hashes.length; index += 200) {
    const { data, error } = await supabase
      .from("agent_memories")
      .select("content_hash")
      .in("content_hash", hashes.slice(index, index + 200));
    if (error) throw new Error(`hash lookup failed: ${errorMessage(error)}`);
    for (const row of (data ?? []) as Row[]) seen.add(String(row.content_hash));
  }
  return seen;
}

export async function memoriesBySource(source: MemorySource, options: { status?: MemoryStatus; sourceRefPrefix?: string } = {}) {
  const supabase = client();
  if (!supabase) return [] as MemoryRecord[];
  const rows = await allRows((from, to) => {
    let query = supabase.from("agent_memories").select(MEMORY_COLUMNS).eq("source", source);
    if (options.status) query = query.eq("status", options.status);
    if (options.sourceRefPrefix) query = query.like("source_ref", `${options.sourceRefPrefix}%`);
    return query.order("created_at", { ascending: true }).range(from, to);
  });
  return rows.map(toRecord);
}

export async function liveMemories(options: { includePrivate?: boolean; entityKey?: string } = {}) {
  const supabase = client();
  if (!supabase) return [] as MemoryRecord[];
  const rows = await allRows((from, to) => {
    let query = supabase.from("agent_memories").select(MEMORY_COLUMNS).in("status", ["active", "pending"]);
    if (!options.includePrivate) query = query.eq("visibility", "public");
    if (options.entityKey) query = query.eq("entity_key", options.entityKey);
    return query.order("entity_key", { ascending: true }).order("ordinal", { ascending: true }).range(from, to);
  });
  return rows.map(toRecord);
}

export async function memoriesMissingEmbeddings(limit = 500) {
  const supabase = client();
  if (!supabase) return [] as MemoryRecord[];
  const { data, error } = await supabase
    .from("agent_memories")
    .select(MEMORY_COLUMNS)
    .in("status", ["active", "pending"])
    .is("embedding", null)
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error) throw new Error(`embedding backlog read failed: ${errorMessage(error)}`);
  return ((data ?? []) as Row[]).map(toRecord);
}

export async function saveEmbedding(id: string, vector: readonly number[], model: string) {
  const supabase = client();
  if (!supabase) return;
  const { error } = await supabase
    .from("agent_memories")
    .update({ embedding: vectorLiteral(vector), embedding_model: model })
    .eq("id", id);
  if (error) throw new Error(`embedding save failed: ${errorMessage(error)}`);
}

export async function updateOrdinals(updates: readonly { id: string; ordinal: number }[]) {
  const supabase = client();
  if (!supabase) return;
  for (const update of updates) {
    const { error } = await supabase.from("agent_memories").update({ ordinal: update.ordinal }).eq("id", update.id);
    if (error) throw new Error(`ordinal update failed: ${errorMessage(error)}`);
  }
}

/* ─── Turn traces ─── */

export type TurnTrace = {
  conversationId: string | null;
  visitorId: string | null;
  surface: string | null;
  mode: "plain" | "goblin";
  topic: string;
  question: string;
  reply: string;
  replyStatus: "completed" | "failed" | "truncated";
  memoryIds: string[];
  entityKeys: string[];
  sections: string[];
  retrieval: Record<string, unknown>;
  gap: boolean;
  checks: Record<string, unknown>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function recordTrace(trace: TurnTrace) {
  const supabase = client();
  if (!supabase) return;
  const { error } = await supabase.from("agent_turn_traces").insert({
    conversation_id: trace.conversationId,
    visitor_id: trace.visitorId,
    surface: trace.surface,
    mode: trace.mode,
    topic: trace.topic,
    question: trace.question.slice(0, 1600) || "(empty)",
    reply: trace.reply.slice(0, 4000),
    reply_status: trace.replyStatus,
    memory_ids: trace.memoryIds.filter((id) => UUID_RE.test(id)).slice(0, 400),
    entity_keys: trace.entityKeys.slice(0, 60),
    sections: trace.sections.slice(0, 60),
    retrieval: trace.retrieval,
    gap: trace.gap,
    checks: trace.checks,
  });
  // Tables not migrated yet: stay quiet, the chat is unaffected.
  if (error && !isMissingRelation(error)) {
    console.error("[memory] trace not recorded:", errorMessage(error));
  }
}

export type StoredTrace = TurnTrace & {
  id: string;
  createdAt: string;
  judge: Record<string, unknown> | null;
  judgedAt: string | null;
  refinementRun: string | null;
};

function toTrace(row: Row): StoredTrace {
  return {
    id: String(row.id),
    conversationId: row.conversation_id ?? null,
    visitorId: row.visitor_id ?? null,
    surface: row.surface ?? null,
    mode: row.mode,
    topic: row.topic,
    question: row.question,
    reply: row.reply,
    replyStatus: row.reply_status,
    memoryIds: row.memory_ids ?? [],
    entityKeys: row.entity_keys ?? [],
    sections: row.sections ?? [],
    retrieval: row.retrieval ?? {},
    gap: Boolean(row.gap),
    checks: row.checks ?? {},
    judge: row.judge ?? null,
    judgedAt: row.judged_at ?? null,
    refinementRun: row.refinement_run ?? null,
    createdAt: String(row.created_at),
  };
}

export async function loadTraces(options: { sinceIso?: string; limit?: number; unrefinedOnly?: boolean } = {}) {
  const supabase = client();
  if (!supabase) return [] as StoredTrace[];
  let query = supabase.from("agent_turn_traces").select("*").order("created_at", { ascending: false });
  if (options.sinceIso) query = query.gte("created_at", options.sinceIso);
  if (options.unrefinedOnly) query = query.is("refinement_run", null);
  const { data, error } = await query.limit(options.limit ?? 200);
  if (error) throw new Error(`trace read failed: ${errorMessage(error)}`);
  return ((data ?? []) as Row[]).map(toTrace);
}

export async function saveJudgement(id: string, judge: Record<string, unknown>) {
  const supabase = client();
  if (!supabase) return;
  const { error } = await supabase
    .from("agent_turn_traces")
    .update({ judge, judged_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(`judgement save failed: ${errorMessage(error)}`);
}

export async function markTracesRefined(ids: readonly string[], runId: string) {
  const supabase = client();
  if (!supabase || !ids.length) return;
  for (let index = 0; index < ids.length; index += 200) {
    const { error } = await supabase
      .from("agent_turn_traces")
      .update({ refinement_run: runId })
      .in("id", ids.slice(index, index + 200));
    if (error) throw new Error(`trace update failed: ${errorMessage(error)}`);
  }
}

/* ─── Knowledge gaps ─── */

export async function recordGap(input: {
  question: string;
  hash: string;
  topic: string | null;
  entityKeys: string[];
  conversationId: string | null;
}) {
  const supabase = client();
  if (!supabase) return;
  const { error } = await supabase.rpc("record_agent_knowledge_gap", {
    p_question: input.question.slice(0, 600),
    p_question_hash: input.hash,
    p_topic: input.topic,
    p_entity_keys: input.entityKeys.slice(0, 20),
    p_conversation_id: input.conversationId && UUID_RE.test(input.conversationId) ? input.conversationId : null,
  });
  if (error && !isMissingRelation(error)) {
    console.error("[memory] gap not recorded:", errorMessage(error));
  }
}

export type KnowledgeGap = {
  id: string;
  question: string;
  topic: string | null;
  entityKeys: string[];
  timesAsked: number;
  status: "open" | "answered" | "dismissed";
  answerMemoryIds: string[];
  firstAskedAt: string;
  lastAskedAt: string;
};

export async function listGaps(options: { status?: KnowledgeGap["status"]; limit?: number } = {}) {
  const supabase = client();
  if (!supabase) return [] as KnowledgeGap[];
  const { data, error } = await supabase
    .from("agent_knowledge_gaps")
    .select("*")
    .eq("status", options.status ?? "open")
    .order("times_asked", { ascending: false })
    .order("last_asked_at", { ascending: false })
    .limit(options.limit ?? 50);
  if (error) throw new Error(`gap read failed: ${errorMessage(error)}`);
  return ((data ?? []) as Row[]).map((row) => ({
    id: String(row.id),
    question: String(row.question),
    topic: row.topic ?? null,
    entityKeys: row.entity_keys ?? [],
    timesAsked: Number(row.times_asked ?? 1),
    status: row.status,
    answerMemoryIds: row.answer_memory_ids ?? [],
    firstAskedAt: String(row.first_asked_at),
    lastAskedAt: String(row.last_asked_at),
  }));
}

export async function getGap(id: string) {
  const supabase = client();
  if (!supabase) return null;
  const { data, error } = await supabase.from("agent_knowledge_gaps").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(`gap read failed: ${errorMessage(error)}`);
  return data ? { id: String(data.id), question: String(data.question), topic: data.topic ?? null } : null;
}

export async function resolveGap(id: string, status: "answered" | "dismissed", memoryIds: readonly string[] = []) {
  const supabase = client();
  if (!supabase) throw new Error("Supabase is not configured.");
  const { error } = await supabase
    .from("agent_knowledge_gaps")
    .update({ status, answer_memory_ids: memoryIds, resolved_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(`gap update failed: ${errorMessage(error)}`);
}

/* ─── Skill overlays ─── */

let overlayCache: { value: SkillOverlays; at: number } | null = null;

export function invalidateOverlays() {
  overlayCache = null;
}

export async function loadActiveOverlays(): Promise<SkillOverlays> {
  if (overlayCache && Date.now() - overlayCache.at < SNAPSHOT_MS) return overlayCache.value;
  const supabase = client();
  if (!supabase) return {};
  try {
    const { data, error } = await supabase.from("agent_skill_overlays").select("skill,content").eq("status", "active");
    if (error) throw error;
    const value: SkillOverlays = {};
    for (const row of (data ?? []) as Row[]) {
      if ((REFINABLE_SKILLS as readonly string[]).includes(row.skill)) value[row.skill as RefinableSkill] = String(row.content);
    }
    overlayCache = { value, at: Date.now() };
    return value;
  } catch (error) {
    // No overlays is always a valid state: the base skills stand alone.
    overlayCache = { value: overlayCache?.value ?? {}, at: Date.now() };
    if (!isMissingRelation(error)) console.error("[memory] overlays unavailable:", errorMessage(error));
    return overlayCache.value;
  }
}

export type OverlayRecord = {
  id: string;
  skill: RefinableSkill;
  version: number;
  content: string;
  status: "candidate" | "active" | "retired" | "rejected";
  rationale: string;
  evidence: Record<string, unknown>;
  runId: string | null;
  createdBy: "refiner" | "owner";
  createdAt: string;
  activatedAt: string | null;
};

function toOverlay(row: Row): OverlayRecord {
  return {
    id: String(row.id),
    skill: row.skill,
    version: Number(row.version),
    content: String(row.content),
    status: row.status,
    rationale: String(row.rationale ?? ""),
    evidence: row.evidence ?? {},
    runId: row.run_id ?? null,
    createdBy: row.created_by,
    createdAt: String(row.created_at),
    activatedAt: row.activated_at ?? null,
  };
}

export async function listOverlays(options: { skill?: RefinableSkill; status?: OverlayRecord["status"] } = {}) {
  const supabase = client();
  if (!supabase) return [] as OverlayRecord[];
  let query = supabase.from("agent_skill_overlays").select("*");
  if (options.skill) query = query.eq("skill", options.skill);
  if (options.status) query = query.eq("status", options.status);
  const { data, error } = await query.order("skill", { ascending: true }).order("version", { ascending: false });
  if (error) throw new Error(`overlay read failed: ${errorMessage(error)}`);
  return ((data ?? []) as Row[]).map(toOverlay);
}

export async function insertOverlay(input: {
  skill: RefinableSkill;
  content: string;
  rationale: string;
  evidence: Record<string, unknown>;
  runId: string | null;
  createdBy: "refiner" | "owner";
}) {
  const supabase = client();
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data: latest, error: readError } = await supabase
    .from("agent_skill_overlays")
    .select("version")
    .eq("skill", input.skill)
    .order("version", { ascending: false })
    .limit(1);
  if (readError) throw new Error(`overlay read failed: ${errorMessage(readError)}`);
  const version = Number((latest as Row[] | null)?.[0]?.version ?? 0) + 1;
  const { data, error } = await supabase
    .from("agent_skill_overlays")
    .insert({
      skill: input.skill,
      version,
      content: input.content,
      status: "candidate",
      rationale: input.rationale.slice(0, 2000),
      evidence: input.evidence,
      run_id: input.runId,
      created_by: input.createdBy,
    })
    .select("*")
    .single();
  if (error) throw new Error(`overlay insert failed: ${errorMessage(error)}`);
  return toOverlay(data as Row);
}

/* Make one overlay the active one for its skill, retiring the previous. */
export async function promoteOverlay(id: string) {
  const supabase = client();
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data: target, error: readError } = await supabase.from("agent_skill_overlays").select("*").eq("id", id).maybeSingle();
  if (readError) throw new Error(`overlay read failed: ${errorMessage(readError)}`);
  if (!target) throw new Error("No overlay with that id.");
  const now = new Date().toISOString();
  const { error: retireError } = await supabase
    .from("agent_skill_overlays")
    .update({ status: "retired", retired_at: now })
    .eq("skill", target.skill)
    .eq("status", "active");
  if (retireError) throw new Error(`overlay retire failed: ${errorMessage(retireError)}`);
  const { error } = await supabase
    .from("agent_skill_overlays")
    .update({ status: "active", activated_at: now, retired_at: null })
    .eq("id", id);
  if (error) throw new Error(`overlay promote failed: ${errorMessage(error)}`);
  invalidateOverlays();
  return toOverlay({ ...target, status: "active", activated_at: now });
}

/* Roll a skill back: retire its active overlay and, when there is one,
   reactivate the most recently retired version before it. */
export async function rollbackOverlay(skill: RefinableSkill) {
  const supabase = client();
  if (!supabase) throw new Error("Supabase is not configured.");
  const all = await listOverlays({ skill });
  const active = all.find((overlay) => overlay.status === "active");
  const previous = all.find((overlay) => overlay.status === "retired" && (!active || overlay.version < active.version));
  if (active) {
    const { error } = await supabase
      .from("agent_skill_overlays")
      .update({ status: "rejected", retired_at: new Date().toISOString() })
      .eq("id", active.id);
    if (error) throw new Error(`overlay rollback failed: ${errorMessage(error)}`);
  }
  invalidateOverlays();
  if (previous) return promoteOverlay(previous.id);
  return null;
}

export async function setOverlayStatus(id: string, status: "rejected" | "retired") {
  const supabase = client();
  if (!supabase) throw new Error("Supabase is not configured.");
  const { error } = await supabase
    .from("agent_skill_overlays")
    .update({ status, retired_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(`overlay update failed: ${errorMessage(error)}`);
  invalidateOverlays();
}

/* ─── Refinement runs ─── */

export async function startRun(id: string) {
  const supabase = client();
  if (!supabase) throw new Error("Supabase is not configured.");
  const { error } = await supabase.from("agent_refinement_runs").insert({ id, status: "running" });
  if (error) throw new Error(`run start failed: ${errorMessage(error)}`);
}

export async function finishRun(id: string, input: { status: "completed" | "failed"; traces: number; report: Record<string, unknown>; costUsd: number }) {
  const supabase = client();
  if (!supabase) return;
  const { error } = await supabase
    .from("agent_refinement_runs")
    .update({
      status: input.status,
      traces: input.traces,
      report: input.report,
      cost_usd: Number(input.costUsd.toFixed(6)),
      finished_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) console.error("[memory] run finish not recorded:", errorMessage(error));
}

/* ─── Stats ─── */

export async function memoryStats() {
  const supabase = client();
  if (!supabase) return null;
  const count = async (table: string, filter?: (query: any) => any) => {
    let query = supabase.from(table).select("*", { count: "exact", head: true });
    if (filter) query = filter(query);
    const { count: value, error } = await query;
    if (error) throw new Error(`${table} count failed: ${errorMessage(error)}`);
    return value ?? 0;
  };
  return {
    entities: await count("agent_entities"),
    activePublic: await count("agent_memories", (query) => query.eq("status", "active").eq("visibility", "public")),
    activePrivate: await count("agent_memories", (query) => query.eq("status", "active").eq("visibility", "private")),
    pending: await count("agent_memories", (query) => query.eq("status", "pending")),
    superseded: await count("agent_memories", (query) => query.eq("status", "superseded")),
    missingEmbeddings: await count("agent_memories", (query) => query.in("status", ["active", "pending"]).is("embedding", null)),
    traces: await count("agent_turn_traces"),
    openGaps: await count("agent_knowledge_gaps", (query) => query.eq("status", "open")),
    activeOverlays: await count("agent_skill_overlays", (query) => query.eq("status", "active")),
    candidateOverlays: await count("agent_skill_overlays", (query) => query.eq("status", "candidate")),
  };
}

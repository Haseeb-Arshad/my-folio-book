import type { MemoryEntity, MemoryRecord, MemorySnapshot, RetrievedMemory } from "./types";

/* ───────────────────────────────────────────────────────────
   Hybrid search over the warm snapshot, in process.

   The memory of one person is small (hundreds to a few thousand
   entries), so the server keeps every public entry and its
   vector in memory and ranks them itself: cosine similarity for
   meaning, BM25 for exact words, fused by reciprocal rank. That
   takes about a millisecond and removes a database round trip
   from every chat turn. match_agent_memories in Postgres does
   the same job for the owner's tools and as a fallback.

   Words are folded lightly (case, plurals) but not stemmed, so
   "engineer" never matches "engine".
   ─────────────────────────────────────────────────────────── */

const STOPWORDS = new Set(
  (
    "a about above after again against all am an and any are as at be because been before being below between both but by " +
    "can could did do does doing down during each few for from further had has have having he her here hers herself him " +
    "himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other " +
    "our ours out over own same she should so some such than that the their theirs them themselves then there these they " +
    "this those through to too under until up very was we were what when where which while who whom why will with would " +
    "you your yours yourself anything something everything ever really much many also tell know like haseeb"
  ).split(" ")
);

export function searchTokens(text: string) {
  const tokens: string[] = [];
  for (const raw of text.normalize("NFKC").toLowerCase().split(/[^a-z0-9.+#]+/)) {
    let token = raw.replace(/^[.]+|[.]+$/g, "");
    if (token.length < 2 || STOPWORDS.has(token)) continue;
    // Plurals fold only on plain words: "next.js" and "redis" stay whole.
    if (/^[a-z]+$/.test(token) && token.length > 4 && !/(ss|is|us)$/.test(token)) {
      if (token.endsWith("ies")) token = `${token.slice(0, -3)}y`;
      else if (token.endsWith("s")) token = token.slice(0, -1);
    }
    tokens.push(token);
  }
  return tokens;
}

export function cosineSimilarity(left: ArrayLike<number>, right: ArrayLike<number>) {
  const length = Math.min(left.length, right.length);
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] * left[index];
    rightNorm += right[index] * right[index];
  }
  return leftNorm && rightNorm ? dot / Math.sqrt(leftNorm * rightNorm) : 0;
}

type Indexed = { memory: MemoryRecord; tokens: Map<string, number>; length: number };

/* The word index is rebuilt only when the snapshot changes. */
const indexCache = new WeakMap<MemorySnapshot, { docs: Indexed[]; df: Map<string, number>; averageLength: number }>();

function indexFor(snapshot: MemorySnapshot) {
  const cached = indexCache.get(snapshot);
  if (cached) return cached;
  const entities = new Map<string, MemoryEntity>(snapshot.entities.map((entity) => [entity.key, entity]));
  const df = new Map<string, number>();
  const docs = snapshot.memories.map((memory) => {
    const entity = memory.entityKey ? entities.get(memory.entityKey) : undefined;
    const text = [entity?.name, ...(entity?.aliases ?? []), memory.facet, memory.content].filter(Boolean).join(" ");
    const tokens = new Map<string, number>();
    const list = searchTokens(text);
    for (const token of list) tokens.set(token, (tokens.get(token) ?? 0) + 1);
    for (const token of tokens.keys()) df.set(token, (df.get(token) ?? 0) + 1);
    return { memory, tokens, length: list.length };
  });
  const averageLength = docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(docs.length, 1);
  const index = { docs, df, averageLength };
  indexCache.set(snapshot, index);
  return index;
}

export function searchSnapshot(
  snapshot: MemorySnapshot,
  query: string,
  vector: ArrayLike<number> | null,
  options: { limit?: number; today?: string; rrfK?: number } = {}
): RetrievedMemory[] {
  const limit = options.limit ?? 24;
  const rrfK = options.rrfK ?? 50;
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  const { docs, df, averageLength } = indexFor(snapshot);
  const live = docs.filter(({ memory }) => !memory.validTo || memory.validTo >= today);

  // Words: BM25, with a note of which query words are rare in the corpus
  // (a book title, a tool name), so an exact match on one can count.
  const queryTokens = [...new Set(searchTokens(query))];
  const total = Math.max(docs.length, 1);
  const textScores = new Map<string, { score: number; rare: boolean }>();
  for (const doc of live) {
    let score = 0;
    let rare = false;
    for (const token of queryTokens) {
      const frequency = doc.tokens.get(token);
      if (!frequency) continue;
      const documents = df.get(token) ?? 0;
      const idf = Math.log(1 + (total - documents + 0.5) / (documents + 0.5));
      score += (idf * frequency * 2.2) / (frequency + 1.2 * (0.25 + (0.75 * doc.length) / Math.max(averageLength, 1)));
      if (documents <= 2) rare = true;
    }
    if (score > 0) textScores.set(doc.memory.id, { score, rare });
  }

  // Meaning: cosine against every vector the snapshot holds.
  const similarities = new Map<string, number>();
  if (vector && snapshot.vectors) {
    for (const { memory } of live) {
      const memoryVector = snapshot.vectors.get(memory.id);
      if (memoryVector) similarities.set(memory.id, cosineSimilarity(vector, memoryVector));
    }
  }

  const byText = [...textScores.entries()].sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0])).slice(0, limit * 2);
  const byMeaning = [...similarities.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit * 2);
  const fused = new Map<string, number>();
  byText.forEach(([id], rank) => fused.set(id, (fused.get(id) ?? 0) + 1 / (rrfK + rank + 1)));
  byMeaning.forEach(([id], rank) => fused.set(id, (fused.get(id) ?? 0) + 1 / (rrfK + rank + 1)));

  const memories = new Map(live.map(({ memory }) => [memory.id, memory]));
  return [...fused.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([id, score]) => {
      const memory = memories.get(id)!;
      const text = textScores.get(id);
      return {
        id,
        entityKey: memory.entityKey,
        kind: memory.kind,
        facet: memory.facet,
        content: memory.content,
        importance: memory.importance,
        validFrom: memory.validFrom,
        validTo: memory.validTo,
        source: memory.source,
        createdAt: memory.createdAt,
        similarity: similarities.has(id) ? similarities.get(id)! : null,
        textRank: text?.score ?? 0,
        score,
        exactRareTerm: Boolean(text?.rare),
      };
    });
}

/* Share of the snapshot's memories that have a vector loaded. */
export function vectorCoverage(snapshot: MemorySnapshot) {
  if (!snapshot.vectors || !snapshot.memories.length) return 0;
  let covered = 0;
  for (const memory of snapshot.memories) if (snapshot.vectors.has(memory.id)) covered += 1;
  return covered / snapshot.memories.length;
}

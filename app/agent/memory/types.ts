/* ───────────────────────────────────────────────────────────
   Shared shapes for the agent's persistent memory.

   One subject (Haseeb), many readers (visitors). A memory is
   one attributable statement about him, kept in Supabase with
   its source, visibility and lifecycle. Nothing here touches
   the network, so the prompt builder and the tests can import
   it freely.
   ─────────────────────────────────────────────────────────── */

export const MEMORY_KINDS = [
  "fact",
  "experience",
  "project",
  "skill",
  "education",
  "preference",
  "opinion",
  "story",
  "status",
  "faq",
  "guardrail",
] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const ENTITY_KINDS = [
  "identity",
  "summary",
  "employer",
  "project",
  "personal",
  "education",
  "skillset",
  "other",
] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

export type MemoryVisibility = "public" | "private";
export type MemoryStatus = "active" | "superseded" | "retracted" | "pending";
export type MemorySource =
  | "seed"
  | "content"
  | "owner"
  | "gap_answer"
  | "connector"
  | "refiner";

export type MemoryEntity = {
  key: string;
  name: string;
  /* The heading the agent's notes have always used, e.g. "Work: REMAP AI". */
  heading: string | null;
  kind: EntityKind;
  /* Lower-case phrases that name the entity in a question. */
  aliases: string[];
  importance: number;
  sortOrder: number;
};

export type MemoryRecord = {
  id: string;
  entityKey: string | null;
  kind: MemoryKind;
  facet: string | null;
  content: string;
  visibility: MemoryVisibility;
  status: MemoryStatus;
  importance: number;
  confidence: number;
  ordinal: number;
  validFrom: string | null;
  validTo: string | null;
  source: MemorySource;
  sourceRef: string | null;
  supersedes: string | null;
  contentHash: string;
  createdAt: string;
};

/* One row of the hybrid search, with the scores that ranked it. */
export type RetrievedMemory = {
  id: string;
  entityKey: string | null;
  kind: MemoryKind;
  facet: string | null;
  content: string;
  importance: number;
  validFrom: string | null;
  validTo: string | null;
  source: MemorySource;
  createdAt: string;
  similarity: number | null;
  textRank: number;
  score: number;
  /* A query word that is rare in the corpus (a title, a tool name) matched. */
  exactRareTerm?: boolean;
};

/* Everything active and public, held warm by the server. Vectors fill in
   behind the text, so a fresh server answers before they finish loading. */
export type MemorySnapshot = {
  entities: MemoryEntity[];
  memories: MemoryRecord[];
  loadedAt: number;
  vectors?: Map<string, Float32Array>;
};

/* Skills the conversation prompt is assembled from. Goblin is a visitor's
   chosen voice and is never refined, so it has no overlay. */
export const REFINABLE_SKILLS = [
  "core",
  "small-talk",
  "current-work",
  "projects",
  "experience",
  "technical-fit",
  "contact",
  "education",
  "personal",
  "general",
] as const;
export type RefinableSkill = (typeof REFINABLE_SKILLS)[number];

export type SkillOverlays = Partial<Record<RefinableSkill, string>>;

/* What the memory layer hands the prompt builder for one turn. */
export type MemoryPromptContext = {
  /* Rendered notes. Replaces the bundled public notes for this turn. */
  notes: string;
  /* Every memory shown, for the turn trace. */
  memoryIds: string[];
  entityKeys: string[];
  /* The subset that came from search rather than the routed sections. */
  retrievedIds: string[];
  /* Why the turn ran with less than the full pipeline, if it did. */
  degraded: string[];
  /* Set when memory knows a name the static router does not. */
  topicOverride?: string;
  timings: { totalMs: number; embedMs?: number; searchMs?: number };
};

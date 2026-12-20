import type { MemoryEntity, MemoryKind, MemoryRecord } from "./types";
import { parsePublicNotes } from "./seed";
import { memoryHash, slugify } from "./text";
import { embedTexts, embeddingModel, openRouterKey, type SpendMeter } from "./llm.server";
import { embeddingText } from "./writer.server";
import * as store from "./store.server";
import { getBlogs, getBooks, getPosts, getProjects } from "../../data/content.server";

/* ───────────────────────────────────────────────────────────
   Keeping memory in step with its sources.

   Seed: public-notes.md. New statements are inserted, removed
   ones retracted, and a statement that was ever superseded or
   retracted is never brought back by a re-seed, so an owner's
   correction outlives the next deploy.

   Connectors: the content tables (books, blogs, writing, project
   cards), chess.com ratings and recent GitHub activity. Each one
   owns a source_ref namespace and reconciles it: unchanged rows
   stay, changed rows supersede, vanished rows retract.
   ─────────────────────────────────────────────────────────── */

export type SyncReport = {
  name: string;
  inserted: number;
  superseded: number;
  retracted: number;
  unchanged: number;
  notes: string[];
};

function emptyReport(name: string): SyncReport {
  return { name, inserted: 0, superseded: 0, retracted: 0, unchanged: 0, notes: [] };
}

async function mergeEntities(entities: readonly MemoryEntity[]) {
  const existing = new Map((await store.listEntities()).map((entity) => [entity.key, entity]));
  await store.upsertEntities(
    entities.map((entity) => {
      const current = existing.get(entity.key);
      return current
        ? { ...entity, aliases: [...new Set([...entity.aliases, ...current.aliases])] }
        : entity;
    })
  );
}

/* ─── Seed ─── */

export async function syncSeed(markdown: string, options: { dryRun?: boolean } = {}): Promise<SyncReport> {
  const report = emptyReport("seed");
  const parsed = parsePublicNotes(markdown);
  const entities = new Map(parsed.entities.map((entity) => [entity.key, entity]));
  if (!options.dryRun) await mergeEntities(parsed.entities);

  const existing = await store.memoriesBySource("seed");
  const activeByHash = new Map(
    existing.filter((memory) => memory.status === "active").map((memory) => [memory.contentHash, memory])
  );
  const seen = await store.hashesSeen(parsed.memories.map((memory) => memory.contentHash));

  const toInsert: store.NewMemory[] = [];
  const ordinalUpdates: { id: string; ordinal: number }[] = [];
  for (const memory of parsed.memories) {
    const live = activeByHash.get(memory.contentHash);
    if (live) {
      report.unchanged += 1;
      if (live.ordinal !== memory.ordinal) ordinalUpdates.push({ id: live.id, ordinal: memory.ordinal });
      continue;
    }
    if (seen.has(memory.contentHash)) {
      // Superseded or retracted since it was seeded. The owner's later word stands.
      report.notes.push(`kept retired: ${memory.content.slice(0, 80)}`);
      continue;
    }
    const entity = entities.get(memory.entityKey);
    toInsert.push({
      entityKey: memory.entityKey,
      kind: memory.kind,
      facet: memory.facet,
      content: memory.content,
      importance: memory.importance,
      ordinal: memory.ordinal,
      source: "seed",
      sourceRef: memory.sourceRef,
      searchHint: store.searchHintFor(entity, memory.facet),
    });
  }

  const wanted = new Set(parsed.memories.map((memory) => memory.contentHash));
  const removed = [...activeByHash.values()].filter((memory) => !wanted.has(memory.contentHash));

  if (options.dryRun) {
    report.inserted = toInsert.length;
    report.retracted = removed.length;
    return report;
  }

  if (toInsert.length) {
    const { inserted, duplicates } = await store.insertMemories(toInsert, "seed");
    report.inserted = inserted.length;
    if (duplicates.length) report.notes.push(`${duplicates.length} already live from another source`);
  }
  for (const memory of removed) {
    if (await store.retractMemory(memory.id, "seed", "removed from public-notes.md")) report.retracted += 1;
  }
  await store.updateOrdinals(ordinalUpdates);
  store.invalidateSnapshot();
  return report;
}

/* ─── Embedding backfill ─── */

export async function backfillEmbeddings(options: { limit?: number; meter?: SpendMeter } = {}) {
  if (!openRouterKey()) return { embedded: 0, skipped: "OpenRouter is not configured" };
  const entities = new Map((await store.listEntities()).map((entity) => [entity.key, entity]));
  const pending = await store.memoriesMissingEmbeddings(options.limit ?? 2_000);
  let embedded = 0;
  for (let index = 0; index < pending.length; index += 64) {
    const batch = pending.slice(index, index + 64);
    const vectors = await embedTexts(
      batch.map((memory) => embeddingText(memory.entityKey ? entities.get(memory.entityKey) : null, memory.facet, memory.content)),
      { meter: options.meter, timeoutMs: 60_000 }
    );
    for (const [position, memory] of batch.entries()) {
      await store.saveEmbedding(memory.id, vectors[position], embeddingModel());
      embedded += 1;
    }
  }
  return { embedded, skipped: null };
}

/* ─── Connector reconciliation ─── */

type Desired = {
  sourceRef: string;
  entityKey: string;
  kind: MemoryKind;
  facet: string | null;
  content: string;
  importance: number;
  validFrom?: string | null;
};

async function reconcile(name: string, prefix: string, desired: readonly Desired[], entities: ReadonlyMap<string, MemoryEntity>) {
  const report = emptyReport(name);
  const current = (await store.memoriesBySource("connector", { status: "active", sourceRefPrefix: prefix })).concat(
    await store.memoriesBySource("content", { status: "active", sourceRefPrefix: prefix })
  );
  const byRef = new Map<string, MemoryRecord>();
  for (const memory of current) if (memory.sourceRef) byRef.set(memory.sourceRef, memory);
  const source = prefix.startsWith("content:") ? "content" : "connector";

  const asNew = (item: Desired): store.NewMemory => ({
    entityKey: item.entityKey,
    kind: item.kind,
    facet: item.facet,
    content: item.content,
    importance: item.importance,
    ordinal: 1000,
    validFrom: item.validFrom ?? null,
    source,
    sourceRef: item.sourceRef,
    searchHint: store.searchHintFor(entities.get(item.entityKey), item.facet),
  });

  const fresh: store.NewMemory[] = [];
  for (const item of desired) {
    const existing = byRef.get(item.sourceRef);
    byRef.delete(item.sourceRef);
    if (existing && existing.contentHash === memoryHash(item.entityKey, item.content)) {
      report.unchanged += 1;
      continue;
    }
    if (existing) {
      await store.supersedeMemory(existing.id, asNew(item), source, `${name} changed`);
      report.superseded += 1;
      continue;
    }
    fresh.push(asNew(item));
  }
  if (fresh.length) report.inserted = (await store.insertMemories(fresh, source)).inserted.length;
  for (const stale of byRef.values()) {
    if (await store.retractMemory(stale.id, source, `${name}: no longer published`)) report.retracted += 1;
  }
  return report;
}

async function ensureEntity(entity: MemoryEntity, entities: Map<string, MemoryEntity>) {
  if (entities.has(entity.key)) return entities.get(entity.key)!;
  await store.upsertEntities([entity]);
  entities.set(entity.key, entity);
  return entity;
}

function matchEntity(name: string, entities: ReadonlyMap<string, MemoryEntity>) {
  const lower = name.toLowerCase().trim();
  const key = slugify(name);
  if (entities.has(key)) return entities.get(key)!;
  for (const entity of entities.values()) {
    if (entity.name.toLowerCase() === lower || entity.aliases.includes(lower)) return entity;
  }
  return null;
}

/* Books, blogs, writing and project cards: published on the site, so the
   agent should know them too. Experience and case studies are deliberately
   left out: their agent-facing wording is curated in public-notes.md. */
export async function syncContent(): Promise<SyncReport[]> {
  const entities = new Map((await store.listEntities()).map((entity) => [entity.key, entity]));
  if (!entities.has("personal-life")) {
    return [{ ...emptyReport("content"), notes: ["Seed memory first: the personal-life section is missing."] }];
  }

  const [books, blogs, posts, projects] = await Promise.all([getBooks(), getBlogs(), getPosts(), getProjects()]);
  const reports: SyncReport[] = [];

  reports.push(
    await reconcile(
      "books",
      "content:books:",
      books.map((book) => ({
        sourceRef: `content:books:${slugify(`${book.title}-${book.author}`)}`,
        entityKey: "personal-life",
        kind: "fact" as const,
        facet: "Books",
        content: `He has read "${book.title}" by ${book.author}${book.favorite ? ", his favourite book" : ""}. In his own words: "${book.note}"`,
        importance: book.favorite ? 4 : 3,
      })),
      entities
    )
  );

  reports.push(
    await reconcile(
      "blogs",
      "content:blogs:",
      blogs.map((blog) => ({
        sourceRef: `content:blogs:${slugify(blog.url)}`,
        entityKey: "personal-life",
        kind: "fact" as const,
        facet: "Reading on the web",
        content: `${blog.kind === "site" ? "A site he keeps open" : "Writing he keeps coming back to"}: ${blog.title} by ${blog.author}. His note: "${blog.note}"`,
        importance: blog.featured ? 3 : 2,
      })),
      entities
    )
  );

  if (posts.length) {
    await ensureEntity(
      { key: "writing", name: "His writing", heading: "His writing", kind: "other", aliases: ["blog post", "his writing", "articles"], importance: 3, sortOrder: 4000 },
      entities
    );
  }
  reports.push(
    await reconcile(
      "posts",
      "content:posts:",
      posts.map((post) => ({
        sourceRef: `content:posts:${slugify(post.url)}`,
        entityKey: "writing",
        kind: "fact" as const,
        facet: null,
        content: `He wrote "${post.title}" (${post.date}). ${post.summary}`,
        importance: 3,
      })),
      entities
    )
  );

  const projectRows: Desired[] = [];
  for (const project of projects) {
    const entity =
      matchEntity(project.name, entities) ??
      (await ensureEntity(
        {
          key: slugify(project.name),
          name: project.name,
          heading: `Project: ${project.name}`,
          kind: "project",
          aliases: [project.name.toLowerCase()],
          importance: 3,
          sortOrder: 4500,
        },
        entities
      ));
    const status = project.status === "building" ? " It is marked as currently being built." : "";
    projectRows.push({
      sourceRef: `content:projects:${slugify(project.name)}`,
      entityKey: entity.key,
      kind: "project",
      facet: "Work page card",
      content: `The Work page describes it as: ${project.tagline} Year: ${project.year}. Stack shown: ${project.stack.join(", ")}.${status}`,
      importance: 2,
    });
  }
  reports.push(await reconcile("projects", "content:projects:", projectRows, entities));
  store.invalidateSnapshot();
  return reports;
}

/* chess.com publishes ratings without a key. One status memory, superseded
   whenever the numbers move. */
export async function syncChess(fetcher: typeof fetch = fetch): Promise<SyncReport> {
  const username = (process.env.PORTFOLIO_CHESS_USERNAME ?? "haseeb_arshad").trim().toLowerCase();
  const response = await fetcher(`https://api.chess.com/pub/player/${encodeURIComponent(username)}/stats`, {
    headers: { "User-Agent": "haseebarshad.me portfolio memory sync", Accept: "application/json" },
  });
  if (!response.ok) return { ...emptyReport("chess"), notes: [`chess.com returned ${response.status}`] };
  const stats = (await response.json()) as Record<string, { last?: { rating?: number }; best?: { rating?: number } } | undefined>;
  const parts = (
    [
      ["rapid", stats.chess_rapid?.last?.rating],
      ["blitz", stats.chess_blitz?.last?.rating],
      ["bullet", stats.chess_bullet?.last?.rating],
      ["daily", stats.chess_daily?.last?.rating],
    ] as const
  ).filter(([, rating]) => typeof rating === "number" && rating > 0);
  if (!parts.length) return { ...emptyReport("chess"), notes: ["no rated games found"] };

  const entities = new Map((await store.listEntities()).map((entity) => [entity.key, entity]));
  if (!entities.has("personal-life")) return { ...emptyReport("chess"), notes: ["seed memory first"] };
  const phrase = parts.map(([kind, rating]) => `${rating} ${kind}`);
  const content = `His current chess.com ratings are ${phrase.length > 1 ? `${phrase.slice(0, -1).join(", ")} and ${phrase.at(-1)}` : phrase[0]}.`;
  return reconcile(
    "chess",
    "connector:chess.com:",
    [
      {
        sourceRef: "connector:chess.com:current",
        entityKey: "personal-life",
        kind: "status",
        facet: "Chess",
        content,
        importance: 3,
        validFrom: new Date().toISOString().slice(0, 10),
      },
    ],
    entities
  );
}

/* Public repositories pushed to in the last 30 days: the cheapest honest
   answer to "what has he been working on lately?". Names and his own
   one-line descriptions only. */
export async function syncGithub(fetcher: typeof fetch = fetch): Promise<SyncReport> {
  const user = (process.env.PORTFOLIO_GITHUB_USERNAME ?? "Haseeb-Arshad").trim();
  const response = await fetcher(`https://api.github.com/users/${encodeURIComponent(user)}/repos?sort=pushed&per_page=20&type=owner`, {
    headers: { "User-Agent": "haseebarshad.me portfolio memory sync", Accept: "application/vnd.github+json" },
  });
  if (!response.ok) return { ...emptyReport("github"), notes: [`GitHub returned ${response.status}`] };
  const repos = (await response.json()) as { name?: string; description?: string | null; fork?: boolean; private?: boolean; pushed_at?: string }[];
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const recent = repos
    .filter((repo) => repo.name && !repo.fork && !repo.private && repo.pushed_at && Date.parse(repo.pushed_at) >= cutoff)
    .slice(0, 6)
    .map((repo) => {
      const description = repo.description?.replace(/\s+/g, " ").trim().slice(0, 90);
      return description ? `${repo.name} (${description.replace(/[()]/g, "")})` : repo.name!;
    });

  const entities = new Map((await store.listEntities()).map((entity) => [entity.key, entity]));
  await ensureEntity(
    { key: "now", name: "Current focus", heading: "Current focus", kind: "summary", aliases: [], importance: 4, sortOrder: 15 },
    entities
  );
  const desired: Desired[] = recent.length
    ? [
        {
          sourceRef: "connector:github:recent",
          entityKey: "now",
          kind: "status",
          facet: "Public GitHub activity",
          content: `Public GitHub repositories he pushed to in the last 30 days: ${recent.join("; ")}. A repository name alone says nothing about what a project does.`,
          importance: 2,
          validFrom: new Date().toISOString().slice(0, 10),
        },
      ]
    : [];
  return reconcile("github", "connector:github:", desired, entities);
}

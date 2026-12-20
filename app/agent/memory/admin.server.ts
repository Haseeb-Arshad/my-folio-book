import { createHash, timingSafeEqual } from "node:crypto";
import type { MemoryVisibility, RefinableSkill } from "./types";
import { REFINABLE_SKILLS } from "./types";
import { embedQuery, openRouterKey } from "./llm.server";
import { ingestNote } from "./writer.server";
import { backfillEmbeddings, syncChess, syncContent, syncGithub } from "./sync.server";
import * as store from "./store.server";

/* ───────────────────────────────────────────────────────────
   The owner's write path, shared by the HTTP API and the CLI.

   Anything that can send an HTTPS request can feed memory: an
   iOS Shortcut, a Telegram or Slack bot, a GitHub Action, a
   cron job. Every action is explicit and named; there is no
   "run this SQL" or "set this field" escape hatch.
   ─────────────────────────────────────────────────────────── */

export function adminTokenConfigured() {
  return (process.env.PORTFOLIO_MEMORY_ADMIN_TOKEN?.trim().length ?? 0) >= 24;
}

/* Constant-time comparison of digests, so the token cannot be guessed a
   character at a time from response timings. */
export function authorized(header: string | null) {
  const expected = process.env.PORTFOLIO_MEMORY_ADMIN_TOKEN?.trim();
  if (!expected || expected.length < 24 || !header) return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return false;
  const given = createHash("sha256").update(match[1].trim()).digest();
  const wanted = createHash("sha256").update(expected).digest();
  return timingSafeEqual(given, wanted);
}

function visibility(value: unknown): MemoryVisibility | undefined {
  return value === "public" || value === "private" ? value : undefined;
}

function text(value: unknown, max = 4_000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function id(value: unknown) {
  return typeof value === "string" && UUID_RE.test(value) ? value : null;
}

export type AdminResult = { status: number; body: Record<string, unknown> };

const ok = (body: Record<string, unknown>): AdminResult => ({ status: 200, body: { ok: true, ...body } });
const bad = (error: string, status = 400): AdminResult => ({ status, body: { ok: false, error } });

export async function runAdminAction(payload: Record<string, unknown>): Promise<AdminResult> {
  if (!store.memoryConfigured()) return bad("Supabase is not configured on this server.", 503);
  const action = payload.action;

  switch (action) {
    case "status":
      return ok({ stats: await store.memoryStats(), embeddings: Boolean(openRouterKey()) });

    case "ingest":
    case "remember": {
      const note = text(payload.text);
      if (!note) return bad("Send the note as `text`.");
      const result = await ingestNote({
        text: note,
        visibility: visibility(payload.visibility),
        entityHint: text(payload.entity, 80) || undefined,
        dryRun: payload.dry_run === true,
      });
      return result.ok ? ok({ result }) : bad(result.error ?? "Nothing was stored.", 422);
    }

    case "search": {
      const query = text(payload.query, 600);
      if (!query) return bad("Send the search as `query`.");
      let embedding: number[] | null = null;
      try {
        embedding = openRouterKey() ? await embedQuery(query) : null;
      } catch {
        embedding = null;
      }
      const hits = await store.searchMemories(query, embedding, {
        matchCount: 15,
        includePrivate: payload.include_private === true,
      });
      return ok({ hits, semantic: Boolean(embedding) });
    }

    case "gaps": {
      const status = payload.status === "answered" || payload.status === "dismissed" ? payload.status : "open";
      return ok({ gaps: await store.listGaps({ status, limit: 100 }) });
    }

    case "answer_gap": {
      const gapId = id(payload.id);
      const answer = text(payload.text);
      if (!gapId || !answer) return bad("Send the gap `id` and the answer as `text`.");
      const gap = await store.getGap(gapId);
      if (!gap) return bad("No such gap.", 404);
      const result = await ingestNote({
        text: answer,
        source: "gap_answer",
        question: gap.question,
        visibility: visibility(payload.visibility),
      });
      if (!result.ok) return bad(result.error ?? "Nothing was stored.", 422);
      const memoryIds = result.decisions.map((decision) => decision.memoryId).filter((value): value is string => Boolean(value));
      await store.resolveGap(gapId, "answered", memoryIds);
      return ok({ result });
    }

    case "dismiss_gap": {
      const gapId = id(payload.id);
      if (!gapId) return bad("Send the gap `id`.");
      await store.resolveGap(gapId, "dismissed");
      return ok({});
    }

    case "visibility": {
      const memoryId = id(payload.id);
      const next = visibility(payload.visibility);
      if (!memoryId || !next) return bad("Send the memory `id` and `visibility` (public or private).");
      return ok({ changed: await store.setMemoryVisibility(memoryId, next, "owner") });
    }

    case "forget": {
      const memoryId = id(payload.id);
      if (!memoryId) return bad("Send the memory `id`.");
      return ok({ retracted: await store.retractMemory(memoryId, "owner", text(payload.reason, 200) || "owner request") });
    }

    case "approve": {
      const memoryId = id(payload.id);
      if (!memoryId) return bad("Send the memory `id`.");
      return ok({ activated: await store.activatePending(memoryId, "owner") });
    }

    case "sync": {
      const wanted = Array.isArray(payload.connectors)
        ? payload.connectors.filter((item): item is string => typeof item === "string")
        : ["content", "chess", "github", "embeddings"];
      const reports: unknown[] = [];
      if (wanted.includes("content")) reports.push(...(await syncContent()));
      if (wanted.includes("chess")) reports.push(await syncChess());
      if (wanted.includes("github")) reports.push(await syncGithub());
      if (wanted.includes("embeddings")) reports.push({ name: "embeddings", ...(await backfillEmbeddings()) });
      return ok({ reports });
    }

    case "skills":
      return ok({ overlays: await store.listOverlays() });

    case "promote_skill": {
      const overlayId = id(payload.id);
      if (!overlayId) return bad("Send the overlay `id`.");
      return ok({ overlay: await store.promoteOverlay(overlayId) });
    }

    case "rollback_skill": {
      const skill = payload.skill;
      if (!(REFINABLE_SKILLS as readonly unknown[]).includes(skill)) return bad("Unknown skill.");
      return ok({ restored: await store.rollbackOverlay(skill as RefinableSkill) });
    }

    default:
      return bad(
        "Unknown action. Use one of: status, ingest, search, gaps, answer_gap, dismiss_gap, visibility, forget, approve, sync, skills, promote_skill, rollback_skill."
      );
  }
}

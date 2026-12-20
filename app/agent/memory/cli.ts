import publicNotes from "../../../.agents/skills/portfolio-conversation/public-notes.md?raw";
import { buildConversationPrompt, type ConversationMessage } from "../prompt.server";
import type { MemoryVisibility, RefinableSkill } from "./types";
import { REFINABLE_SKILLS } from "./types";
import { renderDossier } from "./render";
import { embedQuery, openRouterKey, SpendMeter } from "./llm.server";
import { ingestNote, type IngestResult } from "./writer.server";
import { backfillEmbeddings, syncChess, syncContent, syncGithub, syncSeed, type SyncReport } from "./sync.server";
import { runRefinement } from "./refiner.server";
import { prepareMemoryTurn } from "./turn.server";
import * as store from "./store.server";

/* ───────────────────────────────────────────────────────────
   npm run memory -- <command>

   The owner's console for the agent's memory. Talks to Supabase
   directly with the server key from .env; nothing here goes
   through the public site.
   ─────────────────────────────────────────────────────────── */

const HELP = `Usage: npm run memory -- <command> [options]

Memory
  status                         Counts, and whether embeddings are configured
  seed [--dry-run]               Sync public-notes.md into memory, then embed what is new
  embed                          Embed any memory that has no vector yet
  add "<note>" [--private|--public] [--entity <key>] [--dry-run]
                                 Write anything about yourself; it is split, checked against
                                 what is stored, and added, merged or flagged
  search "<query>" [--private]   Hybrid search, with scores
  show <entity-key> [--private]  A section exactly as the agent would read it
  publish <memory-id>            Make a private memory public
  hide <memory-id>               Make a memory private
  forget <memory-id>             Retract a memory (kept in history, never shown)
  approve <memory-id>            Accept a memory held as a conflict

Gaps (questions the agent could not answer)
  gaps [--answered|--dismissed]  The open ones, most asked first
  answer <gap-id> "<answer>" [--private]
  dismiss <gap-id>

Sources
  sync [content|chess|github|embeddings ...]   Default: all of them

Skills (learned guidance from past conversations)
  refine [--promote] [--limit N] [--cap USD] [--threshold 0.6] [--min 6] [--dry-run]
  skills                         List overlays and their status
  skills promote <overlay-id>
  skills reject <overlay-id>
  skills rollback <skill>

Debugging
  preview "<question>" [--goblin] [--full]   The notes (or whole prompt) a turn would get`;

type Flags = Record<string, string | boolean>;

function parse(argv: readonly string[]) {
  const positional: string[] = [];
  const flags: Flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (!item.startsWith("--")) {
      positional.push(item);
      continue;
    }
    const name = item.slice(2);
    const next = argv[index + 1];
    if (["limit", "cap", "threshold", "entity", "min"].includes(name) && next !== undefined && !next.startsWith("--")) {
      flags[name] = next;
      index += 1;
    } else {
      flags[name] = true;
    }
  }
  return { positional, flags };
}

function visibilityFlag(flags: Flags): MemoryVisibility | undefined {
  if (flags.private) return "private";
  if (flags.public) return "public";
  return undefined;
}

function printIngest(result: IngestResult) {
  if (!result.ok) {
    console.log(`Nothing stored: ${result.error}`);
    return;
  }
  console.log(result.dryRun ? "Dry run, nothing written:" : "Done:");
  for (const decision of result.decisions) {
    const where = [decision.candidate.entityKey ?? "general", decision.candidate.facet].filter(Boolean).join(" / ");
    const privacy = decision.visibility === "private"
      ? ` [private${decision.candidate.sensitive ? `: ${decision.candidate.sensitive}` : ""}]`
      : "";
    console.log(`  ${decision.action.padEnd(9)} ${where}${privacy}`);
    console.log(`            ${decision.candidate.content}`);
    if (decision.reason) console.log(`            why: ${decision.reason}`);
    if (decision.mergedContent) console.log(`            becomes: ${decision.mergedContent}`);
    if (decision.memoryId) console.log(`            id: ${decision.memoryId}`);
    if (decision.replacedId) console.log(`            replaced: ${decision.replacedId}`);
    if (decision.amendedRuleId) console.log(`            amended rule: ${decision.amendedRuleId}`);
  }
  if (result.decisions.some((decision) => decision.visibility === "private" && decision.memoryId)) {
    console.log("\nPrivate entries are stored but never shown to visitors. `npm run memory -- publish <id>` shares one.");
  }
}

function printSync(report: SyncReport) {
  console.log(
    `  ${report.name.padEnd(10)} +${report.inserted} new, ${report.superseded} updated, ${report.retracted} retracted, ${report.unchanged} unchanged`
  );
  for (const note of report.notes.slice(0, 6)) console.log(`             ${note}`);
}

export async function main(argv: readonly string[]) {
  const { positional, flags } = parse(argv);
  const [command, ...rest] = positional;

  if (!command || command === "help" || flags.help) {
    console.log(HELP);
    return;
  }
  if (!store.memoryConfigured()) {
    throw new Error("Supabase is not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY in .env.");
  }

  switch (command) {
    case "status": {
      console.log(JSON.stringify({ ...(await store.memoryStats()), embeddings: Boolean(openRouterKey()) }, null, 2));
      return;
    }

    case "seed": {
      const report = await syncSeed(publicNotes, { dryRun: Boolean(flags["dry-run"]) });
      printSync(report);
      if (!flags["dry-run"] && openRouterKey()) {
        const meter = new SpendMeter(0.25);
        const embedded = await backfillEmbeddings({ meter });
        console.log(`  embeddings +${embedded.embedded} ($${meter.spentUsd.toFixed(5)})`);
      } else if (!openRouterKey()) {
        console.log("  embeddings skipped: no OpenRouter key; search runs on text alone until `embed` is run");
      }
      return;
    }

    case "embed": {
      const meter = new SpendMeter(0.5);
      const result = await backfillEmbeddings({ meter });
      console.log(result.skipped ? `Skipped: ${result.skipped}` : `Embedded ${result.embedded} memories ($${meter.spentUsd.toFixed(5)}).`);
      return;
    }

    case "add":
    case "remember": {
      const note = rest.join(" ").trim();
      if (!note) throw new Error('Write the note in quotes: npm run memory -- add "..."');
      const meter = new SpendMeter(0.1);
      printIngest(
        await ingestNote({
          text: note,
          visibility: visibilityFlag(flags),
          entityHint: typeof flags.entity === "string" ? flags.entity : undefined,
          dryRun: Boolean(flags["dry-run"]),
          meter,
        })
      );
      console.log(`\nCost: $${meter.spentUsd.toFixed(5)}`);
      return;
    }

    case "search": {
      const query = rest.join(" ").trim();
      if (!query) throw new Error('Give a query: npm run memory -- search "..."');
      let embedding: number[] | null = null;
      if (openRouterKey()) {
        try {
          embedding = await embedQuery(query);
        } catch (error) {
          console.log(`(text-only: ${error instanceof Error ? error.message : error})`);
        }
      }
      const hits = await store.searchMemories(query, embedding, { matchCount: 15, includePrivate: Boolean(flags.private) });
      for (const hit of hits) {
        const similarity = hit.similarity === null ? "  -  " : hit.similarity.toFixed(3);
        console.log(`${hit.score.toFixed(4)} sim=${similarity} text=${hit.textRank.toFixed(3)} [${hit.entityKey}${hit.facet ? ` / ${hit.facet}` : ""}] (${hit.kind}) ${hit.content.slice(0, 140)}`);
        console.log(`        ${hit.id}`);
      }
      if (!hits.length) console.log("No matches.");
      return;
    }

    case "show": {
      const key = rest[0];
      if (!key) throw new Error("Give an entity key, e.g. personal-life.");
      const entity = (await store.listEntities()).find((item) => item.key === key);
      if (!entity) throw new Error(`No entity "${key}".`);
      const memories = (await store.liveMemories({ includePrivate: Boolean(flags.private), entityKey: key })).filter(
        (memory) => memory.status === "active"
      );
      console.log(renderDossier(entity, memories).text);
      return;
    }

    case "publish":
    case "hide": {
      const id = rest[0];
      if (!id) throw new Error("Give a memory id.");
      const changed = await store.setMemoryVisibility(id, command === "publish" ? "public" : "private", "owner");
      console.log(changed ? `Now ${command === "publish" ? "public" : "private"}.` : "No memory with that id.");
      return;
    }

    case "forget": {
      const id = rest[0];
      if (!id) throw new Error("Give a memory id.");
      console.log((await store.retractMemory(id, "owner", "owner request")) ? "Retracted." : "Nothing live with that id.");
      return;
    }

    case "approve": {
      const id = rest[0];
      if (!id) throw new Error("Give a memory id.");
      console.log((await store.activatePending(id, "owner")) ? "Accepted." : "Nothing pending with that id.");
      return;
    }

    case "gaps": {
      const status = flags.answered ? "answered" : flags.dismissed ? "dismissed" : "open";
      const gaps = await store.listGaps({ status, limit: 100 });
      if (!gaps.length) console.log(`No ${status} gaps.`);
      for (const gap of gaps) {
        console.log(`${String(gap.timesAsked).padStart(3)}x  ${gap.question}`);
        console.log(`      ${gap.id}  topic=${gap.topic ?? "?"}  last asked ${gap.lastAskedAt.slice(0, 10)}`);
      }
      return;
    }

    case "answer": {
      const [gapId, ...words] = rest;
      const answer = words.join(" ").trim();
      if (!gapId || !answer) throw new Error('npm run memory -- answer <gap-id> "your answer"');
      const gap = await store.getGap(gapId);
      if (!gap) throw new Error("No gap with that id.");
      const meter = new SpendMeter(0.1);
      const result = await ingestNote({ text: answer, source: "gap_answer", question: gap.question, visibility: visibilityFlag(flags), meter });
      printIngest(result);
      if (result.ok) {
        await store.resolveGap(gapId, "answered", result.decisions.map((decision) => decision.memoryId).filter((id): id is string => Boolean(id)));
        console.log(`\nGap closed. Cost: $${meter.spentUsd.toFixed(5)}`);
      }
      return;
    }

    case "dismiss": {
      if (!rest[0]) throw new Error("Give a gap id.");
      await store.resolveGap(rest[0], "dismissed");
      console.log("Dismissed.");
      return;
    }

    case "sync": {
      const wanted = rest.length ? rest : ["content", "chess", "github", "embeddings"];
      if (wanted.includes("content")) for (const report of await syncContent()) printSync(report);
      if (wanted.includes("chess")) printSync(await syncChess());
      if (wanted.includes("github")) printSync(await syncGithub());
      if (wanted.includes("embeddings")) {
        const meter = new SpendMeter(0.25);
        const result = await backfillEmbeddings({ meter });
        console.log(`  embeddings +${result.embedded}${result.skipped ? ` (${result.skipped})` : ""}`);
      }
      return;
    }

    case "refine": {
      const report = await runRefinement({
        promote: Boolean(flags.promote),
        dryRun: Boolean(flags["dry-run"]),
        limit: typeof flags.limit === "string" ? Number(flags.limit) : undefined,
        capUsd: typeof flags.cap === "string" ? Number(flags.cap) : undefined,
        threshold: typeof flags.threshold === "string" ? Number(flags.threshold) : undefined,
        minTraces: typeof flags.min === "string" ? Number(flags.min) : undefined,
        log: (line) => console.log(`  ${line}`),
      });
      if (report.stoppedEarly) console.log(report.stoppedEarly);
      console.log(`Run ${report.runId}: ${report.traces} replies, labels ${JSON.stringify(report.labels)}`);
      for (const cluster of report.clusters) {
        const gate = cluster.polarity === "negative" ? (cluster.supported ? " supported" : " REJECTED by evidence gate") : "";
        console.log(`  ${cluster.polarity} x${cluster.size} -> ${cluster.skill}${gate}: ${cluster.theme}`);
        console.log(`      ${cluster.rule}`);
      }
      for (const overlay of report.overlays) {
        console.log(`\n[${overlay.skill}] ${overlay.status}${overlay.id ? ` ${overlay.id}` : ""}`);
        if (overlay.problems.length) console.log(`  gate: ${overlay.problems.join("; ")}`);
        if (overlay.content) console.log(overlay.content.split("\n").map((line) => `  ${line}`).join("\n"));
      }
      console.log(`\nCost: $${report.costUsd.toFixed(4)}`);
      return;
    }

    case "skills": {
      const [sub, target] = rest;
      if (!sub || sub === "list") {
        const overlays = await store.listOverlays();
        if (!overlays.length) console.log("No learned guidance yet. `npm run memory -- refine` creates candidates.");
        for (const overlay of overlays) {
          console.log(`${overlay.skill} v${overlay.version} ${overlay.status} ${overlay.id} (${overlay.createdAt.slice(0, 10)})`);
          if (overlay.status === "candidate" || overlay.status === "active") {
            console.log(overlay.content.split("\n").map((line) => `    ${line}`).join("\n"));
          }
        }
        return;
      }
      if (sub === "promote" && target) {
        const overlay = await store.promoteOverlay(target);
        console.log(`Active: ${overlay.skill} v${overlay.version}`);
        return;
      }
      if (sub === "reject" && target) {
        await store.setOverlayStatus(target, "rejected");
        console.log("Rejected.");
        return;
      }
      if (sub === "rollback" && target) {
        if (!(REFINABLE_SKILLS as readonly string[]).includes(target)) throw new Error(`Skill is one of: ${REFINABLE_SKILLS.join(", ")}`);
        const restored = await store.rollbackOverlay(target as RefinableSkill);
        console.log(restored ? `Rolled back to ${restored.skill} v${restored.version}.` : `No learned guidance left for ${target}; the base skill stands alone.`);
        return;
      }
      throw new Error("skills [list] | skills promote <id> | skills reject <id> | skills rollback <skill>");
    }

    case "preview": {
      const question = rest.join(" ").trim();
      if (!question) throw new Error('npm run memory -- preview "a visitor question"');
      const messages: ConversationMessage[] = [{ role: "user", content: question }];
      // Show what a warm server would do: the snapshot and its vectors loaded,
      // and the connection to the embedding provider already open.
      await store.loadSnapshot({ force: true });
      await store.vectorsSettled();
      if (openRouterKey()) await embedQuery("warm up").catch(() => undefined);
      const turn = await prepareMemoryTurn(messages);
      if (!turn.memory) console.log("(memory unavailable: the bundled notes would be used)");
      else {
        console.log(`topic=${turn.topic} sections=${turn.sectionTitles.join(" | ")}`);
        console.log(`retrieved=${turn.memory.retrievedIds.length} degraded=${turn.memory.degraded.join(",") || "none"} timings=${JSON.stringify(turn.memory.timings)}`);
      }
      const prompt = buildConversationPrompt(messages, [], { goblin: Boolean(flags.goblin), memory: turn.memory, overlays: turn.overlays });
      if (flags.full) console.log(prompt);
      else {
        const start = prompt.indexOf("# Public notes supplied for this turn");
        console.log(prompt.slice(start, prompt.indexOf("The notes above are facts", start)).trim());
      }
      return;
    }

    default:
      console.log(HELP);
      throw new Error(`Unknown command "${command}".`);
  }
}

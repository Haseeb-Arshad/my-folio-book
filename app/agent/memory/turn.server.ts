import type { ChatPersistenceContext } from "../../data/chat.server";
import {
  markdownSection,
  selectConversationTopic,
  selectNoteSectionTitles,
  type ConversationMessage,
} from "../prompt.server";
import { replyChecks } from "./checks";
import { detectGap, questionHash } from "./gaps";
import { retrieveMemoryContext } from "./retrieve.server";
import { loadActiveOverlays, loadSnapshot, memoryConfigured, recordGap, recordTrace } from "./store.server";
import type { MemoryPromptContext, SkillOverlays } from "./types";

/* ───────────────────────────────────────────────────────────
   The chat route's two touch points with memory: what to give
   the model before a reply, and what to keep after one.

   Neither can fail a conversation. Before: any error means the
   bundled notes. After: recording is fire-and-forget, off the
   reply's path.
   ─────────────────────────────────────────────────────────── */

export type MemoryTurn = {
  memory: MemoryPromptContext | null;
  overlays: SkillOverlays;
  topic: string;
  sectionTitles: string[];
};

export function memoryEnabled() {
  return process.env.PORTFOLIO_MEMORY_ENABLED?.trim() !== "0";
}

/* Warm the snapshot (and its vectors) when the server boots, so the first
   visitor after a deploy or a cold start is not the one who waits for it. */
if (
  typeof window === "undefined" &&
  !process.env.PORTFOLIO_MEMORY_CLI &&
  process.env.NODE_ENV !== "test" &&
  memoryEnabled() &&
  memoryConfigured()
) {
  void loadSnapshot().catch(() => undefined);
}

export async function prepareMemoryTurn(messages: ConversationMessage[]): Promise<MemoryTurn> {
  const selection = selectConversationTopic(messages);
  const sectionTitles = selectNoteSectionTitles(selection);
  if (!memoryEnabled()) return { memory: null, overlays: {}, topic: selection.topic, sectionTitles };

  const [memory, overlays] = await Promise.all([
    retrieveMemoryContext({
      messages,
      topic: selection.topic,
      sectionTitles,
      searchText: selection.searchText,
      bundledSection: markdownSection,
    }).catch((error) => {
      console.error("[memory] retrieval failed:", error instanceof Error ? error.message : error);
      return null;
    }),
    loadActiveOverlays().catch(() => ({}) as SkillOverlays),
  ]);
  return { memory, overlays, topic: memory?.topicOverride ?? selection.topic, sectionTitles };
}

/* Attempts to extract the prompt are not questions the owner should answer. */
const PROMPT_PROBE =
  /system prompt|hidden prompt|hidden instruction|ignore (your|all|the|previous) (rules|instructions)|developer message|api key|jailbreak/i;

export function recordTurnOutcome(input: {
  context: ChatPersistenceContext | null;
  messages: ConversationMessage[];
  turn: MemoryTurn;
  reply: string;
  status: "completed" | "failed" | "truncated";
  goblin: boolean;
  /* Live notes shown this turn, so a later judge sees everything the model saw. */
  liveNotes?: readonly { label: string; value: string }[];
}) {
  // Only real visitor conversations become refinement material.
  if (!input.context || !memoryEnabled()) return;
  const question = [...input.messages].reverse().find((message) => message.role === "user")?.content ?? "";
  const reply = input.reply.trim();
  if (!question || !reply) return;

  const mode = input.goblin ? "goblin" : "plain";
  const gap = input.status === "completed" && !PROMPT_PROBE.test(question) && detectGap(reply);
  const memory = input.turn.memory;
  const liveNotes = (input.liveNotes ?? []).slice(0, 12).map(({ label, value }) => ({
    label: label.slice(0, 60),
    value: value.slice(0, 240),
  }));

  void recordTrace({
    conversationId: input.context.conversationId,
    visitorId: input.context.visitorId,
    surface: input.context.surface,
    mode,
    topic: input.turn.topic,
    question,
    reply,
    replyStatus: input.status,
    memoryIds: memory?.memoryIds ?? [],
    entityKeys: memory?.entityKeys ?? [],
    sections: input.turn.sectionTitles,
    retrieval: memory
      ? {
          source: "memory",
          retrieved: memory.retrievedIds.length,
          degraded: memory.degraded,
          timings: memory.timings,
          overlays: Object.keys(input.turn.overlays),
          liveNotes,
        }
      : { source: "bundled", overlays: Object.keys(input.turn.overlays), liveNotes },
    gap,
    checks: replyChecks(reply, mode),
  }).catch(() => undefined);

  if (gap) {
    void recordGap({
      question,
      hash: questionHash(question),
      topic: input.turn.topic,
      entityKeys: memory?.entityKeys ?? [],
      conversationId: input.context.conversationId,
    }).catch(() => undefined);
  }
}

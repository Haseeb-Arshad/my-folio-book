import type { MemoryEntity } from "./types";
import { collapseWhitespace } from "./text";

export type QueryMessage = { role: "user" | "assistant"; content: string };

const MAX_LATEST = 600;
const MAX_PREVIOUS = 300;

/* A question that leans on the previous one: it opens as a continuation
   ("and what about…", "tell me more") or points back at something ("why does
   that matter?", "how did it work?"). "He" and "his" do not count: on this
   site they mean Haseeb, not the last answer. */
const CONTINUATION = /^(and|so|but|also|ok(ay)?|then|tell me more|more on|go on|elaborate|explain|like what|such as|how so|why so|really)\b/i;
const POINTS_BACK = /\b(it|that|this|those|these|them|there|the (first|second|third|last|other) one|that one|the same)\b/i;

function wordCount(value: string) {
  return value.split(/\s+/).filter(Boolean).length;
}

/* The text the hybrid search runs on. The latest question alone, unless it
   leans on the previous one, in which case that question rides along so
   "why does that matter?" still searches for the thing "that" points at. */
export function buildRetrievalQuery(messages: readonly QueryMessage[]) {
  const users = messages.filter((message) => message.role === "user");
  const latest = collapseWhitespace(users.at(-1)?.content ?? "").slice(0, MAX_LATEST);
  if (!latest) return "";
  const previous = collapseWhitespace(users.at(-2)?.content ?? "").slice(0, MAX_PREVIOUS);
  const words = wordCount(latest);
  const needsContext =
    Boolean(previous) && (words <= 4 || CONTINUATION.test(latest) || (words <= 12 && POINTS_BACK.test(latest)));
  return needsContext ? `${previous}\n${latest}` : latest;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/* Whole-word-ish alias match, so "Milo" does not fire inside "milometer". */
export function mentions(haystack: string, needle: string) {
  if (!needle.trim()) return false;
  return new RegExp(`(^|[^a-z0-9])${escapeRegExp(needle.toLowerCase())}([^a-z0-9]|$)`, "i").test(
    haystack.toLowerCase()
  );
}

/* Entities a piece of text names by one of their aliases. Longer aliases are
   tried first so "lead truth engine" wins over a bare "lead". */
export function detectEntities(text: string, entities: readonly MemoryEntity[]) {
  const found: string[] = [];
  const candidates = entities
    .flatMap((entity) => entity.aliases.map((alias) => ({ key: entity.key, alias })))
    .filter(({ alias }) => alias.length >= 3)
    .sort((left, right) => right.alias.length - left.alias.length);
  for (const { key, alias } of candidates) {
    if (!found.includes(key) && mentions(text, alias)) found.push(key);
  }
  return found;
}

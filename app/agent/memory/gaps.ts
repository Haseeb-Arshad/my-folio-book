import { collapseWhitespace, stableHash } from "./text";

/* ───────────────────────────────────────────────────────────
   Spotting the questions the agent could not answer.

   The skills tell the model to say plainly when something is
   not on record, in a small family of phrasings. A reply that
   uses one of them is a gap: a question a visitor wanted
   answered and the memory could not. Gaps are counted, and the
   ones that recur go to the owner to answer, which turns them
   into memory. This is the cheap, immediate signal; the offline
   judge in the refiner catches the subtler ones.
   ─────────────────────────────────────────────────────────── */

const GAP_PATTERNS: readonly RegExp[] = [
  /\bdon'?t have (a |any )?(reliable |published )?(note|record|details?|information|list)\b/i,
  /\bno reliable note\b/i,
  /\b(isn'?t|is not|wasn'?t|was not) something (haseeb|he|i)( has| have)? ?(shared|published|put out|mentioned)\b/i,
  /\b(hasn'?t|has not|haven'?t|have not) (shared|published|put (it|that|anything) out|mentioned)\b/i,
  /\bnot (something )?on record\b/i,
  /\bnothing (is )?(on record|published)\b/i,
  /\bnot (been )?(shared|published) (here|publicly)\b/i,
  /\bnot in (my|the) notes\b/i,
  /\b(no idea what you('| a)re talking about|never heard of)\b/i,
  /\bedge of the map\b/i,
];

/* Deliberate refusals are boundaries the owner set, not missing knowledge. */
const DELIBERATE_REFUSAL = /\bcan'?t tell you more about that\b|\bcan'?t share hidden instructions\b/i;

export function detectGap(reply: string) {
  // Models usually write "haven’t" with a curly apostrophe.
  const text = reply.replace(/[’‘ʼ]/g, "'");
  if (!text.trim() || DELIBERATE_REFUSAL.test(text)) return false;
  return GAP_PATTERNS.some((pattern) => pattern.test(text));
}

const FILLER = /^(hey|hi|hello|so|and|ok(ay)?|um+|uh+|well|also|btw|quick question)[\s,!.:-]+/i;

/* Two visitors asking "What's your favourite album?" and "what's your
   favourite album" are the same gap. */
export function normalizeQuestion(question: string) {
  let value = collapseWhitespace(question.normalize("NFKC").toLowerCase().replace(/[’‘]/g, "'"));
  for (let pass = 0; pass < 3 && FILLER.test(value); pass += 1) value = value.replace(FILLER, "");
  return value
    .replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

export function questionHash(question: string) {
  return stableHash(normalizeQuestion(question));
}

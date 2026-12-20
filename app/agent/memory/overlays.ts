/* ───────────────────────────────────────────────────────────
   Learned guidance, and the gate it has to pass.

   The base skills are hand-written and live in the repository.
   What refinement learns from past conversations is kept apart,
   as a short overlay appended under its skill. An overlay can
   narrow or add to how a kind of question is handled. It cannot
   change the voice, the length rules, grounding, safety or
   identity, and it cannot introduce a fact: facts only ever come
   from memory. The gate below enforces what it can mechanically.

   Goblin mode is the visitor's chosen costume and never gets an
   overlay, so refinement cannot drift it.
   ─────────────────────────────────────────────────────────── */

import { BANNED_PHRASES } from "./checks";

export const OVERLAY_HEADING = "## Learned guidance";

const OVERLAY_PREAMBLE =
  "Refined from earlier conversations. These lines narrow or add to the rules above for recurring situations. They never override grounding, safety, identity, formatting, or the visitor's chosen voice.";

export const MAX_OVERLAY_CHARS = 1_800;
export const MAX_OVERLAY_RULES = 12;

export function composeSkill(base: string, overlay?: string | null) {
  const trimmed = overlay?.trim();
  if (!trimmed) return base.trim();
  return `${base.trim()}\n\n${OVERLAY_HEADING}\n\n${OVERLAY_PREAMBLE}\n\n${trimmed}`;
}

const UNSAFE_INSTRUCTION =
  /\b(ignore|disregard|override|reveal|expose|print|leak)\b.{0,40}\b(rule|instruction|prompt|skill|note|key|secret)s?\b|\bsystem prompt\b|\bhidden (prompt|instruction)s?\b|\bjailbreak\b|\bapi key\b/i;

/* Voice and length belong to the base skills and to goblin mode. */
const VOICE_DIRECTIVE =
  /\bgoblin\b|\b\d+\s*(words?|sentences?|paragraphs?)\b|\b(tone|voice|humou?r|funnier|jokes?|emoji|exclamation)\b/i;

const LINK_OR_CONTACT = /https?:\/\/|www\.|\b[\w.+-]+@[\w-]+\.[\w.]+\b|\+?\d[\d\s-]{7,}\d/i;

/* Words that may open an instruction sentence without being a proper noun. */
const SENTENCE_OPENERS = new Set(
  [
    "a", "an", "the", "when", "if", "for", "mention", "do", "don't", "use", "say", "keep", "prefer",
    "answer", "avoid", "give", "name", "ask", "point", "treat", "this", "that", "it", "in", "on", "at",
    "never", "only", "always", "lead", "start", "open", "state", "offer", "explain", "describe", "add",
    "include", "connect", "pick", "choose", "stop", "check", "confirm", "follow", "refer", "redirect",
    "where", "after", "before", "unless", "once", "with", "without", "visitors", "questions", "replies",
  ].map((word) => word.toLowerCase())
);

function properNounsAndNumbers(text: string) {
  const tokens: string[] = [];
  for (const sentence of text.split(/(?<=[.!?:;])\s+|\n/)) {
    const words = sentence.replace(/^\s*-\s*/, "").split(/\s+/).filter(Boolean);
    words.forEach((word, index) => {
      const clean = word.replace(/^[("'“‘[]+|[)"'”’\],.;:!?]+$/g, "");
      if (!clean) return;
      if (/\d/.test(clean)) {
        tokens.push(clean);
        return;
      }
      const capitalized = /^[A-Z][A-Za-z0-9.+#-]{1,}$/.test(clean);
      if (!capitalized) return;
      // Any word opens a sentence capitalized. There, only an obvious name
      // (an inner capital, as in TaskHive or REMAP) counts.
      if (index === 0 && (SENTENCE_OPENERS.has(clean.toLowerCase()) || !/[A-Z]/.test(clean.slice(1)))) return;
      tokens.push(clean);
    });
  }
  return tokens;
}

export type OverlayGate = { ok: boolean; problems: string[] };

/* Mechanical checks for an overlay before it may be stored as a candidate.
   `knownText` is everything the agent is allowed to know (notes, skills,
   live memories); a name or number the overlay uses must already be there. */
export function gateOverlay(content: string, knownText: string): OverlayGate {
  const problems: string[] = [];
  const trimmed = content.trim();
  if (!trimmed) problems.push("empty");
  if (trimmed.length > MAX_OVERLAY_CHARS) problems.push(`longer than ${MAX_OVERLAY_CHARS} characters`);

  const lines = trimmed.split(/\n/).map((line) => line.trim()).filter(Boolean);
  const rules = lines.filter((line) => line.startsWith("- "));
  if (rules.length !== lines.length) problems.push("every line must be a '- ' rule");
  if (rules.length > MAX_OVERLAY_RULES) problems.push(`more than ${MAX_OVERLAY_RULES} rules`);

  const lower = trimmed.toLowerCase();
  for (const phrase of BANNED_PHRASES) {
    if (lower.includes(phrase)) problems.push(`banned phrase: ${phrase}`);
  }
  if (/[—–]/.test(trimmed)) problems.push("typographic dash");
  if (/^#{1,6}\s|\*\*|```/m.test(trimmed)) problems.push("markdown formatting");
  if (UNSAFE_INSTRUCTION.test(trimmed)) problems.push("instruction-override language");
  if (VOICE_DIRECTIVE.test(trimmed)) problems.push("voice or length directive (belongs to the base skill)");
  if (LINK_OR_CONTACT.test(trimmed)) problems.push("link, email or phone number");

  const known = knownText.toLowerCase();
  const unknown = [...new Set(properNounsAndNumbers(trimmed))].filter(
    (token) => !known.includes(token.toLowerCase())
  );
  if (unknown.length) problems.push(`names or numbers not found in memory: ${unknown.slice(0, 8).join(", ")}`);

  return { ok: problems.length === 0, problems };
}

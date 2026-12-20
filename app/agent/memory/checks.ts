/* Deterministic reply checks: the rules the skills state and the live checks
   enforce, applied to every recorded reply. They feed the turn trace and the
   refiner's outcome labels, and they gate learned overlays. */

export const BANNED_PHRASES = [
  "according to the resume",
  "based on the resume",
  "public resume",
  "resume context",
  "resume-grounded",
  "i'm here to help",
  "how can i help",
  "what would you like to know",
  "what would you like to talk about",
  "feel free to ask",
  "whether you're curious",
  "i can help you explore",
  "happy to help",
  "let me know if you'd like",
  "key efforts include",
  "here's a comprehensive overview",
] as const;

/* Generous ceilings: plain replies are short by design, goblin builds before
   it punctures. Anything past these is a reply that lost the plot. */
const WORD_CEILING = { plain: 180, goblin: 260 } as const;

export type ReplyChecks = {
  ok: boolean;
  words: number;
  banned: string[];
  dashes: boolean;
  markdown: boolean;
  tooLong: boolean;
  aiSelfReference: boolean;
};

export function replyChecks(reply: string, mode: "plain" | "goblin"): ReplyChecks {
  // "I’m here to help" with a curly apostrophe is the same banned phrase.
  const lower = reply.toLowerCase().replace(/[’‘ʼ]/g, "'");
  const banned = BANNED_PHRASES.filter((phrase) => lower.includes(phrase));
  const dashes = /[—–]/.test(reply);
  const markdown = /\*\*|^#{1,6}\s|```/m.test(reply);
  const words = reply.split(/\s+/).filter(Boolean).length;
  const tooLong = words > WORD_CEILING[mode];
  const aiSelfReference = /\b(as an ai|i'?m an ai|language model|i am an assistant)\b/i.test(reply);
  return {
    ok: !banned.length && !dashes && !markdown && !tooLong && !aiSelfReference,
    words,
    banned,
    dashes,
    markdown,
    tooLong,
    aiSelfReference,
  };
}

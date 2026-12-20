/* Small text helpers shared by the memory modules. No dependencies, so the
   browser-free prompt code and the CLI can both use them. */

export function collapseWhitespace(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

export function slugify(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/g, "");
}

/* The identity of a statement: the same words about the same thing are the
   same memory, whatever the spacing, case or trailing punctuation. */
export function normalizeForHash(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .replace(/[\s.;,]+$/g, "")
    .trim();
}

/* FNV-1a, 64-bit, as hex. Stable across runtimes and fast enough to hash
   every memory on each seed run. Not a security boundary: it only dedupes. */
export function stableHash(value: string) {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const bytes = new TextEncoder().encode(value);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

export function memoryHash(entityKey: string | null, content: string) {
  return stableHash(`${entityKey ?? ""}\u0000${normalizeForHash(content)}`);
}

/* A rough token count for budgeting: about four characters per token for
   English prose, rounded up. Deliberately simple; the budget has headroom. */
export function estimateTokens(value: string) {
  return Math.ceil(value.length / 4);
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/* "2026-10-04" → "4 Oct 2026". Dates are calendar dates, not instants, so
   they are formatted without a time zone conversion. */
export function formatDay(isoDate: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!match) return isoDate;
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return isoDate;
  return `${Number(match[3])} ${month} ${match[1]}`;
}

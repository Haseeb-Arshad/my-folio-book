import type { EntityKind, MemoryEntity, MemoryKind } from "./types";
import { collapseWhitespace, memoryHash, slugify } from "./text";

/* ───────────────────────────────────────────────────────────
   Turns the curated public notes into memories.

   public-notes.md stays the hand-written authority and the
   offline fallback. Seeding splits each "## Section" into an
   entity and each bullet, paragraph or list into one memory,
   keeping the order and the sub-headings ("Published work:",
   "Do not say:") so a section rendered back from memory reads
   like the original.

   Instructions to the model inside the notes ("Do not say…",
   "Keep the public explanation at the concept level") become
   guardrail memories. They are kept with their section and are
   pinned whenever any memory of that section is shown.
   ─────────────────────────────────────────────────────────── */

export type SeedEntity = MemoryEntity;

export type SeedMemory = {
  entityKey: string;
  kind: MemoryKind;
  facet: string | null;
  content: string;
  importance: number;
  ordinal: number;
  sourceRef: string;
  contentHash: string;
};

export type SeedResult = {
  entities: SeedEntity[];
  memories: SeedMemory[];
};

type SectionShape = {
  key: string;
  name: string;
  heading: string;
  entityKind: EntityKind;
  memoryKind: MemoryKind;
  /* Case-study material sorts after the project's own lines. */
  ordinalBase: number;
  facetPrefix: string | null;
  /* Headings like "Project: X" outrank "Case study: X" as the display title. */
  headingRank: number;
};

/* Names a visitor might use, mirroring the router's named-section table in
   prompt.server.ts so memory and routing agree on what a name refers to. */
const SEED_ALIASES: Record<string, string[]> = {
  "summon-electronics": ["summon", "summon electronics"],
  "remap-ai": ["remap", "remap ai"],
  trecsol: ["trecsol"],
  almaymaar: ["almaymaar"],
  incillum: ["incillum"],
  "lead-truth-engine": ["lead truth", "lead truth engine"],
  taskhive: ["taskhive", "task hive"],
  oriexa: ["oriexa"],
  sayings: ["sayings"],
  codingcam: ["codingcam", "coding cam"],
  gideon: ["gideon"],
  "harsukh-residences": ["harsukh", "harsukh residences", "harsukh residencies"],
  milo: ["milo"],
  tracecli: ["tracecli", "trace cli"],
  wikiasterisk: ["wikiasterisk", "wiki asterisk", "wikiasterick"],
  "coffee-club": ["coffee club"],
  "nexus-dna-architecture": ["nexus dna", "nexus"],
};

function sectionShape(title: string): SectionShape {
  const clean = collapseWhitespace(title);
  const work = /^Work:\s*(.+)$/i.exec(clean);
  if (work) {
    const name = work[1].trim();
    return {
      key: slugify(name),
      name,
      heading: clean,
      entityKind: "employer",
      memoryKind: "experience",
      ordinalBase: 0,
      facetPrefix: null,
      headingRank: 2,
    };
  }
  const project = /^Project:\s*(.+)$/i.exec(clean);
  if (project) {
    const name = project[1].trim();
    return {
      key: slugify(name),
      name,
      heading: clean,
      entityKind: "project",
      memoryKind: "project",
      ordinalBase: 0,
      facetPrefix: null,
      headingRank: 2,
    };
  }
  const caseStudy = /^Case study:\s*(.+?)(?:\s*\(([^)]+)\))?$/i.exec(clean);
  if (caseStudy) {
    const name = caseStudy[1].trim();
    return {
      key: slugify(name),
      name,
      heading: `Project: ${name}`,
      entityKind: "project",
      memoryKind: "project",
      ordinalBase: 500,
      facetPrefix: "Case study",
      headingRank: 1,
    };
  }

  const fixed: Record<string, Omit<SectionShape, "heading" | "ordinalBase" | "facetPrefix" | "headingRank">> = {
    "identity and contact": { key: "identity", name: "Identity and contact", entityKind: "identity", memoryKind: "fact" },
    snapshot: { key: "snapshot", name: "Snapshot", entityKind: "summary", memoryKind: "fact" },
    "work index": { key: "work-index", name: "Work index", entityKind: "summary", memoryKind: "experience" },
    "project index": { key: "project-index", name: "Project index", entityKind: "summary", memoryKind: "project" },
    "technical toolbox": { key: "technical-toolbox", name: "Technical toolbox", entityKind: "skillset", memoryKind: "skill" },
    "education and learning": { key: "education", name: "Education and learning", entityKind: "education", memoryKind: "education" },
    "personal life": { key: "personal-life", name: "Personal life", entityKind: "personal", memoryKind: "fact" },
  };
  const known = fixed[clean.toLowerCase()];
  if (known) {
    return { ...known, heading: clean, ordinalBase: 0, facetPrefix: null, headingRank: 2 };
  }
  return {
    key: slugify(clean) || "notes",
    name: clean,
    heading: clean,
    entityKind: "other",
    memoryKind: "fact",
    ordinalBase: 0,
    facetPrefix: null,
    headingRank: 2,
  };
}

/* Lines that tell the model how to behave rather than what is true. Only an
   item that opens as an instruction counts: a fact that carries a caveat
   ("Peak rating is 1400 … do not guess at where he stands now") stays a
   fact, and is still shown whole wherever its section is. */
const GUARDRAIL_FACET = /\b(do not say|boundaries|what does not change)\b/i;
const GUARDRAIL_OPENING =
  /^(do not|don't|never|avoid|keep the public explanation|answer at the level|frame it|use the terms|explain it as|if asked|say that|treat (this|that|it|these)|the detailed case-study section|this is a career-wide inventory|everything in this section|these are the only)/i;

function isGuardrail(text: string, facet: string | null) {
  if (facet && GUARDRAIL_FACET.test(facet)) return true;
  return GUARDRAIL_OPENING.test(text);
}

type Item = {
  text: string;
  facet: string | null;
  /* bullet items keep their nested children; short ones may be merged */
  kind: "bullet" | "paragraph" | "keyvalue";
  children: string[];
};

const LABEL_LINE = /^[^-\s].{0,90}:$/;
const KEY_VALUE_LINE = /^([A-Z][A-Za-z ]{1,24}):\s+(\S.{0,140})$/;
const BULLET_LINE = /^(\s*)-\s+(.*)$/;

function isShortListItem(item: Item) {
  if (item.kind !== "bullet" || item.children.length > 0) return false;
  const words = item.text.split(/\s+/).filter(Boolean).length;
  return words <= 6 && !/[.!?]\s|[.!?]$/.test(item.text);
}

function parseSectionItems(lines: readonly string[]): Item[] {
  const items: Item[] = [];
  let facet: string | null = null;
  let paragraph: string[] = [];
  let bullet: Item | null = null;

  const flushParagraph = () => {
    if (paragraph.length) {
      items.push({ text: collapseWhitespace(paragraph.join(" ")), facet, kind: "paragraph", children: [] });
      paragraph = [];
    }
  };
  const flushBullet = () => {
    if (bullet) {
      bullet.text = collapseWhitespace(bullet.text);
      bullet.children = bullet.children.map(collapseWhitespace);
      items.push(bullet);
      bullet = null;
    }
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (!line.trim()) {
      flushParagraph();
      flushBullet();
      continue;
    }

    const bulletMatch = BULLET_LINE.exec(line);
    if (bulletMatch) {
      flushParagraph();
      const indent = bulletMatch[1].length;
      const text = bulletMatch[2];
      if (indent >= 2 && bullet) {
        bullet.children.push(text);
      } else {
        flushBullet();
        bullet = { text, facet, kind: "bullet", children: [] };
      }
      continue;
    }

    const indented = /^\s{2,}\S/.test(line);
    if (indented && bullet) {
      if (bullet.children.length) {
        bullet.children[bullet.children.length - 1] += ` ${line.trim()}`;
      } else {
        bullet.text += ` ${line.trim()}`;
      }
      continue;
    }

    flushBullet();
    const trimmed = line.trim();
    if (!paragraph.length && LABEL_LINE.test(trimmed) && !KEY_VALUE_LINE.test(trimmed)) {
      flushParagraph();
      facet = trimmed.slice(0, -1).trim();
      continue;
    }
    if (!paragraph.length && KEY_VALUE_LINE.test(trimmed)) {
      items.push({ text: trimmed, facet: null, kind: "keyvalue", children: [] });
      continue;
    }
    paragraph.push(trimmed);
  }
  flushParagraph();
  flushBullet();
  return items;
}

/* Collapse runs that read as one statement: a block of "Key: value" lines,
   and a facet whose items are all short list entries (technology lists). */
function consolidate(items: readonly Item[]): Item[] {
  const output: Item[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];

    if (item.kind === "keyvalue") {
      const run = [item.text];
      while (items[index + 1]?.kind === "keyvalue") {
        index += 1;
        run.push(items[index].text);
      }
      const text = run.map((part) => part.replace(/[.\s]+$/, "")).join(". ") + ".";
      output.push({ text, facet: item.facet, kind: "keyvalue", children: [] });
      continue;
    }

    if (item.kind === "bullet" && item.facet && isShortListItem(item)) {
      const run = [item];
      while (
        items[index + 1] &&
        items[index + 1].facet === item.facet &&
        isShortListItem(items[index + 1])
      ) {
        index += 1;
        run.push(items[index]);
      }
      const nextSameFacet = items[index + 1]?.facet === item.facet && items[index + 1]?.kind === "bullet";
      if (run.length >= 3 && !nextSameFacet) {
        output.push({
          text: `${run.map((entry) => entry.text.replace(/[.;,\s]+$/, "")).join(", ")}.`,
          facet: item.facet,
          kind: "bullet",
          children: [],
        });
        continue;
      }
      output.push(...run);
      continue;
    }

    output.push(item);
  }
  return output;
}

function itemContent(item: Item) {
  if (!item.children.length) return item.text;
  return [item.text, ...item.children.map((child) => `  - ${child}`)].join("\n");
}

/* Split the notes file into sections. Anything before the first "## " is the
   file's own preamble (instructions about the file), not facts. */
function sections(markdown: string) {
  const result: { title: string; lines: string[] }[] = [];
  let current: { title: string; lines: string[] } | null = null;
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      current = { title: heading[1], lines: [] };
      result.push(current);
      continue;
    }
    if (/^#\s/.test(line)) continue;
    current?.lines.push(line);
  }
  return result;
}

export function parsePublicNotes(markdown: string): SeedResult {
  const entities = new Map<string, SeedEntity & { headingRank: number }>();
  const memories: SeedMemory[] = [];
  const seenHashes = new Set<string>();
  let sortOrder = 0;

  for (const section of sections(markdown)) {
    const shape = sectionShape(section.title);
    const existing = entities.get(shape.key);
    if (!existing) {
      entities.set(shape.key, {
        key: shape.key,
        name: shape.name,
        heading: shape.heading,
        kind: shape.entityKind,
        aliases: SEED_ALIASES[shape.key] ?? [shape.name.toLowerCase()],
        importance: ["identity", "summary"].includes(shape.entityKind) ? 5 : 3,
        sortOrder: (sortOrder += 10),
        headingRank: shape.headingRank,
      });
    } else if (shape.headingRank > existing.headingRank) {
      existing.heading = shape.heading;
      existing.name = shape.name;
      existing.headingRank = shape.headingRank;
    }

    const items = consolidate(parseSectionItems(section.lines));
    items.forEach((item, index) => {
      const content = itemContent(item);
      if (!content.trim()) return;
      const facet = shape.facetPrefix
        ? item.facet
          ? `${shape.facetPrefix}: ${item.facet}`
          : shape.facetPrefix
        : item.facet;
      const guardrail = isGuardrail(item.text, item.facet);
      const contentHash = memoryHash(shape.key, content);
      if (seenHashes.has(contentHash)) return;
      seenHashes.add(contentHash);

      memories.push({
        entityKey: shape.key,
        kind: guardrail ? "guardrail" : shape.memoryKind,
        facet,
        content,
        importance: guardrail
          ? 5
          : shape.entityKind === "identity" || shape.entityKind === "summary"
            ? 5
            : index < 2
              ? 4
              : 3,
        ordinal: shape.ordinalBase + index,
        sourceRef: `public-notes#${shape.key}`,
        contentHash,
      });
    });
  }

  return {
    entities: [...entities.values()].map(({ headingRank: _rank, ...entity }) => entity),
    memories,
  };
}

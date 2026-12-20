import type { MemoryEntity, MemoryRecord, RetrievedMemory } from "./types";
import { estimateTokens, formatDay } from "./text";

/* ───────────────────────────────────────────────────────────
   Memory back into notes the model can read.

   A section ("dossier") renders an entity's live memories in
   their authored order, under the heading the notes have always
   used, so a section rebuilt from memory reads like the curated
   original. Anything learned later (an owner note, a connector
   update) lands inside its section, just above the trailing
   rules, with a date the model can reason about.

   This is what makes a "skill" of knowledge change the moment
   something new is known: the Personal life section is simply
   whatever Personal life memories are live right now.
   ─────────────────────────────────────────────────────────── */

export type DossierDepth = "full" | "brief";

function dateNote(memory: Pick<MemoryRecord, "kind" | "source" | "validFrom" | "validTo" | "createdAt">) {
  if (memory.source === "seed") return "";
  const created = memory.createdAt.slice(0, 10);
  if (memory.kind === "status") {
    const asOf = formatDay(memory.validFrom ?? created);
    return memory.validTo ? ` (as of ${asOf}, until ${formatDay(memory.validTo)})` : ` (as of ${asOf})`;
  }
  if (memory.validFrom && memory.validTo) {
    return ` (${formatDay(memory.validFrom)} to ${formatDay(memory.validTo)})`;
  }
  if (memory.validFrom) return ` (since ${formatDay(memory.validFrom)})`;
  if (memory.validTo) return ` (until ${formatDay(memory.validTo)})`;
  return ` (noted ${formatDay(created)})`;
}

function bullet(memory: MemoryRecord) {
  return `- ${memory.content}${dateNote(memory)}`;
}

function byAuthoredOrder(left: MemoryRecord, right: MemoryRecord) {
  return left.ordinal - right.ordinal || left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

function byTime(left: MemoryRecord, right: MemoryRecord) {
  const leftAt = left.validFrom ?? left.createdAt;
  const rightAt = right.validFrom ?? right.createdAt;
  return leftAt.localeCompare(rightAt) || left.id.localeCompare(right.id);
}

function lines(memories: readonly MemoryRecord[], startFacet: string | null) {
  const output: string[] = [];
  let facet = startFacet;
  for (const memory of memories) {
    if (memory.facet !== facet) {
      if (output.length) output.push("");
      if (memory.facet) output.push(`${memory.facet}:`);
      facet = memory.facet;
    }
    output.push(bullet(memory));
  }
  return output;
}

/* Keep the curated order, put later additions just above the trailing run
   of rules ("Do not say", "Boundaries that still apply"), and keep those
   rules last so they read as covering everything above them. */
export function orderDossier(memories: readonly MemoryRecord[]) {
  const seed = memories.filter((memory) => memory.source === "seed").sort(byAuthoredOrder);
  const later = memories.filter((memory) => memory.source !== "seed");
  let split = seed.length;
  while (split > 0 && seed[split - 1].kind === "guardrail") split -= 1;
  const body = seed.slice(0, split);
  const trailingRules = seed.slice(split);
  const laterRules = later.filter((memory) => memory.kind === "guardrail").sort(byTime);
  const laterFacts = later.filter((memory) => memory.kind !== "guardrail").sort(byTime);
  return [...body, ...laterFacts, ...trailingRules, ...laterRules];
}

export function renderDossier(
  entity: MemoryEntity,
  memories: readonly MemoryRecord[],
  options: { depth?: DossierDepth; maxTokens?: number } = {}
) {
  let selected = orderDossier(
    options.depth === "brief"
      ? memories.filter((memory) => memory.kind === "guardrail" || memory.importance >= 4)
      : memories
  );

  const render = (items: readonly MemoryRecord[]) =>
    [`## ${entity.heading ?? entity.name}`, ...lines(items, null)].join("\n");

  if (options.maxTokens) {
    // Over budget: shed the least important facts first, never the rules.
    while (estimateTokens(render(selected)) > options.maxTokens) {
      const candidates = selected
        .map((memory, index) => ({ memory, index }))
        .filter(({ memory }) => memory.kind !== "guardrail");
      if (!candidates.length) break;
      const weakest = candidates.reduce((worst, current) =>
        current.memory.importance < worst.memory.importance ||
        (current.memory.importance === worst.memory.importance && current.index > worst.index)
          ? current
          : worst
      );
      selected = selected.filter((_, index) => index !== weakest.index);
    }
  }

  return { text: render(selected), memoryIds: selected.map((memory) => memory.id) };
}

function label(entity: MemoryEntity | undefined, facet: string | null) {
  const name = entity?.name ?? "General";
  return facet ? `${name} · ${facet}` : name;
}

/* Search results from outside the routed sections, with the rules of every
   entity they belong to, so a stray Lead Truth Engine fact never arrives
   without its "Do not say" list. */
export function renderExtras(
  retrieved: readonly RetrievedMemory[],
  entities: ReadonlyMap<string, MemoryEntity>,
  rules: readonly MemoryRecord[]
) {
  if (!retrieved.length) return { text: "", memoryIds: [] as string[] };
  const output = [
    "## Also relevant from memory",
    "",
    "These entries matched the question but sit outside the sections above. They are the same kind of data.",
    ...retrieved.map((memory) => {
      const entity = memory.entityKey ? entities.get(memory.entityKey) : undefined;
      const note = dateNote({
        kind: memory.kind,
        source: memory.source,
        validFrom: memory.validFrom,
        validTo: memory.validTo,
        createdAt: memory.createdAt,
      });
      return `- [${label(entity, memory.facet)}] ${memory.content}${note}`;
    }),
  ];
  if (rules.length) {
    output.push("", "Rules that come with those entries:");
    for (const rule of rules) {
      const entity = rule.entityKey ? entities.get(rule.entityKey) : undefined;
      output.push(`- [${entity?.name ?? "General"}] ${rule.content}`);
    }
  }
  return {
    text: output.join("\n"),
    memoryIds: [...retrieved.map((memory) => memory.id), ...rules.map((rule) => rule.id)],
  };
}

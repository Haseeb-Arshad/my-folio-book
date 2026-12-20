import assert from "node:assert/strict";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: ["app/agent/prompt.server.ts"],
  absWorkingDir: process.cwd(),
  bundle: true,
  format: "esm",
  loader: { ".md": "text" },
  platform: "node",
  target: "node22",
  write: false,
});

const source = bundled.outputFiles[0]?.text;
assert.ok(source, "The conversation prompt bundle was empty.");

const promptModule = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

const { buildConversationPrompt, selectConversationTopic } = promptModule;

const message = (content) => [{ role: "user", content }];
const topicCases = [
  ["hi", "small-talk"],
  ["What are you building right now?", "current-work"],
  ["What's Oriexa?", "projects"],
  ["Tell me about Milo.", "projects"],
  ["How is Nexus DNA built?", "projects"],
  ["Show me the 1 ms moment.", "technical-fit"],
  ["What did you do at REMAP AI?", "experience"],
  ["How do you handle JWT security?", "technical-fit"],
  ["How can I reach you?", "contact"],
  ["Where did you study?", "education"],
  ["Tell me about yourself.", "general"],
  ["What music do you listen to?", "personal"],
  ["Do you have any hobbies?", "personal"],
  ["What do you do outside of work?", "personal"],
  ["Do you read much?", "personal"],
  // The weak personal words must lose to a technical sentence, or a question
  // about the parts platform would be answered with only the hobby notes.
  ["How does the parts database read millions of records?", "technical-fit"],
  // A named project must beat the contact keywords, or the turn arrives with
  // only the contact block and the project gets invented from its name.
  ["Tell me about Oriexa and how I can reach you.", "projects"],
  ["Where did you work before Summon, and how do I email you?", "experience"],
  ["Do you play chess?", "personal"],
  ["What's your chess.com rating?", "personal"],
  ["What's your favourite book?", "personal"],
  ["Have you read the Rosie Project?", "personal"],
];

for (const [question, expectedTopic] of topicCases) {
  assert.equal(
    selectConversationTopic(message(question)).topic,
    expectedTopic,
    `Expected “${question}” to select ${expectedTopic}.`
  );
}

assert.equal(
  selectConversationTopic([
    { role: "user", content: "What are you building right now?" },
    { role: "assistant", content: "A short answer." },
    { role: "user", content: "Tell me more." },
  ]).topic,
  "current-work",
  "A short follow-up should retain the recent subject."
);

const hardest = "What is the hardest engineering problem you've worked through?";
for (const question of [hardest, "How do you balance reads and writes?", "What was hardest to scale?"]) {
  const prompt = buildConversationPrompt(message(question));
  assert.match(prompt, /Summon Electronics parts search/);
  assert.match(prompt, /share one in-flight supplier fetch/);
  assert.doesNotMatch(prompt, /## Personal life/);
}
const thread = (...questions) => questions.flatMap(message);
assert.match(buildConversationPrompt(thread(hardest, "How?", "What was the trade-off?")), /older stock figure/);
assert.doesNotMatch(buildConversationPrompt(thread("Do you play chess?", hardest)), /## Personal life/);
assert.doesNotMatch(buildConversationPrompt(thread(hardest, "What was hardest about Oriexa?")), /Summon Electronics parts search/);
assert.match(buildConversationPrompt(message("Which project best shows your systems thinking?")), /different anonymous website IDs/);
const dashboard = message("How did the Lead Truth Engine dashboard get down to 91 ms?");
assert.match(buildConversationPrompt(dashboard), /## Case study: Lead Truth Engine/);
assert.match(buildConversationPrompt(dashboard, [], { memory: { notes: "Earlier snapshot" } }), /covering index/);

assert.doesNotMatch(buildConversationPrompt(message("What was hardest about authentication?")), /Summon Electronics parts search/);
assert.doesNotMatch(buildConversationPrompt(message("How does your Oriexa agent work?")), /illustrative question a salesperson/);
assert.match(buildConversationPrompt(message("How does your local agent help sales at Summon?")), /illustrative question a salesperson/);
assert.match(buildConversationPrompt(thread("Tell me about Lead Truth Engine", "What's your favourite book?")), /sneaks up on you/);

const overview = buildConversationPrompt(message("What are your main projects?"));
assert.match(overview, /# Projects skill/);
assert.match(overview, /## Project: Incillum/);
assert.match(overview, /## Project: TaskHive/);
assert.match(overview, /## Project: Lead Truth Engine/);
assert.match(overview, /Leave out query timings/);

const currentPrompt = buildConversationPrompt(message("What are you building right now?"));
assert.match(currentPrompt, /# Current work skill/);
assert.match(currentPrompt, /# Bounded autonomy and connections/);
assert.match(currentPrompt, /Messages bridge/);
assert.match(currentPrompt, /Do not use em dashes or en dashes/);
assert.match(currentPrompt, /## Work: Summon Electronics/);
assert.doesNotMatch(currentPrompt, /## Work: REMAP AI/);

const projectPrompt = buildConversationPrompt(message("What's Oriexa?"));
assert.match(projectPrompt, /## Project: Oriexa/);
assert.doesNotMatch(projectPrompt, /## Project: Sayings/);

for (const [name, marker] of [
  ["Incillum", "Project: Incillum"],
  ["Lead Truth Engine", "Project: Lead Truth Engine"],
  ["TaskHive", "Project: TaskHive"],
  ["Sayings", "Project: Sayings"],
  ["CodingCam", "Project: CodingCam"],
  ["Gideon", "Project: Gideon"],
  ["Harsukh Residences", "Project: Harsukh Residences"],
  ["Milo", "Project: Milo"],
  ["TraceCLI", "Project: TraceCLI"],
  ["WikiAsterisk", "Project: WikiAsterisk"],
  ["Coffee Club", "Project: Coffee Club"],
]) {
  const projectNotes = buildConversationPrompt(message(`Tell me about ${name}.`));
  assert.match(projectNotes, new RegExp(`## ${marker}`));
}

const miloPrompt = buildConversationPrompt(message("Tell me about Milo."));
assert.match(miloPrompt, /## Project: Milo/);
assert.match(miloPrompt, /approval/i);
assert.doesNotMatch(miloPrompt, /## Project: Oriexa/);

const nexusPrompt = buildConversationPrompt(message("How is Nexus DNA built?"));
assert.match(nexusPrompt, /## Project: Nexus DNA Architecture/);
assert.match(nexusPrompt, /DGX Spark/);
assert.match(nexusPrompt, /Qwen3\.6/);
assert.match(nexusPrompt, /five-level scale/i);

const incillumPrompt = buildConversationPrompt(
  message("What can you tell me about Incillum's internals?")
);
assert.match(incillumPrompt, /## Project: Incillum/);
assert.match(incillumPrompt, /I can't tell you more about that/);
assert.doesNotMatch(incillumPrompt, /Finance operations AI coworker/);

const contactPrompt = buildConversationPrompt(message("How can I reach you?"));
assert.match(contactPrompt, /# Contact skill/);
assert.match(contactPrompt, /Haseebarshad992@gmail\.com/);
assert.doesNotMatch(contactPrompt, /## Technical toolbox/);

// The compound question must carry both the project notes and the contact
// details, so neither half of the answer has to be improvised.
const compoundPrompt = buildConversationPrompt(
  message("Tell me about Oriexa and how I can reach you.")
);
assert.match(compoundPrompt, /## Project: Oriexa/);
assert.match(compoundPrompt, /Haseebarshad992@gmail\.com/);

const chronologyPrompt = buildConversationPrompt(message("Where did you work before Summon?"));
assert.match(chronologyPrompt, /## Work: Summon Electronics/);
assert.match(chronologyPrompt, /## Work: REMAP AI/);

const personalPrompt = buildConversationPrompt(message("What music do you listen to?"));
assert.match(personalPrompt, /# Personal skill/);
assert.match(personalPrompt, /## Personal life/);
assert.match(personalPrompt, /Haseeb listens to modern classical music/);
assert.match(personalPrompt, /vibe-codes small experiments/);
// A music question should not drag the whole employment history into context.
assert.doesNotMatch(personalPrompt, /## Work: Summon Electronics/);

const chessPrompt = buildConversationPrompt(message("Do you play chess?"));
assert.match(chessPrompt, /chess\.com/);
assert.match(chessPrompt, /Peak rating is 1400/);
assert.doesNotMatch(chessPrompt, /## Work: Summon Electronics/);

const bookPrompt = buildConversationPrompt(message("What's your favourite book?"));
assert.match(bookPrompt, /The Rosie Project/);

// Live notes are absent unless the caller supplies them.
assert.doesNotMatch(personalPrompt, /# Live notes supplied for this turn/);

const livePrompt = buildConversationPrompt(message("What are you reading?"), [
  { label: "Currently reading", value: "Designing Data-Intensive Applications" },
  { label: "  Spaced  label ", value: "  collapsed   whitespace  " },
  { label: "Too long", value: "x".repeat(241) },
  { label: "", value: "dropped for having no label" },
]);
assert.match(livePrompt, /# Live notes supplied for this turn/);
assert.match(livePrompt, /- Currently reading: Designing Data-Intensive Applications/);
assert.match(livePrompt, /- Spaced label: collapsed whitespace/);
assert.doesNotMatch(livePrompt, /x{241}/, "An over-length live note should be dropped.");
assert.doesNotMatch(livePrompt, /dropped for having no label/);

// Goblin mode is opt-in and must not leak into a default turn.
const plainPrompt = buildConversationPrompt(message("What do you do?"));
assert.doesNotMatch(plainPrompt, /# Goblin mode/);
assert.doesNotMatch(plainPrompt, /Voice override active for this turn/);

const goblinPrompt = buildConversationPrompt(message("What do you do?"), [], {
  goblin: true,
});
assert.match(goblinPrompt, /Voice override active for this turn/);
assert.match(goblinPrompt, /# Goblin mode/);
// The costume must not strip the grounding.
assert.match(goblinPrompt, /supplied public notes are the only authority/);
assert.match(goblinPrompt, /Do not use em dashes or en dashes/);
assert.match(goblinPrompt, /## Snapshot/);

console.log('Verified conversation routing and prompt checks, including all featured project note sections.');

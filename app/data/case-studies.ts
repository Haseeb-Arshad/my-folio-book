/* ───────────────────────────────────────────────────────────
   Long-form case studies.

   A case study is attached to an experience entry by `org`, so
   the Work page can render a link inside the right job card,
   and to a project by `slug` so the project card can point at
   the same page.

   The body is structured rather than markdown on purpose: the
   site has no markdown renderer, and the blocks below are the
   only shapes these pages need. Adding a parser to support
   shapes nothing uses would be the more expensive choice.

   Disclosure rule for everything in this file: describe the
   problem, the reasoning, and the measured result. Do not
   publish the inside of the system. No source counts, schema
   counts, route counts, or test counts. No table, column, or
   internal surface names. No code from the employer's
   repository. No tuning values. No dates, months, or durations
   of any kind: not a period, not a "built over N months," not a
   date on a measurement. If a reader could reconstruct a
   calendar or a repository from this page, cut the sentence.
   ─────────────────────────────────────────────────────────── */

/** Inline text supports `code` spans and **bold**. Nothing else. */
export type Block =
  | { kind: "p"; text: string }
  | { kind: "h"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "deflist"; items: { term: string; detail: string }[] }
  | { kind: "figure"; src: string; alt: string; caption: string }
  | {
      kind: "metrics";
      rows: { label: string; before?: string; after: string; basis: string }[];
    }
  | { kind: "callout"; title: string; text: string };

export type CaseStudySection = {
  id: string;
  title: string;
  /* `deep` gets the wider, emphasised treatment: this is the section
     a reader should be able to find in ten seconds. */
  emphasis?: "deep";
  blocks: Block[];
};

export type CaseStudy = {
  slug: string;
  title: string;
  /* one line, the words a stranger would use */
  summary: string;
  org: string;
  role: string;
  team: string;
  stack: string[];
  scope: string;
  /* 150-word standalone version, used on cards and by the agent */
  excerpt: string;
  sections: CaseStudySection[];
  provenance: string;
};

export const caseStudies: CaseStudy[] = [
  {
    slug: "lead-truth-engine",
    title: "Lead Truth Engine",
    summary:
      "The go-to-market system I built at Summon Electronics: buyer activity from the website, Apollo, HeyReach, calls and RFQs, matched to one real person, scored for intent, and turned into who sales should call next.",
    org: "Summon Electronics",
    role: "Founding full-stack and principal engineer",
    team: "Sole engineer. Architecture through delivery: the engine, the website tracking, the Apollo, HeyReach and Zoho CRM integrations, the sales alerts, and the sales dashboard it feeds.",
    stack: [
      "NestJS",
      "TypeScript",
      "PostgreSQL",
      "MySQL",
      "Redis",
      "BullMQ",
      "Apollo",
      "HeyReach",
      "Zoho CRM",
    ],
    scope:
      "I designed and built it end to end: website event tracking and tag-manager setup, tracked links, the ingestion queue, identity resolution, the scoring model, campaign attribution, two-way sync with Apollo and HeyReach, the promotion gate and safety switch in front of the CRM, real-time alerts to the sales channel, the cross-database identity journal, and the composition layer behind the sales dashboard.",
    excerpt:
      "At Summon Electronics, the signal that told a salesperson whether an RFQ was worth a day of work was spread across the website, Apollo, HeyReach and the CRM, and one buyer showed up in each as a different stranger. I built the Lead Truth Engine to fix that. Every event lands on a queue that will not count it twice, is matched to one real person under locks taken in a fixed order, and is added to a timeline nobody can overwrite. A score is rebuilt from that timeline. It fades with time, and it ignores outreach entirely, so sending more messages cannot fake interest. Replies and accepts flow back from HeyReach, every campaign is attributed, and sellers get alerts that count visits instead of repeating them. A safety switch and a promotion gate stand between the score and any real customer. Measured in production: a join taken from 17.6 s to 294 ms, and a dashboard read from 1,092 ms to 91 ms.",

    sections: [
      {
        id: "problem",
        title: "The problem",
        blocks: [
          {
            kind: "p",
            text: "Summon Electronics sells electronic components. A salesperson gets a request for quote (an RFQ: a buyer asking for a price on specific parts) and has to decide whether it is worth a day of work. Working one lead took two to three days, sometimes a week.",
          },
          {
            kind: "p",
            text: "The answer to \"is this buyer serious?\" already existed, spread across four tools that did not know about each other: the website, Apollo for email outreach, HeyReach for LinkedIn outreach, and the CRM. Each tool had its own idea of who a person was, so one buyer arrived as four unrelated prospects.",
          },
          {
            kind: "p",
            text: "So intent was invisible. A buyer who clicked a tracked link, searched three part numbers, checked stock and abandoned a checkout looked the same as one who opened a single email. Nothing joined those events to a person, nothing ranked them, and nobody could say which campaign produced a lead.",
          },
        ],
      },

      {
        id: "what-sales-gets",
        title: "What the sales team gets now",
        blocks: [
          {
            kind: "p",
            text: "Before the engineering, here is what changed for the people using it. Each of these is a piece of the system I built.",
          },
          {
            kind: "deflist",
            items: [
              {
                term: "One person, one timeline",
                detail:
                  "Website visits, email clicks, LinkedIn replies, calls and RFQs for the same buyer land on one record, in order, with the campaign that produced each one.",
              },
              {
                term: "A score that means interest",
                detail:
                  "Each buyer gets an intent score with a temperature (cold, warm, hot). It rises on research and buying signals, fades when they go quiet, and ignores how many messages we sent them.",
              },
              {
                term: "Alerts worth reading",
                detail:
                  "When a lead clicks through from Apollo or HeyReach, or crosses into hot, the sales channel gets one alert saying who it is, which visit this is, what they did last time, and how late the alert is.",
              },
              {
                term: "A CRM record with context",
                detail:
                  "A lead that passes the promotion gate is created in Zoho CRM with its score, temperature, reason and recent activity on the record, after a search that makes sure an account executive's existing record is never duplicated.",
              },
              {
                term: "Do-not-work flags that hold",
                detail:
                  "Once a lead is claimed or suppressed on a channel, that is recorded on our side whether or not the provider's API call succeeded, so nobody works the same buyer twice.",
              },
              {
                term: "A dashboard that tells the truth",
                detail:
                  "The sales dashboard names any data source that failed instead of quietly showing zero, so \"no activity\" and \"we could not check\" never look the same.",
              },
            ],
          },
        ],
      },

      {
        id: "constraints",
        title: "Constraints",
        blocks: [
          {
            kind: "deflist",
            items: [
              {
                term: "Inherited identifiers",
                detail:
                  "Four tools, four ideas of a person (email, phone, LinkedIn ID, anonymous website ID), none of them mine to change.",
              },
              {
                term: "Two databases, no shared transaction",
                detail:
                  "The canonical identity lives in PostgreSQL. The commercial records that point at it live in MySQL. Nothing that touches both can be all-or-nothing.",
              },
              {
                term: "Shared capacity",
                detail:
                  "The service runs beside the rest of the platform. A heavy query here is everyone's slowdown, and memory runs out before CPU does.",
              },
              {
                term: "Actions reach real people",
                detail:
                  "The engine can send through Apollo and HeyReach and write to the CRM. A bug is not a broken page, it is a message to a customer.",
              },
            ],
          },
        ],
      },

      {
        id: "built",
        title: "How it fits together",
        blocks: [
          {
            kind: "figure",
            src: "/case-studies/lead-truth-engine/01-pipeline.svg",
            alt: "Diagram of the event pipeline, from five activity sources, including Apollo and HeyReach, through an ingest step and a queue into a worker that resolves identity under database locks, then into a score and two gates before anything reaches the CRM or an outreach provider.",
            caption:
              "Identity is resolved before the event is scored, so a score always belongs to a person rather than to an email address.",
          },
          {
            kind: "p",
            text: "The engine is a NestJS service on PostgreSQL, with Redis and BullMQ for the queues. It has five layers, and I built each one.",
          },
          { kind: "h", text: "1. Capture" },
          {
            kind: "p",
            text: "Website events come from tracking I set up through the tag manager: page views, part searches, stock checks, cart adds, checkout starts and RFQ forms. Outreach links carry tracking so a landing can be tied back to the campaign and person it was sent to. Apollo and HeyReach send their activity by webhook, call outcomes are recorded by the sales team, and HeyReach is also polled on a schedule so a missed webhook is caught later rather than lost.",
          },
          {
            kind: "p",
            text: "Every source has its own API key, and each key is bound to the sources it is allowed to claim. A key that sends another source's events is rejected and logged, so one integration cannot pose as another.",
          },
          { kind: "h", text: "2. Ingest" },
          {
            kind: "p",
            text: "The ingest endpoint does one thing: put the event on a queue and answer \"accepted\". If the queue cannot take it quickly, the endpoint says \"try again\" instead of hanging, so a slow Redis never turns into a pile of stuck requests on the website.",
          },
          {
            kind: "p",
            text: "Each job gets an ID built from the site, the source and the source's own event ID, so a provider that resends the same event, or a poller that re-reads the same campaign, produces the same ID and is skipped. A unique constraint in the database is the final guard. Failed jobs are retried with growing gaps, kept rather than thrown away, and watched on a schedule. Worker concurrency is sized against the database connection pool, after long batches lost their queue locks and were reported as stalled.",
          },
          { kind: "h", text: "3. Resolve" },
          {
            kind: "p",
            text: "A worker reads every identifier out of the event, flags internal and test traffic (staff, company domains, dummy data) so it can never be promoted, and matches the event to one canonical person. This is the hardest correctness problem in the system, and it has its own section below.",
          },
          { kind: "h", text: "4. Score" },
          {
            kind: "p",
            text: "The event is added to a timeline that is only ever appended to, and the score is rebuilt from that timeline. The scoring rules have their own section below.",
          },
          { kind: "h", text: "5. Act" },
          {
            kind: "p",
            text: "When a buyer's temperature changes, the engine emits a signal. Listeners turn it into a sales alert, a promotion decision, or a CRM write, and every attempted action is logged with its retry state. Two gates stand in front of all of it, described in \"Guardrails\" below.",
          },
        ],
      },

      {
        id: "hard-part",
        title: "The hard part: one buyer, one record",
        emphasis: "deep",
        blocks: [
          {
            kind: "p",
            text: "Matching identity on every event, rather than in a nightly batch, is what makes the system safe to automate: an alert or a CRM write always refers to a settled person. It is also the hardest problem in it, because two events about the same buyer can arrive in the same instant and must still end as one record.",
          },
          {
            kind: "p",
            text: "The obvious version sorts the identifiers and locks the first one. It is wrong only when two events run at once. They can share an email address and differ on their anonymous website ID, so they take different locks, run side by side, and each create a new person. Nothing raises an error. The duplicate shows up later as a split score and two salespeople claiming the same buyer.",
          },
          {
            kind: "figure",
            src: "/case-studies/lead-truth-engine/02-identity-race.svg",
            alt: "Side-by-side comparison. On the left, two events arriving at once that share an email address but have different anonymous IDs take different locks and create two records for one buyer. On the right, taking a lock for every identifier in a fixed order makes the second event wait, producing one record.",
            caption:
              "Sorting the identifiers and locking the first one looks correct and is not.",
          },
          {
            kind: "p",
            text: "The fix is to lock every identifier, which brings a new risk: deadlock. Two transactions taking overlapping sets of locks in different orders can wait on each other forever. A single global order prevents that. Each identifier is turned into a number, duplicates are removed, the numbers are sorted, and the locks (PostgreSQL advisory locks, released when the transaction ends) are taken in that order, so every event approaches an overlapping set from the same direction. The number of identifiers one person can collect is capped, so a bad record cannot grow without limit.",
          },
          {
            kind: "p",
            text: "When two records turn out to be the same person, they are merged, not deleted. The older record survives, the merge is written to a history, and an operator can reverse it, which is itself recorded and rebuilds the score. Operators can also merge two records by hand into a survivor they choose.",
          },
          {
            kind: "p",
            text: "Then the decision has to cross from PostgreSQL to the MySQL side, with no transaction spanning the two, so a merge there cannot be all-or-nothing. I made it durable instead: a journal, applied transactionally on the far side, that records the previous value of every row it rewrites. Applying it twice changes nothing, a run that dies picks up where it stopped, and an undo restores exactly what was there rather than guessing. That is the only reason automatic merging is defensible.",
          },
        ],
      },

      {
        id: "scoring",
        title: "A score a campaign cannot game",
        blocks: [
          {
            kind: "p",
            text: "Before scoring, every event is sorted into a kind: browsing, research (searching for parts, checking stock), commercial (checkout, RFQs, quote requests), engagement (replies), outcomes from calls, and cooling signals. Light signals carry little weight. Commercial signals carry a lot.",
          },
          {
            kind: "p",
            text: "What scores zero is the part I would defend hardest: sending a message, requesting a LinkedIn connection, having one accepted. All of it is recorded for attribution. None of it moves the score, because otherwise a campaign manufactures intent just by sending more.",
          },
          {
            kind: "list",
            items: [
              "**It fades.** Scores decay over time after a grace period, down to a floor, so an old burst of interest cools without being forgotten.",
              "**Repetition earns less.** The tenth page view counts for less than the first, so a buyer who refreshes a page is not mistaken for a buyer who is shopping.",
              "**Counted exactly once.** Scoring an event and recording that it was scored happen in the same transaction. If the score write fails, the event is not marked as done, so it can be scored again rather than lost.",
              "**Per site and overall.** Scores are kept for each storefront and for the person as a whole.",
              "**Rebuildable.** Each score is stamped with the version of the rules that produced it. When the rules change, out-of-date scores can be found and rebuilt from the timeline, with hot and warm buyers rebuilt first because those are the ones sales is looking at.",
            ],
          },
          {
            kind: "p",
            text: "I chose this over the CRM's built-in lead scoring, which could not see website behaviour, provider signals such as email reads and replies, or the conversation around them.",
          },
        ],
      },

      {
        id: "outreach-loop",
        title: "Closing the loop with Apollo and HeyReach",
        blocks: [
          {
            kind: "p",
            text: "Outreach tools are good at sending and bad at telling you what happened next. Connection accepts and replies on LinkedIn were never reaching the engine, so a buyer who replied looked as cold as one who ignored us.",
          },
          {
            kind: "list",
            items: [
              "**Replies and accepts come home.** A HeyReach sync reads campaign status and feeds every change through the same pipeline as a website event: queue, identity, score, signals. Each status change gets an ID built from the campaign, the profile and the status, so a full re-scan can run any time without a cursor and without counting anything twice.",
              "**Every campaign is attributed.** Campaigns register themselves as the sync meets them, and channels with no automatic discovery (Apollo sequences, caller lists) can be registered by hand. Names and owners that a person has curated are never overwritten by a sync, and a bookkeeping failure never breaks a sync.",
              "**Only our leads count.** A provider record joins the engine only through our own storefront domains or markers the engine added when it created that lead. A matching name or company on LinkedIn is never enough.",
              "**Suppression that holds.** When a lead is promoted, a per-channel do-not-work record is written on our side unconditionally, so the caller queue respects it even when the provider's own suppression call failed. An account executive can deliberately re-enable a channel, and that override is logged.",
              "**No duplicate CRM records.** Before creating a lead in Zoho CRM, the engine searches leads, contacts and accounts by email and company domain. If that search is inconclusive it stops rather than creating, because a duplicate on top of an account executive's record is worse than a delay.",
            ],
          },
        ],
      },

      {
        id: "alerts",
        title: "Alerts a sales team trusts",
        blocks: [
          {
            kind: "p",
            text: "The first version sent one alert per tracked-link hit, and the sales channel complained about duplicates. They were right. Looking at real traffic, one lead produced two hits three milliseconds apart (a link prefetch, then the real page), and several produced a second hit a minute or so later from the back button. Apollo was worse: one contact produced three clicks inside five seconds, which is a mail scanner checking the link, not three decisions.",
          },
          {
            kind: "figure",
            src: "/case-studies/lead-truth-engine/04-visit-alerts.svg",
            alt: "Illustration with no real data. Four page loads from one tracked link become two alerts: a prefetch and a back-navigation inside the same visit are recorded but not announced, and a landing the next day becomes a second-visit alert stating the previous visit, the history, and the alert's own delay. Three email clicks inside five seconds from a mail scanner become one alert.",
            caption:
              "Every hit is kept as evidence. Only a new visit is worth interrupting a person for.",
          },
          {
            kind: "p",
            text: "Now hits inside one session window are grouped into a visit. Each alert says which visit it is, when the previous one was, how many visits and page loads this lead has made, and, when delivery ran late, how late. That last line mattered: alerts were sometimes minutes behind the visit, which made correctly ordered visits look out of order.",
          },
          {
            kind: "p",
            text: "Two alerts for the same lead can be processed at once, so alert jobs are serialised per lead, which lets the \"is this the same visit?\" check see its sibling instead of racing past it. Hot-lead alerts use a check-and-claim under a lock, so two scoring workers can never both announce the same buyer turning hot. If the profile data for an alert is not ready yet, the alert falls back to exact identity matches and is still sent; it never guesses from a name.",
          },
        ],
      },

      {
        id: "guardrails",
        title: "Guardrails before anything reaches a buyer",
        blocks: [
          {
            kind: "deflist",
            items: [
              {
                term: "Safety switch",
                detail:
                  "One switch, on by default and checked by every service that can contact someone. While it is on, only allow-listed test addresses ever reach Apollo, HeyReach or the CRM. It replaced a scattered \"is this a test user?\" check in each service.",
              },
              {
                term: "Promotion gate",
                detail:
                  "Before a lead goes to the CRM, the gate checks the rules, suppression on every channel, duplicates, and internal traffic, which never promotes. It can send a decision to a human review queue instead, and review items left waiting too long raise their own alert.",
              },
              {
                term: "Replayable decisions",
                detail:
                  "Any past promotion decision can be replayed against today's rules to see what would happen now, which makes a rule change something you can check before trusting.",
              },
              {
                term: "Readiness",
                detail:
                  "Promotion reports itself as parked, ready or active, and lists what is missing. It has written to the CRM and works, and it is deliberately held behind limits set on purpose.",
              },
              {
                term: "Privacy",
                detail:
                  "Destination URLs were removed from stored click alerts after the fact, and test and staff traffic is classified at the door rather than filtered later.",
              },
            ],
          },
        ],
      },

      {
        id: "performance",
        title: "Performance, measured in production",
        blocks: [
          { kind: "h", text: "A conversion that quietly switched off an index" },
          {
            kind: "p",
            text: "The join that ties a tracked link to the activity it produced was the slowest read in the platform, and the join itself was not the cause. Its key columns had been created with two different collations (the rules a database uses to compare text), so comparing them directly is rejected, and the original code wrapped both sides in a conversion to make it legal.",
          },
          {
            kind: "p",
            text: "That conversion also means the database cannot use an index on those columns. So it ignored the unique index and scanned the whole link table on every read. The query returned the right answer the entire time, and nothing in the code hinted at a full scan.",
          },
          {
            kind: "p",
            text: "Making the collations match made the conversions unnecessary, and removing them turned the join back into a unique-index lookup returning one row: 17.6 seconds to 294 milliseconds. The conversion stays on the columns the query returns, which still differ and which a union needs to agree on. Those take no part in choosing an index, so there it costs nothing.",
          },

          { kind: "h", text: "A decision moved from read time to write time" },
          {
            kind: "p",
            text: "A dashboard read decided whether imported provider activity qualified by searching each event's full stored provider reply, row by row. I moved that decision to when the activity is written, stored the answer, and added an index carrying everything the query needs. It went from 1,092 ms to 91 ms and no longer touches the stored replies at all.",
          },
          {
            kind: "figure",
            src: "/case-studies/lead-truth-engine/03-query.svg",
            alt: "Before and after comparison of a dashboard read. Before, the qualification decision was made at read time by searching the raw stored provider reply, costing 1,092 milliseconds. After, the decision is stored when the activity is written and the read is served entirely from an index, at 91 milliseconds.",
            caption:
              "The number that changed my mind was not the 1,092 ms. It was that the check excluded none of the rows it examined.",
          },

          { kind: "h", text: "A cache with two states that needed three" },
          {
            kind: "p",
            text: "The dashboard serves a cached answer and refreshes it in the background, which is right for an expensive read. That pattern knows \"fresh\" and \"stale\". It also needed \"failing\". Without it, a refresh that could never finish was restarted by the very next request, and a dashboard that polls turned that into a permanent retry storm.",
          },
          {
            kind: "callout",
            title: "71%",
            text: "Sampling the shared database once a second over a few minutes, one doomed query was running in 71% of the samples while finishing only a handful of times. Failed refreshes now back off, so a query that cannot complete is limited in what it can cost. Dashboard refreshes also share a process-wide budget, and durable event and scoring work never waits behind them.",
          },
        ],
      },

      {
        id: "results",
        title: "Results",
        blocks: [
          {
            kind: "metrics",
            rows: [
              {
                label: "Tracked-link to activity join",
                before: "17,609 ms, full scan and hash join",
                after: "294 ms, unique-index lookup",
                basis: "measured in production",
              },
              {
                label: "Dashboard read",
                before: "1,092 ms",
                after: "91 ms",
                basis: "measured in production",
              },
              {
                label: "Doomed query holding the shared database",
                before: "71% of one-second samples",
                after: "bounded by backoff",
                basis: "measured in production",
              },
              {
                label: "Sales dashboard when every source is down",
                after: "answers in 15 ms, names each failed source",
                basis: "measured against a local preview",
              },
              {
                label: "Time to work one lead",
                before: "2 to 3 days, sometimes a week",
                after: "a few hours when a lead flows through",
                basis: "reported, not independently verified",
              },
            ],
          },
          {
            kind: "p",
            text: "The less measurable change is what sales can now see while working a lead: how long the buyer spent on the site, which sent links they opened, what they did after landing, and which campaign brought them in. None of that existed before.",
          },
        ],
      },

      {
        id: "demonstrates",
        title: "What this demonstrates",
        blocks: [
          {
            kind: "deflist",
            items: [
              {
                term: "GTM engineering",
                detail:
                  "Tracking, outreach tools, a CRM and a sales channel wired into one system with attribution, suppression and alerts that a sales team actually works from.",
              },
              {
                term: "Concurrency correctness",
                detail:
                  "A lock race that exists only when two events arrive together, closed with a global lock order that makes taking many locks deadlock-safe.",
              },
              {
                term: "Consistency without a shared transaction",
                detail:
                  "A durable, resumable journal carrying identity decisions between two databases, reversible because it records the previous value of every row.",
              },
              {
                term: "Performance from reading query plans",
                detail:
                  "A collation mismatch that silently disabled a unique index, and a check that cost a second and excluded nothing. Both found by profiling production, both confirmed by measuring again.",
              },
              {
                term: "Judgment about automation that reaches customers",
                detail:
                  "A safety switch that is on by default, a human review queue, replayable decisions, merges that can be undone, and alerts tuned on real complaints.",
              },
            ],
          },
        ],
      },

      {
        id: "notes",
        title: "Notes on this write-up",
        blocks: [
          {
            kind: "list",
            items: [
              "No code, schema, table names, scoring weights or tuning values are published. The scoring rules are described by their shape, not their numbers.",
              "The diagrams are mine. No real buyer, contact, company, or business figure appears in any of them; the alert example is illustrative.",
              "Numbers labelled measured were taken against the live system and confirmed by measuring again after the change. The one labelled reported was never instrumented.",
            ],
          },
        ],
      },
    ],

    provenance:
      "Every claim on this page traces to the service's code and commit history, a clearance record, an evidence ledger, a metrics file and an interview, all kept privately with the project.",
  },
];

export function caseStudyBySlug(slug: string): CaseStudy | undefined {
  return caseStudies.find((study) => study.slug === slug);
}

export function caseStudiesForOrg(org: string): CaseStudy[] {
  return caseStudies.filter((study) => study.org === org);
}

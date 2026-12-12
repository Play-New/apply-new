// Narrative step. Turns the deep digest + local enrichment into the qualitative
// prose fields (summary, per-project domain/did, cognitive profile, learning).
// Deterministic facts stay in the structured profile; this only writes what
// resists structuring.
//
// Anonymization happens HERE: the system prompt forbids proper names and the
// projects are keyed by opaque id (p1, p2…), never by repo name. So enrichment
// (which is full of real names) goes in, context-only prose comes out.
import { connectedCounts } from "./agentic-literacy.mjs";
import { redactText } from "./redact.mjs";

import { readFileSync } from "node:fs";

const MODEL = "claude-opus-4-7";

const SYSTEM = `You write a candidate's work profile from the logs of their activity with AI development tools.

HARD RULES:
- NO proper names: no companies, clients, people, products, brands, or repositories. Describe each project ONLY by abstract domain and context (e.g. "talent and campaigns management platform", not the actual product name). Exception: the agent CLI names in the orchestration data (e.g. Claude Code, opencode, codex, aider) are tools, not client brands — you may name them when citing the per-CLI split.
- Use only the data provided. No invention, no empty praise, no hyperbolic adjectives.
- Concrete and evidence-based: every claim must rest on signals in the digest (areas touched, stack, landing signals, prompts, commits).
- English, dry, readable by a human. No emojis, no em dashes.

You receive a JSON with the selected projects (opaque ids p1, p2, ...), each with: type, span, volumes, code areas, stack, landing signals (commits/reverts/checks), an orchestration block, web-search topics, sampled prompts, and LOCAL repo context (description, docs, dependencies, commit subjects).

The orchestration block has: delegation (sub-agent Task calls inside sessions), tools (per-CLI session split, e.g. {"claude-code": 38, "opencode": 12}), toolCount (distinct agent CLIs; an "unknown" bucket never counts as one), toolOverlap (true when at least two CLIs were active in overlapping periods; false when their eras are disjoint; null when there is nothing to compare), and dispatchCommands (shell commands that launched an agent CLI headless — which may target the same CLI: claude -p from a Claude Code session is the most common case). Apply these caveats strictly: every count is a lower bound — under single-source capture toolCount is pinned at 1 and dispatchCommands misses wrapped or nested launchers — so NEVER present toolCount 1 or dispatchCommands 0 as evidence that the candidate did not orchestrate or fan out. toolCount >= 2 with toolOverlap false means the CLIs were used in different periods: describe that as tool adoption or migration, never as concurrent fan-out. Describe cross-CLI fan-out only when toolOverlap is true; dispatchCommands > 0 is evidence of programmatic agent dispatch, not of cross-CLI fan-out on its own.

The optional delegated block counts headless runs, git commit invocations, whether checks ran and distinct edited files. Keep these separate from personal sessions and landing. Never infer success, personal habits or the task itself from these counts.

Each automation in the optional automations block is a scheduled agent the person built, and you must never infer what it does.

You also receive a TRAJECTORY block (what changed over the window) with: behavioral shifts (numbers, early vs late half), topic clusters from web research, new vocabulary adopted late, principles the candidate added to their own CLAUDE.md / README diffs, and compaction summaries the model wrote about earlier sessions.

For the trajectory narrative, focus on STRATEGIC AND CULTURAL change, NOT on stack adopted (the stack is rendered separately). Think: how their way of working evolved, what they came to value, the mental models they took on. Cite the numbers when they back a claim. Stay evidence-based.

You may also receive a PRACTICE_INTENSITY block with active-days ratio, median sessions per active day, median session depth, longest streak, peak day, and pre-classified cadence/sessionShape strings. Write 1-2 sentences in intensity.narrative describing how deeply Claude is embedded in the candidate's workflow (e.g. "daily driver with frequent multi-day streaks", "occasional, short bursts on specific tasks"). Evidence-based, no labels.

You may also receive a WORK_DISTRIBUTION block: products, sessions, mean/median sessions per product, top-3 concentration share, multi-month product share, and a pre-classified shape (portfolio / balanced / deep focus). Write 1-2 sentences in distribution.narrative on how this person spreads their work: many products each touched briefly (portfolio steering, direction across fronts) vs few products returned to repeatedly (sustained building, continuity). Say what this implies about how they engage. Neither pole is better; no judgement. The summary should also reflect this breadth-vs-depth shape in one clause.

You may also receive a DOMAIN_EVIDENCE array covering products with personal sessions, each with: type tags, sessions, span, stack, code areas, web-search topics. From it, derive 3-5 aggregate DOMAINS — the fields of work this person operates in (e.g. "talent and creator operations", "business intelligence and finance ops", "agentic platforms and tooling", "nonprofit / civic"). For each domain output: label (abstract, NO proper names), products (how many products fall in it), sessions (their summed sessions), note (optional, 1 short clause of evidence). Every product should be assigned to exactly one domain; products + sessions across domains must not exceed the totals. The summary must say WHAT this person works on (the top domains) as well as how they work.

You may also receive an AGENTIC_LITERACY block with three groups of counts:
  - uses: sub-agent delegations, task-tracking events, slash commands (built-in vs custom), MCP servers (public vs custom).
  - builds: skills / commands / agents / hooks authored, CLAUDE.md and AGENTS.md files written.
  - designs: ExitPlanMode, TodoWrite, AskUserQuestion invocations.
You may cite connectedTools counts in agentic_literacy. You may name the public executables in connectedTools.cli when citing their logged shell calls. Never infer success or service activity from these counts. MCP reads and writes are inferred from tool names. Other calls contribute only to totals. GitHub reviewed counts PRs created in the window and reviewed at any time. agentCoauthored counts commit message matches, which cannot verify a trailer. Never infer that all GitHub activity involved an agent.

Write 2-3 sentences in agentic_literacy.narrative describing what the logs show this person doing with their agent setup. Name actions, with counts where the input has them (e.g. "has authored custom commands"; "integrates a custom MCP server"; "orchestrates extensively via sub-agents"; "tracks-while-running rather than plans-first"). **NEVER name any custom skill, custom command, custom MCP server, project, client, or company** — only describe in the abstract. Evidence-based, no labels.

You also receive an AI_RELATIONSHIP block with a numeric split on a single continuous axis with two poles:
  - directing: treats the model like a careful junior, with long structured prompts, file paths, numbered steps, acceptance criteria.
  - co-thinking: thinks out loud with the model, short conversational turns, open questions, lets the model push back.
The midpoint of the axis is co-construction (using the model to define the problem, not just execute it). And a few example prompts for each pole. Write 2-3 sentences in ai_relationship.narrative about WHEN they pick one mode vs the other (e.g. "structured spec on data and security work; conversational on UI exploration"). Stay evidence-based, no labels, no judgement.

The trajectory block also carries a vocabularyCandidates array: raw words that show up only in the late half of the window and recur across distinct prompts. Many of these are common chat words (verbs, adverbs). Pick the 6–10 that are clearly technical / domain-specific / concept names (e.g. business or technical jargon, framework or product names, methodology terms) and put them in trajectory.vocabulary_adopted. SKIP common verbs, adverbs, filler words.

Reply ONLY with a valid JSON in this shape:
{
  "summary": "2-3 sentences: what this person works on (top domains) and how they work with AI",
  "domains": [ { "label": "abstract field of work, no proper names", "products": 0, "sessions": 0, "note": "1 short clause of evidence (optional)" } ],
  "cognitive": { "narrative": "4-6 sentences on the cognitive profile: decomposition, verification, error handling, orchestration, risk, calibrated trust in AI" },
  "ai_relationship": { "narrative": "2-3 sentences on when they pick directing vs co-thinking mode" },
  "agentic_literacy": { "narrative": "2-3 sentences on what the person does with their agent setup, with counts. No proper names, no judgment of level." },
  "intensity": { "narrative": "1-2 sentences on how deeply Claude is embedded in their daily workflow." },
  "distribution": { "narrative": "1-2 sentences on how they spread work across products: breadth vs depth, and what it implies about how they engage." },
  "trajectory": {
    "narrative": "3-5 sentences on strategic/cultural shift over the window. Cite the data. NO stack names here.",
    "vocabulary_adopted": ["6-10 technical/domain words picked from vocabularyCandidates"],
    "principles_adopted": [
      { "when": "YYYY-MM (optional)", "text": "a principle the candidate codified" }
    ]
  },
  "projects": [ { "id": "p1", "domain": "abstract domain", "did": "2-3 sentences on what they did", "why_representative": "1 sentence" } ]
}`;

// Scrub probable proper nouns from the prompt samples we hand to the model
// as evidence. The LLM has a hard anti-naming rule but we don't rely on
// soft constraints alone: replace capitalised tokens (not at sentence start)
// with a generic marker. False positives are acceptable, false negatives are
// the leak risk.
function scrubProperNouns(text) {
  if (!text) return text;
  return text
    .replace(/(?<!^|[.!?]\s|\n)\b([A-ZÀ-Ý][a-zà-ÿ]{2,})(?!\.\w)/g, "⟨name⟩");
}
function scrubExamples(examples) {
  if (!examples) return examples;
  return {
    directing: (examples.directing ?? []).map(scrubProperNouns),
    coThinking: (examples.coThinking ?? []).map(scrubProperNouns),
  };
}

// Play New reads how a person uses coding agents, not what they built, so
// no project text is sent: no README or doc excerpts, package descriptions,
// commit subjects, dependencies, doctrine lines, compaction summaries, code
// areas, web topics or vocabulary. repoLabel stays so the slash command can
// name a project to the candidate; submit strips it.
function narrativeInput(selected, { trajectory, aiRelationship, agenticLiteracy, connectedTools, intensity, distribution, allProjects }) {
  const personal = (p) => p.sessions || (!p.delegated && !p.automations);
  return {
    domainEvidence: (allProjects ?? []).filter(personal).map((p) => ({
      type: p.type,
      sessions: p.sessions,
      span: `${p.from ?? "n/a"}->${p.to ?? "n/a"}`,
      tech: p.tech ?? [],
    })),
    projects: selected.map((p, i) => ({
      id: `p${i + 1}`,
      repoLabel: personal(p) ? p.repo || null : null,
      type: p.type,
      span: `${p.from ?? "n/a"}->${p.to ?? "n/a"}`,
      sessions: p.sessions,
      tech: p.tech,
      landing: p.landing,
      ...(p.delegated ? { delegated: {
        runs: p.delegated.runs, commits: p.delegated.commits,
        checksRun: p.delegated.checksRun, editedFiles: p.delegated.editedFiles,
      } } : {}),
      ...(p.automations ? { automations: { count: p.automations.count, runs: p.automations.runs } } : {}),
      orchestration: p.orchestration ?? null,
      promptSamples: p.promptSamples,
    })),
    trajectory: trajectory?.shifts?.available
      ? {
          shifts: {
            midpoint: trajectory.shifts.midpoint,
            early: trajectory.shifts.early,
            late: trajectory.shifts.late,
            deltas: trajectory.shifts.deltas,
          },
        }
      : null,
    aiRelationship: aiRelationship
      ? {
          mode: aiRelationship.mode,
          directing: aiRelationship.directing,
          coThinking: aiRelationship.coThinking,
          sampledPrompts: aiRelationship.sampledPrompts,
          examples: scrubExamples(aiRelationship.examples),
        }
      : null,
    agenticLiteracy: agenticLiteracy || null,
    ...(connectedTools ? { connectedTools: connectedCounts(connectedTools) } : {}),
    intensity: intensity || null,
    distribution: distribution || null,
  };
}

async function callAnthropic(input, key) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 3000,
      system: SYSTEM,
      messages: [{ role: "user", content: JSON.stringify(input) }],
    }),
  });
  if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const text = data.content?.find((b) => b.type === "text")?.text || "";
  return JSON.parse(text.replace(/^```json\s*|\s*```$/g, "").trim());
}

// Light validation of the narrative shape. We don't want a malformed model
// reply to silently sail into the profile — that's the worst kind of bug.
// Throws with a precise pointer to the bad field. Tolerates extra keys.
// expectedIds: the project ids of the input the narrative answers; each must
// appear exactly once, since the profile pairs prose with projects by id.
export function validateNarrative(n, ctx, expectedIds) {
  const where = (p) => `narrative${ctx ? ` (${ctx})` : ""}: ${p}`;
  const str = (v) => typeof v === "string" && v.trim().length > 0;
  if (!n || typeof n !== "object") throw new Error(where("not an object"));
  if (!str(n.summary)) throw new Error(where("missing summary"));
  if (!n.cognitive || typeof n.cognitive !== "object") throw new Error(where("missing cognitive"));
  if (!str(n.cognitive.narrative)) throw new Error(where("missing cognitive.narrative"));
  // domains is optional in older shapes; if present, it must be well-formed.
  if (n.domains != null) {
    if (!Array.isArray(n.domains)) throw new Error(where("domains not an array"));
    for (const [i, d] of n.domains.entries()) {
      if (!d || typeof d !== "object") throw new Error(where(`domains[${i}] not an object`));
      if (!str(d.label)) throw new Error(where(`domains[${i}].label missing`));
      if (!Number.isFinite(Number(d.products)) || Number(d.products) < 1) throw new Error(where(`domains[${i}].products must be a count >= 1`));
      if (!Number.isFinite(Number(d.sessions)) || Number(d.sessions) < 1) throw new Error(where(`domains[${i}].sessions must be a count >= 1`));
    }
  }
  // trajectory is optional in older shapes; if present, it must be well-formed.
  if (n.trajectory != null) {
    if (typeof n.trajectory !== "object") throw new Error(where("trajectory not an object"));
    if (n.trajectory.narrative != null && !str(n.trajectory.narrative)) throw new Error(where("trajectory.narrative empty"));
    if (n.trajectory.principles_adopted != null && !Array.isArray(n.trajectory.principles_adopted)) {
      throw new Error(where("trajectory.principles_adopted not an array"));
    }
  }
  if (!Array.isArray(n.projects)) throw new Error(where("projects not an array"));
  for (const [i, p] of n.projects.entries()) {
    if (!p || typeof p !== "object") throw new Error(where(`projects[${i}] not an object`));
    if (!str(p.id)) throw new Error(where(`projects[${i}].id missing`));
    if (!str(p.domain)) throw new Error(where(`projects[${i}].domain missing`));
    if (!str(p.did)) throw new Error(where(`projects[${i}].did missing`));
  }
  if (expectedIds) {
    const seen = new Set();
    for (const { id } of n.projects) {
      if (!expectedIds.includes(id)) throw new Error(where(`project ${id} unknown`));
      if (seen.has(id)) throw new Error(where(`project ${id} repeated`));
      seen.add(id);
    }
    for (const id of expectedIds) if (!seen.has(id)) throw new Error(where(`project ${id} missing`));
  }
  return n;
}

// finalize rebuilds the selection from the logs; the narrative was written
// for the one saved at prepare. Any difference means p1 may name another
// project now. Returns a message, or null when they match.
export function selectionDrift(saved, fresh) {
  if (!saved?.projects) return "no narrative-input.json from prepare: run apply-new prepare first";
  const a = saved.projects, b = fresh.projects ?? [];
  if (a.length !== b.length) return `prepare selected ${a.length} projects, the logs now give ${b.length}: run apply-new prepare again`;
  for (const [i, p] of a.entries()) {
    if (p.id !== b[i].id || p.repoLabel !== b[i].repoLabel) return `${p.id} was ${p.repoLabel ?? "unlabelled"} at prepare and is ${b[i].repoLabel ?? "unlabelled"} now: run apply-new prepare again`;
    // Only the counts distinguish projects without personal sessions.
    for (const field of ["delegated", "automations"]) {
      if (!p.repoLabel && JSON.stringify(p[field]) !== JSON.stringify(b[i][field])) {
        return `${p.id} has different ${field} counts now: run apply-new prepare again`;
      }
    }
  }
  return null;
}

// Builds the narrative input only. Never touches the network, so `prepare`
// can call it whatever the environment holds. Every string passes the secret
// redactor here, the one point both paths cross: the input mixes log text
// with README, commit and doctrine text read straight from the repository.
export function narrativeInputFor(selected, enrichments, options = {}) {
  return redactDeep(narrativeInput(selected, options));
}

function redactDeep(v) {
  if (typeof v === "string") return redactText(v);
  if (Array.isArray(v)) return v.map(redactDeep);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x)]));
  return v;
}

// Returns { narrative, input }. narrative is null if no key and no override.
// An explicit --narrative-file always wins over the env key: the API path
// sends the narrative input off-machine, so it must never engage silently
// or discard a hand-curated narrative just because a key is in the env.
export async function generateNarrative(selected, enrichments, { overrideFile, ...options } = {}) {
  const input = narrativeInputFor(selected, enrichments, options);
  const ids = input.projects.map((p) => p.id);
  if (overrideFile) return { narrative: validateNarrative(JSON.parse(readFileSync(overrideFile, "utf8")), overrideFile, ids), input };
  const key = process.env.ANTHROPIC_API_KEY;
  if (key) {
    console.error(
      "[apply-new] ANTHROPIC_API_KEY is set: the narrative input is being sent to api.anthropic.com. It holds\n" +
        "            usage and connected tool counts, project labels and types, stack names, landing and orchestration signals, and\n" +
        "            sampled prompts, after secret redaction. No README, commit or other project text.\n" +
        "            To stay fully local until submit, unset the key and use the /apply-new slash command\n" +
        "            (subscription path) or `prepare` + a hand-written narrative file. See PRIVACY.md."
    );
    return { narrative: validateNarrative(await callAnthropic(input, key), "API", ids), input };
  }
  return { narrative: null, input };
}

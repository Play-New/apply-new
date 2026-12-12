// playnew-profile/v1: one source of truth (JSON) + a deterministic Markdown
// render. Structured facts come from the digest/fingerprint/forensics; the
// prose fields come from the narrative step. The Markdown is just a view, so
// human and agent never diverge.

import { fixedWindow } from "./window.mjs";
import { isEphemeralSession } from "./digest.mjs";

// --- representative selection: significance leads, diversity breaks ties -----
//
// The pick is driven by how SIGNIFICANT the work is, not by how many chat
// sessions a repo accumulated. Each signal is normalised against the
// candidate's own portfolio (scale-free: a light user and a heavy user are
// scored on the same 0..1 axis), then weighted. Recency and type diversity are
// bounded nudges that can break a near-tie but never outweigh real substance.

// Relative significance weights. The point of taring lives here: if real-data
// selection looks skewed, adjust these, not the structure.
const W = { sessions: 0.30, commits: 0.25, mutations: 0.20, span: 0.10, type: 0.15 };
const CHECKS_BONUS = 0.05;   // verification discipline
const CHURN_PENALTY = 0.05;  // high revert churn
const RECENCY_BONUS = 0.15;  // within the last 2 months of the window
const DIVERSITY_NUDGE = 0.10; // a primary type the picks don't cover yet

// How much each project TYPE counts toward significance. Shipping a product
// outweighs an exploratory poke even at equal volume.
const TYPE_WEIGHT = {
  "product-build": 1.0, "ai-platform": 1.0, "product": 1.0,
  "feature-work": 0.6, "data-migration": 0.6, "audit-research": 0.6,
  "agent-tooling": 0.6, "static-site": 0.5, "testing": 0.5,
  "exploration": 0.2,
};
const primary = (p) => p.type?.[0] || "exploration";
const typeWeight = (p) => TYPE_WEIGHT[primary(p)] ?? 0.5;

// For selection alone, one automation or two delegated runs weigh as much as one session.
const activityVolume = (p) => (p.sessions || 0) + (p.automations?.count ?? 0) + (p.delegated?.runs ?? 0) / 2;
const commitVolume = (p) => (p.landing?.commits || 0) + (p.delegated?.commits ?? 0);
const editVolume = (p) => (p.mutations || 0) + (p.delegated?.editedFiles ?? 0);
const lastMonth = (p) => [p.to, p.delegated?.to, p.automations?.to].filter(Boolean).sort().at(-1);

// "Recent" = last 2 months of the candidate's own window, not a fixed date.
// Returns a "YYYY-MM" cutoff or null if the projects don't carry a usable end.
function recencyCutoff(projects) {
  const tos = projects.map(lastMonth).filter(Boolean).sort();
  if (!tos.length) return null;
  const [y, m] = tos.at(-1).split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m)) return null;
  const d = new Date(Date.UTC(y, m - 1 - 2, 1)); // 2 months before the last end
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

const isRecent = (p, recentSince) => recentSince && lastMonth(p) >= recentSince;

// Months spanned by a project, from "YYYY-MM" bounds (inclusive, min 1).
function spanMonths(p) {
  if (!p.from || !p.to) return 1;
  const [fy, fm] = p.from.split("-").map(Number);
  const [ty, tm] = p.to.split("-").map(Number);
  if (![fy, fm, ty, tm].every(Number.isFinite)) return 1;
  return Math.max(1, (ty - fy) * 12 + (tm - fm) + 1);
}

// Build per-portfolio normalisers (the max of each signal, guarded against 0).
function normalizers(projects) {
  const max = (f) => Math.max(1, ...projects.map(f));
  return {
    sessions: max(activityVolume),
    commits: max(commitVolume),
    mutations: max(editVolume),
    span: max(spanMonths),
  };
}

// Composite significance in roughly [0,1]. No recency or diversity here — those
// are applied at selection time so the same score drives adaptiveCount cleanly.
function significance(p, nrm) {
  let s =
    W.sessions * (activityVolume(p) / nrm.sessions) +
    W.commits * (commitVolume(p) / nrm.commits) +
    W.mutations * (editVolume(p) / nrm.mutations) +
    W.span * (spanMonths(p) / nrm.span) +
    W.type * typeWeight(p);
  if (p.landing?.checksRun) s += CHECKS_BONUS;
  if (p.landing?.revertChurn === "high") s -= CHURN_PENALTY;
  return s;
}

// Adaptive count: 3 to 5, decided by the portfolio itself. Three picks always;
// a 4th and a 5th slot only when the next-ranked project EARNS it — it covers a
// primary type the picks don't, or it is nearly as significant as the 3rd pick
// (>= 60% of its significance). A concentrated, homogeneous history stays at 3;
// a spread, diverse one grows to 5.
function adaptiveCount(ranked, sig) {
  let n = Math.min(3, ranked.length);
  const types = new Set(ranked.slice(0, n).map(primary));
  const anchor = ranked[2] ? sig(ranked[2]) : 0;
  for (let i = n; i < Math.min(ranked.length, 5); i++) {
    const p = ranked[i];
    if (!types.has(primary(p)) || sig(p) >= 0.6 * anchor) {
      n++;
      types.add(primary(p));
    } else break;
  }
  return n;
}

// A folder grouping (no cwd, the Desktop, a parent of several repositories)
// is not a project: when any repository exists, only repositories compete.
// The others stay in the inventory.
export function selectRepresentatives(all, n = "auto") {
  const projects = all.some((p) => p.inRepo) ? all.filter((p) => p.inRepo) : all;
  const recentSince = recencyCutoff(projects);
  const nrm = normalizers(projects);
  const sig = (p) => significance(p, nrm) + (isRecent(p, recentSince) ? RECENCY_BONUS : 0);
  // Significance drives the count; the diversity nudge is selection-only.
  const ranked = [...projects].sort((a, b) => sig(b) - sig(a));
  if (n === "auto" || n == null || !Number.isFinite(+n)) n = adaptiveCount(ranked, sig);

  // Greedy pick: at each step take the highest adjusted score, where a not-yet-
  // covered primary type gets a small nudge. Significance leads; the nudge only
  // breaks near-ties, it can't lift a marginal project over a substantial one.
  const picked = [];
  const types = new Set();
  const remaining = new Set(projects);
  while (picked.length < n && remaining.size) {
    let best = null, bestScore = -Infinity;
    for (const p of remaining) {
      const adj = sig(p) + (types.has(primary(p)) ? 0 : DIVERSITY_NUDGE);
      if (adj > bestScore) { bestScore = adj; best = p; }
    }
    picked.push(best);
    types.add(primary(best));
    remaining.delete(best);
  }
  const pickedSet = new Set(picked);
  return all.map((p) => ({ ...p, selected: pickedSet.has(p) }));
}

// --- cognitive tags from aggregate signals -----------------------------------

const TAG = {
  researchFirst: "research-first", decomposer: "decomposer", orchestrator: "orchestrator",
  verificationHeavy: "verification-heavy", riskCalibrated: "risk-calibrated",
};
export const COGNITIVE_TAGS = Object.freeze(Object.values(TAG));

function cognitiveTags(projects, fingerprint) {
  const tags = [];
  const totalCommits = projects.reduce((n, p) => n + (p.landing.commits || 0), 0);
  const totalReverts = projects.reduce((n, p) => n + (p.landing.reverts || 0), 0);
  const totalDeleg = projects.reduce((n, p) => n + (p.delegation || 0), 0);
  const checks = projects.filter((p) => p.landing.checksRun).length;
  const rms = projects.map((p) => p.researchToMutation).filter((x) => x != null);
  const avgRM = rms.length ? rms.reduce((a, b) => a + b, 0) / rms.length : 0;

  if (avgRM > 2) tags.push(TAG.researchFirst);
  if ((fingerprint?.style?.medianPromptWords || 0) >= 25) tags.push(TAG.decomposer);
  if (totalDeleg >= 15) tags.push(TAG.orchestrator);
  if (projects.length && checks >= projects.length / 2) tags.push(TAG.verificationHeavy);
  if (totalCommits > 20 && totalReverts / Math.max(totalCommits, 1) < 0.1) tags.push(TAG.riskCalibrated);
  return tags;
}

// --- sources ------------------------------------------------------------------

// Capture level per source. "full" = tamper-evident records the forensic
// screen can actually verify (request ids, signatures, usage shapes);
// "structural" = well-formed session data with no verification story.
// Unknown sources default to structural — honesty about what we can't verify.
const CAPTURE_LEVEL = { "claude-code": "full" };
const DEFAULT_CAPTURE_LEVEL = "structural";
export const CAPTURE_LEVELS = Object.freeze([...Object.values(CAPTURE_LEVEL), DEFAULT_CAPTURE_LEVEL]);

// Per-source coverage summary for the profile: which sources were read, at
// what capture level, how many sessions each contributed, over which months.
// Counts here are CAPTURE counts (everything read, ephemeral included), so
// they are an upper bound on what enters the profile — and the profile's own
// counts stay lower bounds of the candidate's real activity, because
// logs rotate and old sessions are pruned.
export function summarizeSources(parsed) {
  const headless = parsed?.headless ?? {};
  const subagentIds = parsed?.subagentIds ?? {};
  const by = new Map();
  const empty = (source) => ({ source, sessions: 0, temporaryFolder: 0, from: null, to: null });
  for (const s of parsed?.sessions ?? []) {
    const key = s.source || "claude-code";
    const e = by.get(key) || empty(key);
    e.sessions++;
    if (isEphemeralSession(s)) e.temporaryFolder++;
    const from = typeof s.firstTs === "string" ? s.firstTs.slice(0, 7) : null;
    const to = typeof s.lastTs === "string" ? s.lastTs.slice(0, 7) : from;
    if (from && (!e.from || from < e.from)) e.from = from;
    if (to && (!e.to || to > e.to)) e.to = to;
    by.set(key, e);
  }
  for (const key of [...Object.keys(headless), ...Object.keys(subagentIds)]) {
    if (!by.has(key)) by.set(key, empty(key));
  }
  if (!by.size) return null;
  return [...by.values()].map((e) => ({
    source: e.source,
    captureLevel: CAPTURE_LEVEL[e.source] ?? DEFAULT_CAPTURE_LEVEL,
    sessions: e.sessions,
    attributed: e.sessions - e.temporaryFolder,
    unattributed: { total: e.temporaryFolder, temporaryFolder: e.temporaryFolder },
    window: e.from ? { from: e.from, to: e.to } : null,
    // Which read path served this source, when it has more than one (e.g.
    // opencode's sqlite db vs its partial JSON cache). mergeSources carries it
    // out of the adapters; null for sources with a single read path.
    backend: parsed.backends?.[e.source] ?? null,
    ...(headless[e.source] ? { headless: headless[e.source] } : {}),
    ...(subagentIds[e.source]?.length ? { subagentSessions: subagentIds[e.source].length } : {}),
  }));
}

export function sessionTotals(sources) {
  const sessionsRead = sources.reduce((n, s) => n + s.sessions, 0);
  const temporaryFolder = sources.reduce((n, s) => n + s.unattributed.temporaryFolder, 0);
  return { sessionsRead, unattributed: { total: temporaryFolder, temporaryFolder } };
}

// --- assemble ----------------------------------------------------------------

const LOG_CHECKS = new Map([
  ["malformed_lines", "malformed log records"],
  ["uuid_chain", "missing parent messages"],
  ["ts_causal", "replies dated before their parent messages"],
  ["ts_future", "future timestamps"],
  ["id_format", "unexpected ID prefixes"],
  ["token_accounting", "cache reads without writes"],
  ["tool_pairing", "tool calls without results"],
]);

export function logChecks({ checks, score }) {
  if (!Array.isArray(checks)) return [];
  // With no full-capture sessions, only the file check has evidence.
  return checks
    .filter((c) => LOG_CHECKS.has(c?.id) && (score != null || c.id === "malformed_lines")
      && (c.status === "pass" || c.status === "flag"))
    .map(({ id, status }) => ({ id, status }));
}

export const PROFILE_SCHEMA = "playnew-profile/v1";
const INVENTORY = "tool:inventory";
export const INCLUDED_BY = Object.freeze([INVENTORY]);

export function assembleProfile({ window = fixedWindow(), contact, projects, narrative, fingerprint, forensics, manifestHash, trajectory, groundedness, aiRelationship, agenticLiteracy, connectedTools, intensity, distribution, sources, machines, shortRetentionMachines }) {
  const selected = projects.filter((p) => p.selected);
  const others = projects.filter((p) => !p.selected);
  const subagentSessions = (sources ?? []).reduce((n, s) => n + (s.subagentSessions ?? 0), 0);
  const nById = (i) => narrative?.projects?.find((x) => x.id === `p${i + 1}`) || {};

  return {
    schema: PROFILE_SCHEMA,
    generatedAt: window.to,
    // The candidate's only declared identity. No surname in v1.
    contact: contact && typeof contact === "object" ? contact : { name: contact || null },
    window,
    volume: {
      products: projects.length,
      sessions: projects.reduce((n, p) => n + p.sessions, 0),
      ...(sources?.length && sources.every((s) => s.unattributed) ? sessionTotals(sources) : {}),
      instructions: projects.reduce((n, p) => n + p.userMessages, 0),
      ...(subagentSessions ? { subagentSessions } : {}),
      // How many machines the logs came from; absent when one, so a
      // one-machine profile keeps its shape.
      ...(machines > 1 ? { machines } : {}),
    },
    // Coverage disclosure (optional; absent on profiles from older versions).
    // What was read, at what capture level — the profile's own honesty about
    // its inputs. Spread keeps the old shape byte-identical when absent.
    ...(sources?.length ? { sources } : {}),
    // Local settings describe coverage and stay outside the submitted log claims.
    ...(shortRetentionMachines ? { shortRetentionMachines } : {}),
    summary: narrative?.summary || null,
    // Aggregate fields of work, derived by the LLM from per-product evidence.
    // Counts, not names: each entry is { label, products, sessions, note? }.
    domains: narrative?.domains || [],
    projects: selected.map((p, i) => ({
      id: `p${i + 1}`,
      // Repo label: the directory name of the candidate's own repo. Lets the
      // candidate match `p1` to a concrete project they recognise during
      // curation. They can remove it from candidate.json before submitting
      // if it would leak a client name.
      repoLabel: p.repo || null,
      selected: true,
      type: p.type,
      domain: nById(i).domain || null,
      span: { from: p.from, to: p.to },
      sessions: p.sessions,
      ...(p.delegated ? { delegated: p.delegated } : {}),
      ...(p.automations ? { automations: p.automations } : {}),
      did: nById(i).did || null,
      whyRepresentative: nById(i).why_representative || null,
      tech: p.tech,
      landing: p.landing,
      metrics: { researchToMutation: p.researchToMutation, delegation: p.delegation, orchestration: p.orchestration || null },
      artifact: null, // candidate opt-in
    })),
    otherProjects: others.map((p) => ({
      repoLabel: p.repo || null,
      type: p.type, span: { from: p.from, to: p.to }, sessions: p.sessions, includedBy: INVENTORY,
      ...(p.delegated ? { delegated: p.delegated } : {}),
      ...(p.automations ? { automations: p.automations } : {}),
    })),
    cognitive: { tags: cognitiveTags(projects.filter((p) => p.sessions), fingerprint), narrative: narrative?.cognitive?.narrative || null },
    aiRelationship: aiRelationship
      ? {
          mode: aiRelationship.mode,
          directing: aiRelationship.directing,
          coThinking: aiRelationship.coThinking,
          narrative: narrative?.ai_relationship?.narrative || null,
        }
      : null,
    ...(connectedTools ? { connectedTools } : {}),
    agenticLiteracy: agenticLiteracy
      ? {
          ...agenticLiteracy,
          narrative: narrative?.agentic_literacy?.narrative || null,
        }
      : null,
    intensity: intensity
      ? { ...intensity, narrative: narrative?.intensity?.narrative || null }
      : null,
    distribution: distribution
      ? { ...distribution, narrative: narrative?.distribution?.narrative || null }
      : null,
    trajectory: trajectory
      ? {
          // Deterministic facts (Lot 1).
          shifts: trajectory.shifts?.available ? trajectory.shifts : null,
          topics: trajectory.topics || [],
          // ONLY the narrative's filtered pick. The raw vocabularyCandidates
          // are unfiltered late-half words and can carry client or product
          // names — they must never reach candidate.json.
          newVocabulary: narrative?.trajectory?.vocabulary_adopted ?? [],
          // LLM-derived (Lot 2). Optional — may be null if no narrative ran.
          narrative: narrative?.trajectory?.narrative || null,
          principlesAdopted: narrative?.trajectory?.principles_adopted || [],
        }
      : null,
    stackAdopted: [...new Set(projects.flatMap((p) => p.tech))],
    authenticity: {
      score: forensics?.score ?? null,
      manifestHash: manifestHash || null,
      ...(forensics?.checks ? { checks: logChecks(forensics) } : {}),
      // The forensic checks inspect tamper-evident fields only full-capture
      // sources carry; say so the moment a structural source is in the mix.
      // A null score means there was no full-capture source to screen at all —
      // disclose that rather than rendering a vacuous number.
      note: forensics?.score == null
        ? "n/a — no full-capture source to screen"
        : sources?.some((s) => s.captureLevel !== "full")
        ? "screen, not proof; verifies full-capture sources only"
        : "screen, not proof",
    },
    groundedness: groundedness
      ? { score: groundedness.score, supported: groundedness.supported, total: groundedness.total }
      : null,
  };
}

// --- render -------------------------------------------------------------------

const counted = (n, noun, plural = noun + "s") => `${n} ${n === 1 ? noun : plural}`;

export const subagentDisclosure = (n) => `${counted(n, "sub-agent session")} set aside`;

export function retentionNotice(short, machines = 1) {
  const where = machines === 1 ? "this machine" : `${short} of ${machines} machines`;
  return `Claude Code keeps transcripts for 30 days or less on ${where}. To keep more, set cleanupPeriodDays above 30 in ~/.claude/settings.json.`;
}

function keyNumbers(p, L) {
  const u = p.agenticLiteracy?.uses;
  const g = p.connectedTools?.github;
  L.push("\n## Key numbers\n", "| Activity | Count |", "| --- | ---: |",
    `| Sessions attributed to products | ${p.volume.sessions} |`,
    `| Products | ${p.volume.products} |`,
    `| Instructions | ${p.volume.instructions} |`);
  if (u) L.push(`| Sub-agent delegations | ${u.subagentDelegations} |`);
  if (u?.headlessRuns) L.push(`| Headless runs | ${u.headlessRuns.runs} |`);
  if (g) L.push(`| GitHub PRs opened | ${g.opened} |`, `| GitHub commits authored | ${g.commits} |`);
}

function connectedTools(tools, L) {
  L.push("\n### Connected tools\n", "| Source | Tool or activity | Count | Details |", "| --- | --- | ---: | --- |");
  const g = tools.github;
  if (g) {
    L.push(`| GitHub | PRs opened | ${g.opened} | ${g.merged} of these merged in the same window |`);
    L.push(`| GitHub | PRs reviewed | ${g.reviewed} | Created in the window, reviewed at any time |`);
    L.push(`| GitHub | Commits authored | ${g.commits} | ${g.agentCoauthored} matching an agent co-author phrase |`);
  }
  for (const [name, n] of Object.entries(tools.cli ?? {}).sort(([a, x], [b, y]) => y - x || a.localeCompare(b))) {
    L.push(`| CLI | ${name} | ${counted(n, "call")} | — |`);
  }
  for (const [server, row] of Object.entries(tools.mcp)) {
    L.push(`| MCP | ${server} | ${counted(row.calls, "call")} | ${counted(row.reads, "read")} · ${counted(row.writes, "write")} |`);
  }
  L.push(`| MCP | Custom servers | ${counted(tools.customCalls, "call")} | — |`);
}

function agentUsage(p, L) {
  const a = p.agenticLiteracy;
  const r = p.aiRelationship;
  if (!a && !r && !p.connectedTools) return;
  L.push("\n## How they use coding agents");
  if (a) {
    if (a.narrative) L.push(`\n${a.narrative}`);
    const { uses: u, builds: b, designs: d } = a;
    const h = u.headlessRuns;
    const dispatches = p.projects.reduce((n, x) => n + (Number(x.metrics?.orchestration?.dispatchCommands) || 0), 0);
    L.push("\n### Orchestration\n");
    L.push(`- Sub-agent delegations: ${u.subagentDelegations}${u.agentMessages != null ? ` · agent messages: ${u.agentMessages} · background tasks: ${u.backgroundTasks} · workflows: ${u.workflows}` : ""}`);
    if (h) L.push(`- Headless agent runs: ${h.runs} from ${counted(h.folders, "folder")} · up to ${h.peakParallel} at once`);
    L.push(`- Agent dispatch commands in representative projects: ${dispatches}`);

    L.push("\n### Primitives\n");
    L.push(`- Plans first (plan mode): ${d.plansFirst} · task tracking: ${d.subtaskTracking + u.taskTrackingEvents} · clarifying questions: ${d.clarifies}`);
    L.push(`- Built-in slash commands: ${u.builtinSlashInvocations}`);
    L.push(`- Public MCP: ${counted(u.publicMcp.servers, "server")} · ${counted(u.publicMcp.calls, "call")}`);
    L.push(`- Custom MCP: ${counted(u.customMcp.servers, "server")} · ${counted(u.customMcp.tools, "tool")} · ${counted(u.customMcp.calls, "call")}`);

    L.push("\n### Customization\n");
    L.push(`- Custom skills and commands used: ${u.customSkillsCommands.distinct} distinct, ${counted(u.customSkillsCommands.invocations, "invocation")}${u.skillInvocations != null ? ` · skills invoked by the agent: ${u.skillInvocations}` : ""}`);
    L.push(`- Authored: ${counted(b.skillsAuthored, "skill")} · ${counted(b.commandsAuthored, "command")} · ${counted(b.agentsAuthored, "agent")}`);
    L.push(`- Edited: ${counted(b.hooksEdited, "hook file")} · ${counted(b.projectMemoryFiles, "memory file")} (CLAUDE.md, AGENTS.md)`);
  }
  if (p.connectedTools) connectedTools(p.connectedTools, L);
  if (r) {
    L.push("\n### Prompting");
    if (r.narrative) L.push(`\n${r.narrative}`);
    L.push(`\n${r.directing}% directing · ${r.coThinking}% co-thinking · ${r.mode}`);
  }
}

const typeLabel = (type) => type.replaceAll("-", " ").replace(/^ai /, "AI ");
const span = (pr) => `${pr.span.from ?? "n/a"}→${pr.span.to ?? "n/a"} · ${counted(pr.sessions, "session")}`;
const repoTag = (pr, shareable) => !shareable && pr.repoLabel ? ` _(${pr.repoLabel})_` : "";
const automationLine = (a) => `${counted(a.count, "automation")} · ${counted(a.runs, "run")} · ${a.from ?? "n/a"}→${a.to ?? "n/a"}`;

function representativeProjects(p, L, shareable) {
  L.push("\n## Representative projects");
  for (const pr of p.projects) {
    L.push(`\n### Project ${pr.id.replace(/^p/, "")} · ${pr.type.map(typeLabel).join(", ")}`);
    if (pr.domain) L.push(`\n${pr.domain}`);
    const d = pr.delegated;
    L.push(`\n- ${d || pr.automations ? "Personal · " : ""}${span(pr)}${repoTag(pr, shareable)}`);
    const l = pr.landing;
    L.push(`- Landing: ${counted(l.commits, "commit")} · ${counted(l.reverts, "revert")} · churn ${l.revertChurn}${l.checksRun ? " · checks run" : ""}`);
    if (d) L.push(`- Delegated · ${d.from ?? "n/a"}→${d.to ?? "n/a"} · ${counted(d.runs, "run")} · ${counted(d.commits, "commit invocation")} · ${counted(d.editedFiles, "edited file")} · ${d.checksRun ? "checks run" : "no checks recorded"}`);
    if (pr.automations) L.push(`- Scheduled · ${automationLine(pr.automations)}`);
    const o = pr.metrics?.orchestration;
    if (o && (o.toolCount >= 2 || o.dispatchCommands > 0 || o.delegation > 0)) {
      const bits = [];
      const tools = Object.entries(o.tools ?? {}).map(([k, v]) => `${k} ${v}`).join(" + ");
      if (o.toolCount >= 2 && tools) {
        bits.push(`sessions by tool (${tools})${o.toolOverlap === false ? " (different periods)" : ""}`);
      }
      if (o.dispatchCommands > 0) bits.push(counted(o.dispatchCommands, "agent dispatch", "agent dispatches"));
      if (o.delegation > 0) bits.push(counted(o.delegation, "sub-agent delegation"));
      L.push(`- Project orchestration: ${bits.join(" · ")}`);
    }
    if (pr.tech.length) L.push(`- Project stack: ${pr.tech.join(", ")}`);
    if (pr.did) L.push(`\n${pr.did}`);
    if (pr.whyRepresentative) L.push(`\n_Why representative:_ ${pr.whyRepresentative}`);
    L.push(pr.artifact ? `\nAttached artifact: ${pr.artifact.label}` : "\n_No artifact attached._");
  }
  if (p.otherProjects.length) {
    const types = new Set(p.otherProjects.map(primary));
    L.push(`\n**Other products by primary type** · ${[...types].map(typeLabel).join(", ")}. See the [full inventory](#other-projects-inventory).`);
  }
}

function activity(p, L, shareable) {
  if (p.trajectory) {
    L.push(`\n## Trajectory`);
    if (p.trajectory.narrative) L.push(`\n${p.trajectory.narrative}`);

    if (p.trajectory.shifts && p.trajectory.shifts.deltas) {
      L.push(`\nBehavioral shifts (early → late half${p.trajectory.shifts.midpoint ? `, split at ${p.trajectory.shifts.midpoint}` : ""}):`);
      for (const d of p.trajectory.shifts.deltas) {
        const arrow = d.dir === "up" ? "↑" : d.dir === "down" ? "↓" : d.dir === "stable" ? "·" : "";
        L.push(`- ${d.metric}: ${formatVal(d.early, d.format)} → ${formatVal(d.late, d.format)} ${arrow}`);
      }
    }

    if (p.trajectory.topics?.length) {
      L.push(`\nTopics explored, by quarter:`);
      for (const q of p.trajectory.topics) {
        L.push(`- ${q.quarter}: ${q.themes.map((t) => `${t.name} (${t.count})`).join(", ")}`);
      }
    }

    if (p.trajectory.newVocabulary?.length) {
      L.push(`\nNew vocabulary adopted: ${p.trajectory.newVocabulary.join(", ")}`);
    }

    if (p.trajectory.principlesAdopted?.length) {
      L.push(`\nPrinciples codified:`);
      for (const pr of p.trajectory.principlesAdopted) {
        const when = pr.when ? `_${pr.when}_ — ` : "";
        L.push(`- ${when}${pr.text}`);
      }
    }
  }

  if (p.intensity) {
    const i = p.intensity;
    L.push("\n## Practice intensity");
    if (i.narrative) L.push(`\n${i.narrative}`);
    const tzNote = i.timezone && i.timezone !== "UTC" ? ` (days counted in ${i.timezone})` : "";
    L.push(`\n- Active days: ${i.activeDays} / ${i.observedDays} (${Math.round(i.activeDaysRatio * 100)}%)${tzNote}`);
    L.push(`- Median sessions per active day: ${i.medianSessionsPerActiveDay}`);
    L.push(`- Median session depth: ${counted(i.medianSessionToolCalls, "tool call")}`);
    L.push(`- Longest streak: ${counted(i.longestStreak, "day")}`);
    L.push(`- Peak day: ${counted(i.peakDayToolCalls, "tool call")}`);
    L.push(`- Cadence: ${i.cadence} · ${i.sessionShape}`);
  }

  if (p.distribution) {
    const d = p.distribution;
    L.push("\n## Work distribution");
    if (d.narrative) L.push(`\n${d.narrative}`);
    L.push(`\n- Sessions per product: median ${d.medianSessionsPerProduct} · mean ${d.meanSessionsPerProduct}`);
    L.push(`- Top 3 products: ${Math.round(d.top3Share * 100)}% of attributed sessions`);
    if (d.multiWeekProducts != null) {
      L.push(`- Products active in two or more weeks: ${d.multiWeekProducts} / ${d.products} (${Math.round(d.multiWeekShare * 100)}%)`);
    } else if (d.multiMonthProducts != null) L.push(`- Multi-month products: ${d.multiMonthProducts} / ${d.products} (${Math.round(d.multiMonthShare * 100)}%)`);
    L.push(`- Shape: ${d.shape}`);
  }

  if (p.domains?.length) {
    L.push(p.distribution ? "\n### Domains" : "\n## Domains");
    for (const d of p.domains) {
      const note = d.note ? ` — ${d.note}` : "";
      const counts = shareable ? "" : ` · ${counted(d.products, "product")} · ${counted(d.sessions, "session")}`;
      L.push(`- **${d.label}**${counts}${note}`);
    }
  }

  L.push("\n## Cognitive profile");
  if (p.cognitive.narrative) L.push(`\n${p.cognitive.narrative}`);
  if (p.cognitive.tags.length) L.push(`\nTags: ${p.cognitive.tags.join(" · ")}`);
}

const STACK_GROUPS = {
  "Languages": ["Python", "Ruby", "Go", "Rust", "Java", "Kotlin", "Swift", "PHP", "SQL", "Shell", "TypeScript", "JavaScript", "MDX", "Protobuf"],
  "Frameworks and libraries": [
    "Vue", "Svelte", "FastAPI", "Next.js/React", "NextAuth", "Anthropic SDK", "Tailwind", "shadcn/ui", "Radix UI",
    "Framer Motion", "Recharts", "TipTap (rich text)", "React-PDF", "Puppeteer (PDF)", "docx/mammoth",
    "React Hook Form", "Zod", "Prisma", "Drizzle",
  ],
  "Infrastructure and tooling": [
    "Terraform", "pytest", "Cloudflare", "Vite", "Supabase", "Postgres", "Supabase/Postgres", "Firebase/Firestore",
    "Inngest (event-driven jobs)", "Strapi (headless CMS)", "Cloudinary", "Stripe", "Resend (email)",
    "PostHog (analytics)", "OpenAI", "Google Gemini", "ElevenLabs", "Vercel", "Vitest", "Playwright (E2E)", "Turborepo (monorepo)",
  ],
};

function stack(labels, L) {
  if (!labels?.length) return;
  L.push("\n## Stack adopted\n");
  const remaining = new Set(labels);
  for (const [group, names] of Object.entries(STACK_GROUPS)) {
    const items = labels.filter((label) => names.includes(label));
    if (items.length) L.push(`- **${group}** · ${items.join(", ")}`);
    for (const item of items) remaining.delete(item);
  }
  if (remaining.size) L.push(`- **Other** · ${[...remaining].join(", ")}`);
  L.push("\n_The stack reflects files touched and current package.json dependencies. Missing folders, non-npm manifests and services used only over REST can leave gaps._");
}

function logConsistency(authenticity, L) {
  L.push("\n### Log consistency\n");
  const checks = logChecks(authenticity);
  if (!checks.length) {
    L.push("Check details unavailable.");
    return;
  }
  const label = ({ id, status }) => {
    const name = LOG_CHECKS.get(id);
    return status === "flag" ? `**${name} (flagged)**` : name;
  };
  L.push("A flagged check points to a gap or inconsistency in the logs, so some activity may be missing or out of order. These checks cannot prove authenticity.\n");
  const file = checks.find((c) => c.id === "malformed_lines");
  if (file) L.push(`- All sources · checked for ${label(file)}.`);
  const sessions = checks.filter((c) => c.id !== "malformed_lines");
  if (sessions.length) L.push(`- Full-capture sessions only · checked for ${sessions.map(label).join(", ")}.`);
  else if (authenticity.score == null) L.push("- Log consistency screen: n/a for session checks (no full-capture sessions).");
  if (!checks.some((c) => c.status === "flag")) L.push("- No anomalies flagged.");
}

function appendix(p, L, shareable) {
  L.push("\n## How this was measured");
  const v = p.volume;
  if (p.sources?.length) {
    L.push("\n### Sources\n",
      "| Source | Capture | Sessions read | Attributed | Unattributed | Headless set aside | Sub-agent set aside |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: |");
    for (const s of p.sources) {
      const source = s.backend ? `${s.source} (${s.backend})` : s.source;
      L.push(`| ${source} | ${s.captureLevel} | ${s.sessions} | ${s.attributed ?? "—"} | ${s.unattributed?.total ?? "—"} | ${s.headless ?? "—"} | ${s.subagentSessions ?? "—"} |`);
    }
    if (v.unattributed) {
      const reason = v.unattributed.total ? ` (${v.unattributed.temporaryFolder} in temporary folders)` : "";
      L.push(`\nOverall, ${counted(v.sessionsRead, "session")} read, ${v.sessions} attributed to products, ${v.unattributed.total} unattributed${reason}.`);
    }
    if (v.subagentSessions) L.push(`\n${subagentDisclosure(v.subagentSessions)} in total.`);
    if (p.sources.some((s) => s.headless)) L.push("\nHeadless runs are set aside from personal sessions. Eligible runs appear as delegated work or scheduled automations. Commit and check calls do not show whether they succeeded.");
    if (v.sessionsRead) {
      const basis = v.sessionsRead === 1 ? "the one session read" : `all ${v.sessionsRead} sessions read`;
      L.push(`\nAgent activity, CLI and MCP calls, prompting, practice intensity, trajectory and prompt length use ${basis}. Projects, work distribution and other cognitive tags use attributed sessions.`);
    }
  }
  logConsistency(p.authenticity, L);
  if (p.shortRetentionMachines) L.push(`\n${retentionNotice(p.shortRetentionMachines, v.machines)}`);
  L.push("\nCounts cover only this window. They are lower bounds: logs rotate and sessions can be pruned.");
  if (p.sources?.length && (v.machines ?? 1) === 1) L.push("Work done on other machines is not in this profile.");
  if (p.otherProjects.length) {
    L.push("\n### Other projects (inventory)\n");
    for (const o of p.otherProjects) {
      L.push(`- ${o.type.join(" · ")} · ${span(o)}${o.delegated ? " · " + counted(o.delegated.runs, "delegated run") : ""}${repoTag(o, shareable)}`);
      if (o.automations) L.push(`  - Scheduled · ${automationLine(o.automations)}`);
    }
  }
}

export function renderMarkdown(p, { shareable = false } = {}) {
  const c = p.contact || {};
  const L = [`# Agentic profile${c.name ? ` — ${c.name}` : ""}`];
  const meta = (shareable ? [c.status] : [c.status, c.email, c.city]).filter(Boolean).join(" · ");
  if (meta) L.push(meta);
  const { from, to, days } = p.window;
  const duration = days ? ` (${days} days)` : "";
  L.push(`\nWindow: ${from?.slice(0, 10) ?? "n/a"} → ${to?.slice(0, 10) ?? "n/a"}${duration} · Machines read: ${p.volume.machines ?? 1}.`);
  if (p.summary) L.push(`\n${p.summary}`);
  keyNumbers(p, L);
  agentUsage(p, L);
  representativeProjects(p, L, shareable);
  activity(p, L, shareable);
  stack(p.stackAdopted, L);
  appendix(p, L, shareable);
  return L.join("\n") + "\n";
}

function formatVal(v, fmt) {
  if (v == null) return "n/a";
  if (fmt === "percent") return `${Math.round(v * 100)}%`;
  if (fmt === "ratio") return typeof v === "number" ? v.toFixed(2) : String(v);
  return String(v);
}

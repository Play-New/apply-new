// playnew-profile/v1: one source of truth (JSON) + a deterministic Markdown
// render. Structured facts come from the digest/fingerprint/forensics; the
// prose fields come from the narrative step. The Markdown is just a view, so
// human and agent never diverge.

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

// "Recent" = last 2 months of the candidate's own window, not a fixed date.
// Returns a "YYYY-MM" cutoff or null if the projects don't carry a usable end.
function recencyCutoff(projects) {
  const tos = projects.map((p) => p.to).filter(Boolean).sort();
  if (!tos.length) return null;
  const [y, m] = tos.at(-1).split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m)) return null;
  const d = new Date(Date.UTC(y, m - 1 - 2, 1)); // 2 months before the last end
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

const isRecent = (p, recentSince) => !!(recentSince && p.to && p.to >= recentSince);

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
    sessions: max((p) => p.sessions || 0),
    commits: max((p) => p.landing?.commits || 0),
    mutations: max((p) => p.mutations || 0),
    span: max(spanMonths),
  };
}

// Composite significance in roughly [0,1]. No recency or diversity here — those
// are applied at selection time so the same score drives adaptiveCount cleanly.
function significance(p, nrm) {
  let s =
    W.sessions * ((p.sessions || 0) / nrm.sessions) +
    W.commits * ((p.landing?.commits || 0) / nrm.commits) +
    W.mutations * ((p.mutations || 0) / nrm.mutations) +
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

function cognitiveTags(projects, fingerprint) {
  const tags = [];
  const totalCommits = projects.reduce((n, p) => n + (p.landing.commits || 0), 0);
  const totalReverts = projects.reduce((n, p) => n + (p.landing.reverts || 0), 0);
  const totalDeleg = projects.reduce((n, p) => n + (p.delegation || 0), 0);
  const checks = projects.filter((p) => p.landing.checksRun).length;
  const rms = projects.map((p) => p.researchToMutation).filter((x) => x != null);
  const avgRM = rms.length ? rms.reduce((a, b) => a + b, 0) / rms.length : 0;

  if (avgRM > 2) tags.push("research-first");
  if ((fingerprint?.style?.medianPromptWords || 0) >= 25) tags.push("decomposer");
  if (totalDeleg >= 15) tags.push("orchestrator");
  if (projects.length && checks >= projects.length / 2) tags.push("verification-heavy");
  if (totalCommits > 20 && totalReverts / Math.max(totalCommits, 1) < 0.1) tags.push("risk-calibrated");
  return tags;
}

// --- sources ------------------------------------------------------------------

// Capture level per source. "full" = tamper-evident records the forensic
// screen can actually verify (request ids, signatures, usage shapes);
// "structural" = well-formed session data with no verification story.
// Unknown sources default to structural — honesty about what we can't verify.
const CAPTURE_LEVEL = { "claude-code": "full" };

// Per-source coverage summary for the profile: which sources were read, at
// what capture level, how many sessions each contributed, over which months.
// Counts here are CAPTURE counts (everything read, ephemeral included), so
// they are an upper bound on what enters the profile — and the profile's own
// window/counts stay lower bounds of the candidate's real activity, because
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
    captureLevel: CAPTURE_LEVEL[e.source] ?? "structural",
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

export function profileWindow(projects) {
  const froms = projects.map((p) => p.from).filter(Boolean).sort();
  const tos = projects.map((p) => p.to).filter(Boolean).sort();
  return { from: froms[0] || null, to: tos.at(-1) || null };
}

export function assembleProfile({ contact, projects, narrative, fingerprint, forensics, manifestHash, trajectory, groundedness, aiRelationship, agenticLiteracy, connectedTools, intensity, distribution, sources, machines }) {
  const selected = projects.filter((p) => p.selected);
  const others = projects.filter((p) => !p.selected);
  const subagentSessions = (sources ?? []).reduce((n, s) => n + (s.subagentSessions ?? 0), 0);
  const nById = (i) => narrative?.projects?.find((x) => x.id === `p${i + 1}`) || {};

  return {
    schema: "playnew-profile/v1",
    generatedAt: new Date().toISOString(),
    // The candidate's only declared identity. No surname in v1.
    contact: contact && typeof contact === "object" ? contact : { name: contact || null },
    window: profileWindow(projects),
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
      did: nById(i).did || null,
      whyRepresentative: nById(i).why_representative || null,
      tech: p.tech,
      landing: p.landing,
      metrics: { researchToMutation: p.researchToMutation, delegation: p.delegation, orchestration: p.orchestration || null },
      artifact: null, // candidate opt-in
    })),
    otherProjects: others.map((p) => ({
      repoLabel: p.repo || null,
      type: p.type, span: { from: p.from, to: p.to }, sessions: p.sessions, includedBy: "tool:inventory",
    })),
    cognitive: { tags: cognitiveTags(projects, fingerprint), narrative: narrative?.cognitive?.narrative || null },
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

export const subagentDisclosure = (n) => `${n} sub-agent session${n === 1 ? "" : "s"} set aside`;

function sessionDisclosure(read, attributed, skipped) {
  const count = `${read} session${read === 1 ? "" : "s"} read`;
  if (!skipped) return count;
  const reason = skipped.total ? ` (${skipped.temporaryFolder} in temporary folders)` : "";
  return `${count}, ${attributed} attributed to products, ${skipped.total} unattributed${reason}`;
}

const land = (l) =>
  `commits ${l.commits} · reverts ${l.reverts} · churn ${l.revertChurn}${l.checksRun ? " · checks run" : ""}`;

// The part of the report Play New reads first: how the person uses coding
// agents, before anything about their projects.
function agentUsage(p, L, basis) {
  const a = p.agenticLiteracy;
  const r = p.aiRelationship;
  const tools = p.connectedTools;
  if (!a && !r && !tools) return;
  const sum = (k) => (p.projects ?? []).reduce((n, x) => n + (Number(x.metrics?.orchestration?.[k]) || 0), 0);
  L.push(`\n## How they use coding agents`);
  if (basis && (a || tools)) L.push(`Agent activity and MCP calls draw on ${basis}.`);
  if (a) {
    const u = a.uses;
    L.push(`\n### Primitives`);
    L.push(`- Plans first (plan mode): ${a.designs.plansFirst} · task tracking: ${a.designs.subtaskTracking + u.taskTrackingEvents} · clarifying questions: ${a.designs.clarifies}`);
    L.push(`- Built-in slash commands: ${u.builtinSlashInvocations}`);
    L.push(`- MCP: ${u.publicMcp.servers} public servers (${u.publicMcp.calls} calls) · ${u.customMcp.servers} custom servers, ${u.customMcp.tools} tools (${u.customMcp.calls} calls)`);
    L.push(`\n### Customization`);
    L.push(`- Custom skills and commands used: ${u.customSkillsCommands.distinct} distinct, ${u.customSkillsCommands.invocations} invocations${u.skillInvocations != null ? ` · skills invoked by the agent: ${u.skillInvocations}` : ""}`);
    L.push(`- Authored: ${a.builds.skillsAuthored} skills · ${a.builds.commandsAuthored} commands · ${a.builds.agentsAuthored} agents · ${a.builds.hooksEdited} hook files · ${a.builds.projectMemoryFiles} memory files (CLAUDE.md, AGENTS.md)`);
    L.push(`\n### Orchestration`);
    L.push(`- Sub-agent delegations: ${u.subagentDelegations}${u.agentMessages != null ? ` · agent messages: ${u.agentMessages} · background tasks: ${u.backgroundTasks} · workflows: ${u.workflows}` : ""}`);
    if (u.headlessRuns) L.push(`- Headless agent runs: ${u.headlessRuns.runs} from ${u.headlessRuns.folders} folders · up to ${u.headlessRuns.peakParallel} at once`);
    L.push(`- Agents launched from the shell (representative projects): ${sum("dispatchCommands")}`);
    if (a.narrative) L.push(`\n${a.narrative}`);
  }
  if (tools) {
    L.push(`\n### Connected tools`);
    const g = tools.github;
    if (g) {
      L.push(`- GitHub PRs created in the window · ${g.opened} opened by the candidate, ${g.merged} of those merged in the window · ${g.reviewed} reviewed by the candidate (review date unknown)`);
      L.push(`- GitHub commits authored · ${g.commits} total · ${g.agentCoauthored} matching an agent co-author phrase`);
    }
    for (const [server, row] of Object.entries(tools.mcp)) {
      L.push(`- MCP ${server} · ${row.calls} calls · ${row.reads} reads · ${row.writes} writes`);
    }
    L.push(`- Custom MCP servers · ${tools.customCalls} calls`);
    for (const [name, n] of Object.entries(tools.cli ?? {})) {
      L.push(`- CLI ${name} · ${n} call${n === 1 ? "" : "s"}`);
    }
  }
  if (r) {
    L.push(`\n### Prompting`);
    if (basis) L.push(`Prompt analysis covers ${basis}.`);
    L.push(`${r.directing}% directing · ${r.coThinking}% co-thinking · ${r.mode}`);
    if (r.narrative) L.push(r.narrative);
  }
}

function logConsistency(authenticity, L) {
  const checks = logChecks(authenticity);
  if (!checks.length) {
    L.push("Log consistency · Check details unavailable.");
    return;
  }
  const label = ({ id, status }) => {
    const name = LOG_CHECKS.get(id);
    return status === "flag" ? `**${name} (flagged)**` : name;
  };
  L.push("\n**Log consistency** · These checks cannot prove authenticity.");
  const file = checks.find((c) => c.id === "malformed_lines");
  if (file) L.push(`- All sources · checked for ${label(file)}.`);
  const sessions = checks.filter((c) => c.id !== "malformed_lines");
  if (sessions.length) L.push(`- Full-capture sessions only · checked for ${sessions.map(label).join(", ")}.`);
  else if (authenticity.score == null) L.push("- Log consistency screen: n/a for session checks (no full-capture sessions).");
  if (!checks.some((c) => c.status === "flag")) L.push("- No anomalies flagged.");
  L.push("");
}

export function renderMarkdown(p, { shareable = false } = {}) {
  const L = [];
  const basis = !p.volume.unattributed?.total ? null
    : p.volume.sessionsRead === 1 ? "the one session read" : `all ${p.volume.sessionsRead} sessions read`;
  const c = p.contact || {};
  L.push(`# Agentic profile${c.name ? ` — ${c.name}` : ""}`);
  const meta = (shareable ? [c.status] : [c.email, c.city, c.status]).filter(Boolean).join(" · ");
  if (meta) L.push(meta);
  L.push(
    `${basis ? "Product window" : "Window"}: ${p.window.from ?? "n/a"} → ${p.window.to ?? "n/a"} · ${p.volume.sessions} sessions · ${p.volume.instructions} instructions · ${p.volume.products} products`,
  );
  logConsistency(p.authenticity, L);
  if (p.sources?.length) {
    const src = p.sources
      .map((s) => [
        `${s.source} (${s.captureLevel} capture${s.backend ? `, ${s.backend}` : ""}) · ${sessionDisclosure(s.sessions, s.attributed, s.unattributed)}`,
        s.headless && `${s.headless} headless runs set aside`,
        s.subagentSessions && subagentDisclosure(s.subagentSessions),
      ].filter(Boolean).join(", "))
      .join(" · ");
    L.push(`Sources: ${src}`);
    if (p.volume.unattributed) L.push(`Overall, ${sessionDisclosure(p.volume.sessionsRead, p.volume.sessions, p.volume.unattributed)}.`);
    if (p.volume.subagentSessions) L.push(`${subagentDisclosure(p.volume.subagentSessions)} in total.`);
    L.push(`Window and counts are lower bounds: logs rotate and old sessions are pruned.`);
    L.push(p.volume.machines > 1
      ? `Machines read: ${p.volume.machines}.`
      : `Machines read: 1. Work done on other machines is not in this profile.`);
  }
  if (p.summary) L.push(`\n${p.summary}`);
  agentUsage(p, L, basis);

  if (p.domains?.length) {
    L.push(`\n## Domains`);
    for (const d of p.domains) {
      const note = d.note ? ` — ${d.note}` : "";
      const counts = shareable ? "" : ` · ${d.products} products · ${d.sessions} sessions`;
      L.push(`- **${d.label}**${counts}${note}`);
    }
  }

  L.push(`\n## Representative projects`);
  for (const pr of p.projects) {
    const headTail = !shareable && pr.repoLabel ? ` _(${pr.id} — ${pr.repoLabel})_` : ` _(${pr.id})_`;
    L.push(`\n### ${pr.domain || "(domain)"}  ·  ${pr.type.join(" · ")}${headTail}`);
    L.push(`${pr.span.from ?? "n/a"}→${pr.span.to ?? "n/a"} · ${pr.sessions} sessions · ${land(pr.landing)}`);
    if (pr.tech.length) L.push(`stack: ${pr.tech.join(", ")}`);
    // The orchestration data candidate.json submits, on the human review
    // surface too. Rendered only when it says something (multi-tool, dispatch
    // or delegation counts) — a single-tool zero line is noise, and the exact
    // payload stays inspectable via submit --dry-run.
    const o = pr.metrics?.orchestration;
    if (o && (o.toolCount >= 2 || o.dispatchCommands > 0 || o.delegation > 0)) {
      const bits = [];
      const tools = Object.entries(o.tools ?? {}).map(([k, v]) => `${k} ${v}`).join(" + ");
      if (o.toolCount >= 2 && tools) {
        bits.push(`sessions by tool: ${tools}${o.toolOverlap === false ? " (different periods)" : ""}`);
      }
      if (o.dispatchCommands > 0) bits.push(`${o.dispatchCommands} agent dispatches`);
      if (o.delegation > 0) bits.push(`${o.delegation} sub-agent delegations`);
      L.push(`orchestration: ${bits.join(" · ")}`);
    }
    if (pr.did) L.push(pr.did);
    if (pr.whyRepresentative) L.push(`_why representative:_ ${pr.whyRepresentative}`);
    L.push(`artifact: ${pr.artifact ? pr.artifact.label : "— (none attached)"}`);
  }

  if (p.otherProjects.length) {
    L.push(`\n## Other projects (inventory)`);
    for (const o of p.otherProjects) {
      const tag = !shareable && o.repoLabel ? ` _(${o.repoLabel})_` : "";
      L.push(`- ${o.type.join(" · ")} · ${o.span.from ?? "n/a"}→${o.span.to ?? "n/a"} · ${o.sessions} sess${tag}`);
    }
  }

  L.push(`\n## Cognitive profile`);
  if (basis) L.push(`Prompt length draws on ${basis}. Other tags use attributed sessions.`);
  if (p.cognitive.tags.length) L.push(`tags: ${p.cognitive.tags.join(" · ")}`);
  if (p.cognitive.narrative) L.push(p.cognitive.narrative);



  if (p.intensity) {
    const i = p.intensity;
    L.push(`\n## Practice intensity`);
    if (basis) L.push(`Activity uses timestamps from ${basis}.`);
    const tzNote = i.timezone && i.timezone !== "UTC" ? ` (days counted in ${i.timezone})` : "";
    L.push(`- Active days: ${i.activeDays} / ${i.observedDays} (${Math.round(i.activeDaysRatio * 100)}%)${tzNote}`);
    L.push(`- Median sessions per active day: ${i.medianSessionsPerActiveDay}`);
    L.push(`- Median session depth: ${i.medianSessionToolCalls} tool calls`);
    L.push(`- Longest streak: ${i.longestStreak} consecutive days`);
    L.push(`- Peak day: ${i.peakDayToolCalls} tool calls`);
    L.push(`Cadence: ${i.cadence} · ${i.sessionShape}`);
    if (i.narrative) L.push(`\n${i.narrative}`);
  }

  if (p.distribution) {
    const d = p.distribution;
    L.push(`\n## Work distribution`);
    L.push(`- Sessions per product: median ${d.medianSessionsPerProduct} · mean ${d.meanSessionsPerProduct}`);
    L.push(`- Top 3 products: ${Math.round(d.top3Share * 100)}% of attributed sessions`);
    L.push(`- Multi-month products: ${d.multiMonthProducts} / ${d.products} (${Math.round(d.multiMonthShare * 100)}%)`);
    L.push(`Shape: ${d.shape}`);
    if (d.narrative) L.push(`\n${d.narrative}`);
  }



  // Trajectory: what changed strategically over the window. Numbers first, then
  // the LLM narrative, then the principles the candidate codified for themselves.
  if (p.trajectory) {
    L.push(`\n## Trajectory`);
    if (basis) L.push(`Changes over time draw on ${basis}.`);
    if (p.trajectory.narrative) L.push(p.trajectory.narrative);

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

  if (p.stackAdopted?.length) {
    L.push(`\n## Stack adopted`);
    L.push(p.stackAdopted.join(", "));
    // Disclosed boundaries — detection reads package.json + touched files, never
    // .env: (1) deps reflect the repo as it stands now, not at session time;
    // (2) npm manifests only — no pyproject/requirements; (3) deps are absent if
    // the project folder no longer exists; (4) REST-only services (an API key,
    // no package) are not auto-detected.
    L.push(`_Stack as currently declared in the repo: from package.json dependencies (npm manifests only) and the files touched. Dependencies are unavailable if the project folder no longer exists, and services used only over REST (no package) are not auto-detected._`);
  }

  return L.join("\n") + "\n";
}

function formatVal(v, fmt) {
  if (v == null) return "n/a";
  if (fmt === "percent") return `${Math.round(v * 100)}%`;
  if (fmt === "ratio") return typeof v === "number" ? v.toFixed(2) : String(v);
  return String(v);
}

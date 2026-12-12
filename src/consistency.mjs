// Pre-submit consistency: the profile's deterministic claims, re-checked.
//
// Groundedness (groundedness.mjs) checks that the PROSE tracks the structured
// data. It cannot catch a coherent tamper: edit the structured numbers AND the
// prose together and groundedness still passes. These checks close that gap
// with two layers:
//
//  1. STRUCTURE (no logs needed): internal invariants that any honestly
//     generated profile satisfies exactly — projects + otherProjects sum to
//     volume, scores stay in range. The same invariants are re-checked
//     server-side at intake, so editing them client-side buys nothing.
//  2. LOGS: re-read the logs at submit time and re-derive the facts. The logs
//     are the ground truth the profile claims to describe, and they only ever
//     grow between generation and submission (until retention pruning kicks
//     in). A profile that claims MORE than the logs contain is either tampered
//     or describes logs that were since pruned. Either way: regenerate.
//
// Honest limit, stated plainly: everything here runs on the candidate's
// machine, on the candidate's data. It is a screen, not proof — the same
// stance as the authenticity score. The durable backstop is the intake
// re-computing groundedness and structure on the received JSON.

import { computeDistribution } from "./distribution.mjs";
import { connectedEntries } from "./agentic-literacy.mjs";
import { DAY_MS, validWindow } from "./window.mjs";
import { sessionTotals } from "./profile.mjs";

function checkSessionSplit(sources, vol, issues) {
  // Older profiles only reported sessions read per source and sessions per product.
  if (vol.sessionsRead == null && vol.unattributed == null &&
      !sources.some((s) => s.attributed != null || s.unattributed != null)) return;
  const count = (n) => Number.isSafeInteger(n) && n >= 0;
  const seen = new Set();
  let attributed = 0;
  for (const s of sources) {
    if (seen.has(s.source)) issues.push(`Duplicate session counts for ${s.source}`);
    seen.add(s.source);
    if (!count(s.sessions) || !count(s.attributed) || !count(s.unattributed?.total) ||
        s.unattributed.total !== s.unattributed.temporaryFolder ||
        s.sessions !== s.attributed + s.unattributed.total) {
      issues.push(`${s.source}: sessions read must equal attributed sessions plus those in temporary folders`);
      return;
    }
    attributed += s.attributed;
  }
  const totals = sessionTotals(sources);
  if (!sources.length || !count(vol.sessionsRead) || vol.sessionsRead !== totals.sessionsRead || vol.sessions !== attributed ||
      vol.unattributed?.total !== totals.unattributed.total ||
      vol.unattributed?.temporaryFolder !== totals.unattributed.temporaryFolder) {
    issues.push("volume.sessionsRead, volume.sessions and volume.unattributed must match the source totals");
  }
}

export function assessStructure(profile) {
  const issues = [];
  const projects = profile?.projects ?? [];
  const others = profile?.otherProjects ?? [];
  const vol = profile?.volume ?? {};

  const products = projects.length + others.length;
  if (vol.products != null && products !== vol.products) {
    issues.push(`volume.products is ${vol.products} but the profile lists ${products} projects (${projects.length} representative + ${others.length} inventory)`);
  }

  const sessions = [...projects, ...others].reduce((n, p) => n + (Number(p.sessions) || 0), 0);
  if (vol.sessions != null && sessions !== vol.sessions) {
    issues.push(`volume.sessions is ${vol.sessions} but per-project sessions sum to ${sessions}`);
  }

  const sources = Array.isArray(profile?.sources) ? profile.sources : [];
  if (sources.length) {
    const captured = sources.reduce((n, s) => n + (Number(s.sessions) || 0), 0);
    if (vol.sessions != null && vol.sessions > captured) {
      issues.push(`volume.sessions is ${vol.sessions} but the sources block records only ${captured} sessions read`);
    }
  }
  checkSessionSplit(sources, vol, issues);
  const subagents = sources.reduce((n, s) => n + (Number(s.subagentSessions) || 0), 0);
  if ((vol.subagentSessions ?? 0) !== subagents) {
    issues.push(`volume.subagentSessions is ${vol.subagentSessions ?? 0} but the sources sum to ${subagents}`);
  }

  // Day-count invariant: a day cannot be active outside the observed window.
  // Both counts bucket in the same recorded timezone since #8, so this holds
  // by construction in honest output — a violation means a hand-edit.
  const it = profile?.intensity;
  if (profile.window?.days != null && it && it.observedDays !== profile.window.days) {
    issues.push("intensity.observedDays must match the profile window");
  }
  if (it?.activeDays != null && it?.observedDays != null && Number(it.activeDays) > Number(it.observedDays)) {
    issues.push(`intensity.activeDays is ${it.activeDays} but the observed window is only ${it.observedDays} days`);
  }

  // Orchestration invariants (per project, when the block is present). The
  // orchestration counts are citable in prose (groundedness pools them), so
  // they need the same tamper posture as sessions: every one re-derives from
  // data already in the profile, and an edit that inflates one breaks an
  // equality it cannot also fix. Per-CLI session counts sum to the project's
  // sessions (each session is tagged exactly once), toolCount re-derives from
  // the split ("unknown" is not a distinct CLI), and the two delegation
  // copies agree.
  for (const p of projects) {
    const o = p?.metrics?.orchestration;
    if (!o) continue;
    const tools = o.tools ?? {};
    const toolSum = Object.values(tools).reduce((n, v) => n + (Number(v) || 0), 0);
    if (p.sessions != null && toolSum !== Number(p.sessions)) {
      issues.push(`${p.id}: orchestration.tools sums to ${toolSum} sessions but the project claims ${p.sessions}`);
    }
    // A tools entry with no sessions never touched the product — it can only
    // exist to pad toolCount into a phantom fan-out claim (the sum invariant
    // alone tolerates a smuggled zero).
    for (const [tool, v] of Object.entries(tools)) {
      if (!(Number(v) >= 1)) {
        issues.push(`${p.id}: orchestration.tools.${tool} is ${v} — a CLI with no sessions cannot have touched the product`);
      }
    }
    const knownTools = Object.keys(tools).filter((k) => k !== "unknown").length;
    const derivedCount = Math.max(knownTools, 1);
    if (o.toolCount != null && Number(o.toolCount) !== derivedCount) {
      issues.push(`${p.id}: orchestration.toolCount is ${o.toolCount} but the tools split re-derives ${derivedCount}`);
    }
    if (o.delegation != null && p.metrics?.delegation != null && Number(o.delegation) !== Number(p.metrics.delegation)) {
      issues.push(`${p.id}: metrics.delegation is ${p.metrics.delegation} but orchestration.delegation says ${o.delegation}`);
    }
  }

  const auth = profile?.authenticity?.score;
  if (auth != null && (auth < 0 || auth > 100)) issues.push(`authenticity.score out of range: ${auth}`);
  const ground = profile?.groundedness?.score;
  if (ground != null && (ground < 0 || ground > 100)) issues.push(`groundedness.score out of range: ${ground}`);

  return { issues };
}

const headlessCounts = Object.entries({
  delegated: ["runs", "commits", "editedFiles", "checksRun"],
  automations: ["count", "runs"],
});

function validWork(d, fields) {
  const month = (v) => v == null || (typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v));
  return typeof d === "object" && !Array.isArray(d) &&
    fields.every((key) => d[key] == null || (key === "checksRun" ? typeof d[key] === "boolean"
      : Number.isSafeInteger(d[key]) && d[key] >= 0)) &&
    month(d.from) && month(d.to) && (!d.from || !d.to || d.from <= d.to);
}

function addHeadlessWork(row, project, issues) {
  for (const [kind, fields] of headlessCounts) {
    const d = project[kind];
    if (d == null) continue;
    if (issues && !validWork(d, fields)) {
      issues.push(`${project.id ?? "inventory"}: invalid ${kind === "delegated" ? "delegated work" : kind}`);
      continue;
    }
    const sum = row[kind] ??= {};
    for (const key of fields) sum[key] = (sum[key] ?? 0) + Number(d[key] ?? 0);
    if (d.from && (!sum.from || d.from < sum.from)) sum.from = d.from;
    if (d.to && (!sum.to || d.to > sum.to)) sum.to = d.to;
  }
}

// The submit gate, as one pure function so every consumer (submit --yes,
// submit --dry-run) blocks on exactly the same conditions. An UNSCORED
// groundedness (fewer than 4 checkable anchors in the prose) blocks like a
// low one: prose the screen cannot check at all must not pass the gate that
// exists to check prose — the intake flags the same case server-side.
// No bypass: a check that cannot run blocks, and so do logs that hold no
// session, since then nothing was re-derived.
export function submitBlockers({ profile, now = Date.now(), issues = [], groundedness = null, sessions = 0 } = {}) {
  if (!validWindow(profile?.window) || profile.generatedAt !== profile.window.to ||
      now - Date.parse(profile.generatedAt) > 2 * DAY_MS) return [{ kind: "regenerate" }];
  if (!(sessions > 0)) return [{ kind: "no-logs" }];
  const blockers = [];
  if (issues.length) blockers.push({ kind: "consistency", count: issues.length });
  const score = groundedness?.score;
  if (score == null) blockers.push({ kind: "groundedness-unscored" });
  else if (score < 60) blockers.push({ kind: "groundedness-low", score });
  return blockers;
}

// digestProjects: the per-repo clusters re-derived from the logs right now
// (buildDigest(readClaudeCode(root)).projects). Profile projects are matched
// by repoLabel — present locally until submit strips it from the payload. A
// project whose repoLabel was removed by hand cannot be checked, so it is an
// issue and blocks the submit.
//
// opts.intensity: the practice-intensity block re-derived from the logs in the
// profile's RECORDED timezone (computeIntensity(parsed, { tz: profile.intensity
// .timezone })) — never the machine zone, or a candidate who generated with
// --tz Europe/Rome and submits from a CI box would be flagged for the bucketing
// difference, not for any real excess.
// Two repositories may share a folder name, and so a label. A claim under that
// label is checked against the sum of every product carrying it: the gate is
// one-directional, so a sum keeps it sound and keeps labels stable when a
// second repository with the same name appears.
function byLabel(digestProjects) {
  const out = new Map();
  for (const p of digestProjects ?? []) {
    const d = out.get(p.repo);
    if (!d) {
      const { delegated, automations, ...copy } = structuredClone(p);
      addHeadlessWork(copy, { delegated, automations });
      out.set(p.repo, copy);
      continue;
    }
    addHeadlessWork(d, p);
    d.sessions = (d.sessions || 0) + (p.sessions || 0);
    d.landing = { ...d.landing, commits: (d.landing?.commits || 0) + (p.landing?.commits || 0) };
    const a = d.orchestration, b = p.orchestration;
    if (a && b) {
      a.dispatchCommands = (a.dispatchCommands || 0) + (b.dispatchCommands || 0);
      a.delegation = (a.delegation || 0) + (b.delegation || 0);
      for (const [tool, n] of Object.entries(b.tools ?? {})) a.tools[tool] = (a.tools[tool] || 0) + n;
      if (b.toolOverlap === true) a.toolOverlap = true;
    } else if (b) {
      d.orchestration = structuredClone(b);
    }
  }
  return out;
}

export function assessAgainstLogs(profile, digestProjects, opts = {}) {
  const issues = [];
  const warnings = [];
  const byRepo = byLabel(digestProjects);

  // The gate is one-directional: claims must not EXCEED the logs. Ongoing use
  // only grows the logs, so excess claims have exactly two causes — the logs
  // were pruned after generation (Claude Code's cleanup ages out old
  // sessions), or the file was inflated by hand. Counting them separately
  // lets submit name the common, innocent cause and prescribe the fix.
  // One more innocent cause: a new run can move earlier delegated runs into an
  // automation, so delegated counts can shrink; regenerating fixes it too.
  let excessClaims = 0;
  let delegatedExcess = 0;
  const excess = (msg, kind) => {
    issues.push(msg);
    excessClaims++;
    if (kind === "delegated") delegatedExcess++;
  };

  const vol = profile?.volume ?? {};
  if (opts.sources) {
    const fresh = new Map(opts.sources.map((s) => [s.source, s]));
    const check = (field, n, actual = 0) => {
      if (n > actual) excess(`${field} claims ${n}, logs show ${actual}`);
    };
    const checkReasons = (field, claimed, actual) => {
      check(`${field}.unattributed.total`, claimed?.total, actual?.total);
      check(`${field}.unattributed.temporaryFolder`, claimed?.temporaryFolder, actual?.temporaryFolder);
    };
    const totals = sessionTotals(opts.sources);
    check("volume.sessionsRead", vol.sessionsRead, totals.sessionsRead);
    checkReasons("volume", vol.unattributed, totals.unattributed);
    for (const s of profile?.sources ?? []) {
      const current = fresh.get(s.source);
      check(`${s.source}.sessions`, s.sessions, current?.sessions);
      check(`${s.source}.attributed`, s.attributed, current?.attributed);
      checkReasons(s.source, s.unattributed, current?.unattributed);
    }
  }
  if (opts.connectedTools && profile?.connectedTools) {
    const fresh = new Map(connectedEntries(opts.connectedTools));
    for (const [field, n] of connectedEntries(profile.connectedTools)) {
      // An unavailable GitHub read drops the entire block from the rebuilt payload.
      if (field.startsWith("github.") && !opts.connectedTools.github) continue;
      const actual = fresh.get(field) ?? 0;
      if (n > actual) excess(`connectedTools.${field} claims ${n}, current count is ${actual}`);
    }
  }

  if (profile.distribution) {
    const distribution = computeDistribution(digestProjects, profile.window);
    for (const key of ["multiWeekProducts", "multiWeekShare"]) {
      const actual = distribution?.[key] ?? 0;
      if (profile.distribution[key] > actual) excess(`distribution.${key} claims ${profile.distribution[key]}, logs show ${actual}`);
    }
  }

  const totalSessions = (digestProjects ?? []).reduce((n, p) => n + (p.sessions || 0), 0);
  const totalInstructions = (digestProjects ?? []).reduce((n, p) => n + (p.userMessages || 0), 0);
  if (vol.products != null && vol.products > (digestProjects?.length ?? 0)) {
    excess(`profile claims ${vol.products} products but the logs contain ${digestProjects?.length ?? 0}`);
  }
  if (vol.sessions != null && vol.sessions > totalSessions) {
    excess(`profile claims ${vol.sessions} sessions but the logs contain ${totalSessions}`);
  }
  if (vol.instructions != null && vol.instructions > totalInstructions) {
    // userMessages is text-filter-derived (framework-injected reminders, tool
    // dumps, and attached-file wrappers are stripped before counting), so a
    // tool update that widens the filter shrinks the re-derivation on
    // unchanged logs — the same innocent third cause dispatchCommands has
    // below. The message names it; the remedy is the same either way:
    // regenerate.
    excess(`profile claims ${vol.instructions} instructions but the logs contain ${totalInstructions} (framework-injected text filtering may also have changed in an update — regenerate)`);
  }

  // Rows sharing a label are checked together: their summed claims against
  // the summed logs, so two rows cannot both claim one repository's work.
  const claims = new Map();
  const inventory = (profile?.otherProjects ?? []).filter((p) => p.delegated != null || p.automations != null);
  for (const p of [...(profile?.projects ?? []), ...inventory]) {
    const id = p.id ?? "inventory";
    if (!p.repoLabel) {
      issues.push(`${id}: repoLabel removed, so its claims cannot be re-verified against the logs`);
      continue;
    }
    const c = claims.get(p.repoLabel) ?? { ids: [], sessions: 0, commits: 0, orch: null };
    claims.set(p.repoLabel, c);
    c.ids.push(id);
    addHeadlessWork(c, p, issues);
    c.sessions += Number(p.sessions) || 0;
    c.commits += Number(p.landing?.commits) || 0;
    const co = p.metrics?.orchestration;
    if (co) {
      const o = c.orch ??= { dispatchCommands: 0, delegation: 0, tools: {}, toolOverlap: false };
      o.dispatchCommands += Number(co.dispatchCommands) || 0;
      o.delegation += Number(co.delegation) || 0;
      for (const [tool, n] of Object.entries(co.tools ?? {})) o.tools[tool] = (o.tools[tool] || 0) + (Number(n) || 0);
      if (co.toolOverlap === true) o.toolOverlap = true;
    }
  }

  for (const [label, c] of claims) {
    const who = `${c.ids.join(", ")} (${label})`;
    const d = byRepo.get(label);
    if (!d) {
      issues.push(`${who}: no such project in the logs`);
      continue;
    }
    if (c.sessions > (d.sessions || 0)) {
      excess(`${who}: claims ${c.sessions} sessions, logs show ${d.sessions}`);
    }
    if (c.commits > (d.landing?.commits || 0)) {
      excess(`${who}: claims ${c.commits} commits, logs show ${d.landing?.commits ?? 0}`);
    }
    for (const [kind, fields] of headlessCounts) {
      const claim = c[kind];
      if (!claim) continue;
      const actual = d[kind] ?? {};
      for (const key of fields) {
        if (claim[key] > (actual[key] ?? 0)) {
          excess(`${who}: ${kind}.${key} claims ${claim[key]}, logs show ${actual[key] ?? 0}`, kind);
        }
      }
      if (claim.from && (!actual.from || claim.from < actual.from)) excess(`${who}: ${kind}.from precedes the logs`, kind);
      if (claim.to && (!actual.to || claim.to > actual.to)) excess(`${who}: ${kind}.to exceeds the logs`, kind);
    }
    // Orchestration counts, same one-directional gate. dispatchCommands is
    // matcher-derived, so a tool update that tightens dispatch detection also
    // shrinks the re-derivation on unchanged logs: the remedy is regenerate.
    const co = c.orch;
    const dor = d.orchestration;
    if (co && dor) {
      if (co.dispatchCommands > (dor.dispatchCommands || 0)) {
        excess(`${who}: claims ${co.dispatchCommands} agent dispatches, logs re-derive ${dor.dispatchCommands ?? 0} (dispatch detection may also have changed in an update — regenerate)`);
      }
      for (const [tool, n] of Object.entries(co.tools)) {
        if (n > (dor.tools?.[tool] || 0)) {
          excess(`${who}: claims ${n} sessions via ${tool}, logs show ${dor.tools?.[tool] ?? 0}`);
        }
      }
      if (co.delegation > (dor.delegation || 0)) {
        excess(`${who}: claims ${co.delegation} sub-agent delegations, logs show ${dor.delegation ?? 0}`);
      }
      // Ongoing use only flips toolOverlap false -> true, and that flip turns
      // "migration" prose into "concurrent fan-out": a hand-edit worth a gate.
      if (co.toolOverlap === true && dor.toolOverlap === false) {
        excess(`${who}: claims concurrent multi-CLI use (toolOverlap true) but the logs re-derive disjoint eras`);
      }
    }
  }

  // Headless runs set aside per source (opts.headless, from readAllSources):
  // citable by the prose, so a hand-inflated count must not survive submit.
  if (opts.headless) {
    for (const s of profile?.sources ?? []) {
      const derived = opts.headless[s.source] ?? 0;
      if ((Number(s.headless) || 0) > derived) {
        excess(`${s.source}: claims ${s.headless} headless runs, logs show ${derived}`);
      }
    }
  }

  if (opts.subagentIds) {
    const total = Object.values(opts.subagentIds).reduce((n, ids) => n + ids.length, 0);
    if (vol.subagentSessions > total) {
      excess(`profile claims ${vol.subagentSessions} sub-agent sessions, logs show ${total}`);
    }
    for (const s of profile?.sources ?? []) {
      const derived = opts.subagentIds[s.source]?.length ?? 0;
      if (s.subagentSessions > derived) {
        excess(`${s.source}: claims ${s.subagentSessions} sub-agent sessions, logs show ${derived}`);
      }
    }
  }

  // Day-based intensity claims, same one-directional gate: pruning ages whole
  // days out of the logs, so the re-derived count can only be SMALLER than an
  // honest claim when sessions were pruned — and ongoing use only adds days.
  const claimed = profile?.intensity;
  const derived = opts.intensity;
  if (claimed && derived) {
    if ((Number(claimed.activeDays) || 0) > (derived.activeDays || 0)) {
      excess(`profile claims ${claimed.activeDays} active days but the logs re-derive ${derived.activeDays} (timezone ${derived.timezone ?? "UTC"})`);
    }
    if ((Number(claimed.longestStreak) || 0) > (derived.longestStreak || 0)) {
      excess(`profile claims a ${claimed.longestStreak}-day streak but the logs re-derive ${derived.longestStreak}`);
    }
  }

  return { issues, warnings, excessClaims, delegatedExcess };
}

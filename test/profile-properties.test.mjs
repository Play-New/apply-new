import assert from "node:assert/strict";
import { assessAgainstLogs } from "../src/consistency.mjs";
import { computeDistribution } from "../src/distribution.mjs";
import { assessGroundedness } from "../src/groundedness.mjs";
import { mergeMachines } from "../src/machines.mjs";
import { assembleProfile, summarizeSources } from "../src/profile.mjs";
import { destinationLabel, endpointFor } from "../src/submit.mjs";
import { fixedWindow, windowParsed } from "../src/window.mjs";
import { forAll, random, stamp } from "./property.mjs";

const window = fixedWindow(Date.parse(stamp));
const two = (n) => String(n).padStart(2, "0");

forAll("dates use period evidence and year-like session counts stay numeric", (r) => ({
  yearOffset: r.int(0, 198), month: two(r.int(1, 12)), day: two(r.int(1, 28)),
  extra: r.int(0, 997), verb: r.pick(["Tracked", "Recorded", "Reviewed"]),
}), ({ yearOffset, month, day, extra, verb }) => {
  const year = 1900 + yearOffset, count = 2 + extra;
  const period = `${year}-${month}`;
  const missing = `${year}-${two(Number(month) % 12 + 1)}`;
  const summary = `${verb} ${count} commits in ${period}, on ${period}-${day} and since ${year}. ` +
    `Worked in ${year} sessions, in ${missing}, on ${missing}-${day} and since ${year + 1}.`;
  const result = assessGroundedness({ summary, window: { from: period }, volume: { instructions: count } });
  assert.equal(result.total, 8);
  assert.equal(result.supported, 4);
  assert.deepEqual(result.anomalies.filter((a) => a.kind === "number").map((a) => a.anchor), [String(year)]);
  assert.deepEqual(result.anomalies.filter((a) => a.kind === "period").map((a) => a.anchor).sort(),
    [missing, `${missing}-${day}`, String(year + 1)].sort());
});

forAll("narrative principle dates cannot support themselves", (r) =>
  `${r.int(1900, 2099)}-${two(r.int(1, 12))}`, (when) => {
  const result = assessGroundedness({ summary: `Started in ${when}.`, trajectory: { principlesAdopted: [{ when }] } });
  assert.equal(result.supported, 0);
  assert.deepEqual(result.anomalies, ["summary", "trajectory.principles"].map((where) => ({ where, anchor: when, kind: "period" })));
});

function evidence({ n, extra, tasks, batches, days }) {
  const sessions = n + 2;
  const delegated = { runs: tasks + 1, commits: tasks, editedFiles: n, checksRun: false, from: "2026-04", to: "2026-05" };
  const automations = { count: batches + 1, runs: (batches + 1) * 10, from: "2026-04", to: "2026-05" };
  const orchestration = { tools: { codex: sessions - 1, pi: 1 }, delegation: tasks, dispatchCommands: n, toolOverlap: false };
  const projects = [
    { repo: "toy", selected: true, sessions, userMessages: n + tasks, landing: { commits: n }, orchestration,
      firstTs: Date.parse(window.from), lastTs: Date.parse(stamp), delegated, automations, tech: [] },
    { repo: "gear", sessions: 0, userMessages: 0, delegated, automations, tech: [] },
  ];
  const headless = { codex: 2 * (delegated.runs + automations.runs) };
  const subagentIds = { codex: Array.from({ length: tasks + 1 }, (_, i) => `toy${i}`) };
  const sources = summarizeSources({ headless, subagentIds, sessions: [
    ...Array.from({ length: sessions - 1 }, () => ({ source: "codex" })), { source: "pi" },
    ...Array.from({ length: extra }, () => ({ source: "codex", cwdRaw: "/tmp/toy" })),
  ] });
  const intensity = { activeDays: days + 1, longestStreak: days };
  const connectedTools = { cli: { gh: n }, customCalls: extra, mcp: { linear: { calls: n + tasks, reads: n, writes: tasks } },
    github: { opened: n, merged: n, reviewed: extra, commits: tasks, agentCoauthored: tasks } };
  const profile = assembleProfile({ projects, window, sources, intensity, connectedTools, distribution: computeDistribution(projects, window) });
  return { profile: JSON.parse(JSON.stringify(profile)), projects, opts: { sources, intensity, connectedTools, headless, subagentIds } };
}

forAll("log consistency permits lower claims and flags each excess by kind", (r) => ({
  n: r.int(0, 30), extra: r.int(0, 9), tasks: r.int(0, 8), batches: r.int(0, 4), days: r.int(0, 26),
}), (input) => {
  const { profile, projects, opts } = evidence(input);
  const check = () => assessAgainstLogs(profile, projects, opts);
  assert.deepEqual(check(), { issues: [], warnings: [], excessClaims: 0, delegatedExcess: 0 });
  function vary(row, key, above, below, delegated = false) {
    const actual = row[key];
    row[key] = below;
    assert.equal(check().excessClaims, 0, key);
    row[key] = above;
    const result = check();
    assert.ok(result.excessClaims > 0, key);
    assert.equal(result.delegatedExcess, delegated ? 1 : 0, key);
    row[key] = actual;
  }
  function counts(row, keys, delegated = false) {
    for (const key of keys) vary(row, key, row[key] + 1, Math.floor(row[key] / 2), delegated);
  }
  counts(profile.volume, ["products", "sessions", "instructions", "sessionsRead", "subagentSessions"]);
  counts(profile.volume.unattributed, ["total", "temporaryFolder"]);
  const source = profile.sources[0];
  counts(source, ["sessions", "attributed", "headless", "subagentSessions"]);
  counts(source.unattributed, ["total", "temporaryFolder"]);
  counts(profile.intensity, ["activeDays", "longestStreak"]);
  counts(profile.distribution, ["multiWeekProducts", "multiWeekShare"]);
  const tools = profile.connectedTools;
  counts(tools, ["customCalls"]);
  counts(tools.cli, ["gh"]);
  counts(tools.mcp.linear, ["calls", "reads", "writes"]);
  counts(tools.github, ["opened", "merged", "reviewed", "commits", "agentCoauthored"]);
  const p = profile.projects[0];
  counts(p, ["sessions"]);
  counts(p.landing, ["commits"]);
  const orch = p.metrics.orchestration;
  counts(orch, ["delegation", "dispatchCommands"]);
  counts(orch.tools, ["codex", "pi"]);
  vary(orch, "toolOverlap", true, false);
  for (const { delegated, automations } of [p, ...profile.otherProjects]) {
    counts(delegated, ["runs", "commits", "editedFiles"], true);
    vary(delegated, "checksRun", true, false, true);
    counts(automations, ["runs", "count"]);
    for (const block of [delegated, automations]) {
      vary(block, "from", "2026-03", "2026-05", block === delegated);
      vary(block, "to", "2026-06", "2026-04", block === delegated);
    }
  }
}, { runs: 32 });

const intake = "https://dashboard.playnew.com/api/apply";
forAll("only the default HTTPS destination is labelled Play New", (r) => ({
  host: `${r.string("abcdef", 2, 10)}.invalid`, path: r.string("abcdefgh012345", 1, 10),
  scheme: r.pick(["http", "ftp", "ws"]),
}), ({ host, path, scheme }) => {
  assert.equal(destinationLabel(endpointFor(intake)), "Play New (dashboard.playnew.com)");
  for (const url of [`https://${host}/${path}`, `https://${host}/api/apply`, `${intake}/${path}`, `${intake}?${path}`, `${intake}#${path}`]) {
    const endpoint = endpointFor(url);
    assert.equal(destinationLabel(endpoint), `${endpoint.host} (not Play New's intake)`);
  }
  assert.throws(() => endpointFor(`${scheme}://${host}/${path}`), /must use https/);
});

forAll("synced sub-agent ids count once in any machine order", (r) => ({
  shared: r.string("abcdef", 4, 8), source: r.pick(["pi", "codex", "claude-code"]),
  copies: r.array(2, 7, () => r.iso(window, r.pick([true, false]))), order: r.int(0, 9999),
}), ({ shared, source, copies, order }) => {
  const machines = copies.map((ts, i) => ({
    sessions: [], subagentIds: { [source]: [
      { id: shared, times: [Date.parse(i ? ts : stamp)] }, { id: `toy${i}`, times: [Date.parse(stamp)] },
    ] },
  }));
  const expected = [shared, ...copies.map((_, i) => `toy${i}`)].sort();
  for (const [local, ...others] of [machines, random(order).shuffle(machines)]) {
    const merged = mergeMachines(local, others);
    assert.deepEqual(merged.subagentIds[source].map((c) => c.id).sort(), expected);
    assert.deepEqual(windowParsed(merged, window).subagentIds[source].sort(), expected);
  }
});

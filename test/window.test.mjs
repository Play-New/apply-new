import { test } from "node:test";
import assert from "node:assert/strict";
import { rebuildFromLogs } from "../src/rebuild.mjs";
import { assessAgainstLogs, assessStructure, submitBlockers } from "../src/consistency.mjs";
import { assessGroundedness } from "../src/groundedness.mjs";
import { buildPayload } from "../src/submit.mjs";
import { renderMarkdown } from "../src/profile.mjs";
import { mergeSources } from "../src/adapters/opencode.mjs";
import { mergeMachines } from "../src/machines.mjs";
import { readGitHub } from "../src/github.mjs";
import { buildTrajectory } from "../src/trajectory.mjs";
import { windowParsed } from "../src/window.mjs";
import { computeFingerprint } from "../src/fingerprint.mjs";

const day = 86_400_000;
const now = Date.UTC(2026, 4, 30, 12);
const ago = (days) => new Date(now - days * day).toISOString();
const window = { from: ago(28), to: ago(0), days: 28 };
const profile = { window, generatedAt: window.to, contact: { email: "toy@example.invalid" } };
const product = { id: "origin:toy.invalid/fern", label: "fern" };
const session = (id, ...days) => ({
  source: "codex", sessionId: id, product, files: [id], cliVersions: [], models: [],
  firstTs: days.length ? ago(days[0]) : null, lastTs: days.length ? ago(days.at(-1)) : null,
  messages: days.map((d) => ({
    role: "user", ts: ago(d), textRedacted: "Count toy leaves", toolUses: [
      { name: "Task" }, { name: "Bash", cmd: "gh help" }, { name: "mcp__linear__get_issue" },
      { name: "WebSearch", q: "agent architecture" },
    ],
  })),
});
const logs = (...sessions) => ({
  sessions, files: sessions.map(({ sessionId }) => ({ relPath: sessionId, sha256: sessionId, malformed: 0 })),
});
const rebuild = (parsed) => rebuildFromLogs(profile, parsed, { tz: "UTC" });

test("only sessions 20 and 3 days ago contribute to every block and the manifest", () => {
  const recent = [session("sprig", 20), session("bud", 3)];
  const p = rebuild(logs(session("old", 40), ...recent, session("future", -1), session("undated")));
  assert.deepEqual(p, rebuild(logs(...recent)));
  assert.deepEqual(p.window, window);
  assert.equal(p.generatedAt, window.to);
  assert.equal(p.volume.sessions, 2);
  assert.equal(p.volume.instructions, 2);
  assert.equal(p.sources[0].sessions, 2);
  assert.equal(p.agenticLiteracy.uses.subagentDelegations, 2);
  assert.equal(p.connectedTools.cli.gh, 2);
  assert.equal(p.connectedTools.mcp.linear.reads, 2);
  assert.equal(p.trajectory.topics[0].themes[0].count, 2);
  assert.equal(p.intensity.observedDays, 28);
  assert.equal(p.intensity.activeDays, 2);
  assert.equal(p.distribution.multiWeekProducts, 1);
  assert.equal(p.distribution.multiWeekShare, 1);
  assert.deepEqual(p.otherProjects[0].span, { from: "2026-05", to: "2026-05" });
  for (const shareable of [true, false]) {
    const md = renderMarkdown(p, { shareable });
    assert.match(md, /Window: 2026-05-02 → 2026-05-30 \(28 days\)/);
    assert.match(md, /Counts cover only this window/);
    assert.match(md, /two or more weeks: 1 \/ 1/);
  }
});

test("resumed sessions count once, with only timestamped messages inside both inclusive bounds", () => {
  const s = session("petal", 30, 27);
  s.messages.push({ ...s.messages[0], ts: null }, { ...s.messages[0], ts: "invalid" });
  const p = rebuild(logs(s, session("edges", 28, 0)));
  assert.equal(p.volume.sessions, 2);
  assert.equal(p.volume.instructions, 3);
  assert.equal(p.connectedTools.cli.gh, 3);
  assert.deepEqual(p.sources[0].window, { from: "2026-05", to: "2026-05" });
});

test("filter after machine merge keeps remote files, dated summaries and genuine chain breaks", () => {
  const s = session("twig", 30, 27);
  s.chain = [{ uuid: "past", ts: ago(30) }, { uuid: "tip", parentUuid: "past", ts: ago(27) },
    { uuid: "leaf", parentUuid: "missing", ts: ago(27) }];
  const remote = { ...logs(s, session("bark", 41)), compactionSummaries: [
    { ts: ago(30), text: "old" }, { ts: ago(3), text: "kept" }, "undated",
  ] };
  const filtered = windowParsed(mergeMachines(logs(), [remote]), window);
  assert.deepEqual(filtered.files.map((f) => f.relPath), ["m2/twig"]);
  assert.deepEqual(filtered.compactionSummaries, [{ ts: ago(3), text: "kept" }]);
  assert.equal(filtered.sessions[0].firstTs, ago(27));
  assert.deepEqual(filtered.sessions[0].chain.map((c) => c.parentUuid), [null, "missing"]);
  assert.equal(remote.sessions[0].messages.length, 2);
});

test("the same relative file name under another source cannot add an expired file", () => {
  const local = { ...logs(session("same", 1)), source: "codex" };
  const old = { ...logs({ ...session("same", 31), source: "pi" }), source: "pi" };
  old.files[0].sha256 = "expired";
  const parsed = windowParsed(mergeSources(local, old), window);
  assert.deepEqual(parsed.files.map((file) => file.sha256), ["same"]);
});

test("overlap clips headless months and excludes old runs before grouping automations", () => {
  const run = (a, b, promptKey) => ({ source: "codex", product, from: ago(a), to: ago(b),
    promptKey, commits: 1, edits: [], checksRun: false });
  const headlessRuns = [run(40, 35, "fern"), run(-1, -2), run(40, 28), run(1, -3),
    ...Array.from({ length: 9 }, () => run(3, 2, "fern")), ...Array.from({ length: 10 }, () => run(4, 3, "bud"))];
  const p = rebuild({ ...logs(session("ivy", 7)), headlessRuns, headless: { codex: 23 } });
  assert.equal(p.sources[0].headless, 21);
  assert.equal(p.agenticLiteracy.uses.headlessRuns.runs, 21);
  assert.deepEqual(p.otherProjects[0].automations, { count: 1, runs: 10, from: "2026-05", to: "2026-05" });
  assert.deepEqual(p.otherProjects[0].delegated, { runs: 11, commits: 11, checksRun: false, editedFiles: 0, from: "2026-05", to: "2026-05" });
});

test("trajectory splits messages and vocabulary at day 14 even in a resumed session", () => {
  const parsed = { window, ...logs(session("first", 16, 14), session("next", 15), session("sprout", 13), session("last", 1)) };
  for (const s of parsed.sessions) for (const m of s.messages) {
    if (m.ts >= ago(14)) m.textRedacted = "pruning";
  }
  const { shifts, vocabularyCandidates } = buildTrajectory(parsed);
  assert.equal(shifts.midpoint, "2026-05-16");
  assert.equal(shifts.early.sessions, 2);
  assert.equal(shifts.late.sessions, 3);
  assert.equal(shifts.late.medianPromptWords, 1);
  assert.deepEqual(vocabularyCandidates, ["pruning"]);
});

test("activity on 29 calendar dates stays within 28 observed days", () => {
  const parsed = windowParsed(logs(session("fern", ...Array.from({ length: 29 }, (_, i) => 28 - i))), window);
  const p = rebuild(parsed);
  assert.equal(p.intensity.activeDays, 28);
  assert.equal(p.intensity.longestStreak, 28);
  assert.equal(p.intensity.activeDaysRatio, 1);
  assert.equal(computeFingerprint(parsed).totals.activeDays, 28);
  assert.deepEqual(assessStructure(p).issues, []);
});

test("both submission modes share the 48-hour gate and require the original fixed window", () => {
  const gate = (days, patch) => submitBlockers({ profile: { ...profile, ...patch }, now: now + days * day,
    sessions: 1, groundedness: { score: 100 } });
  assert.deepEqual(gate(1), []);
  assert.deepEqual(gate(2), []);
  for (const result of [gate(3), gate(2 + 1 / day), gate(1, { window: {} }), gate(1, { window: { ...window, from: ago(40) } }),
    gate(1, { generatedAt: ago(1) }), gate(1, { generatedAt: "invalid" })]) {
    assert.deepEqual(result, [{ kind: "regenerate" }]);
  }
});

test("weekly claims are grounded, checked against logs and whitelisted with window days", () => {
  const distribution = { multiWeekProducts: 17, multiWeekShare: 0.59 };
  const p = { ...profile, schema: "playnew-profile/v1", distribution, summary: "17 products, 59% over 28 days in 2026-05." };
  assert.deepEqual(assessGroundedness(p).anomalies, []);
  const projects = Array.from({ length: 29 }, (_, i) => ({
    repo: "toy" + i, sessions: 2, firstTs: Date.parse(ago(26)), lastTs: Date.parse(ago(i < 17 ? 1 : 25)),
  }));
  assert.deepEqual(assessAgainstLogs(p, projects).issues, []);
  assert.equal(assessAgainstLogs(p, projects.slice(1)).excessClaims, 2);
  const payload = buildPayload({ ...p, window: { ...window, extra: true }, distribution: { ...distribution, extra: true } });
  assert.deepEqual(payload.window, window);
  assert.deepEqual(payload.distribution, distribution);
});

test("GitHub receives only the inclusive UTC dates through the injected runner", async () => {
  const queries = [];
  const run = (_, args) => {
    queries.push(args.find((arg) => arg.startsWith("q=")));
    return { status: 0, stdout: '{"total_count":1,"incomplete_results":false}' };
  };
  await readGitHub(window, { run, pause: async () => {} });
  assert.equal(queries.length, 5);
  for (const q of queries) assert.match(q, /2026-05-02\.\.2026-05-30/);
  assert.match(queries[1], /created:.* merged:/);
  assert.match(queries[3], /author-date:/);
});

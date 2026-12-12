import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeMachines } from "../src/machines.mjs";
import { buildDigest } from "../src/digest.mjs";
import { assembleProfile, renderMarkdown, summarizeSources } from "../src/profile.mjs";
import { fixedWindow } from "../src/window.mjs";
import { rebuildFromLogs } from "../src/rebuild.mjs";
import { buildPayload } from "../src/submit.mjs";
import { assessAgainstLogs, assessStructure } from "../src/consistency.mjs";
import { assessGroundedness } from "../src/groundedness.mjs";

const window = fixedWindow(Date.parse("2026-02-02T00:00:00Z"));

const session = (sessionId, cwdRedacted, source = "codex") => {
  const ts = "2026-02-01T10:00:00Z";
  return {
    sessionId, source, cwdRedacted, firstTs: ts, lastTs: ts, models: [], cliVersions: [],
    messages: [{ role: "user", ts, textRedacted: "Why does the toy spin?", toolUses: [] }],
  };
};
const skipped = (n) => ({ total: n, temporaryFolder: n });

function logs() {
  const synced = session("a", "/tmp/toy");
  return mergeMachines({
    sessions: [synced, session("b", "/home/toy/tmp/blocks")],
    headless: { codex: 7 }, headlessRuns: Array.from({ length: 7 }, () => ({
      source: "codex", from: window.from, to: window.to,
    })), subagentIds: { pi: [{ id: "child", times: [Date.parse(window.from)] }] },
  }, [
    { sessions: [synced, session("c", "/private/tmp/toy"), session("d", "", "pi")] },
    { sessions: [session("e", "/var/folders/toy", "pi"), session("f", "/private/var/folders/toy", "pi")] },
  ]);
}

test("every session read after machine deduplication is attributed or explained once", () => {
  const parsed = logs();
  const projects = buildDigest(parsed).projects;
  const p = assembleProfile({ projects, sources: summarizeSources(parsed) });
  assert.equal(p.volume.sessions, 2);
  assert.equal(p.volume.sessionsRead, 6);
  assert.deepEqual(p.volume.unattributed, skipped(4));
  assert.deepEqual(p.sources.map((s) => [s.source, s.sessions, s.attributed, s.unattributed]), [
    ["codex", 3, 1, skipped(2)], ["pi", 3, 1, skipped(2)],
  ]);
  assert.equal(p.sources[0].headless, 7);
  assert.equal(p.volume.subagentSessions, 1);
  assert.deepEqual(assessStructure(p).issues, []);
});

test("a temporary working folder alone explains the full gap, using the digest's raw path first", () => {
  const parsed = { sessions: [{ ...session("a", "/toy"), cwdRaw: "/tmp/toy", messages: [] }] };
  const p = assembleProfile({ window, projects: buildDigest(parsed).projects, sources: summarizeSources(parsed) });
  assert.equal(p.volume.sessions, 0);
  assert.equal(p.volume.sessions + (p.volume.unattributed?.total ?? 0), p.sources[0].sessions);
  assert.deepEqual(p.sources[0].unattributed, skipped(1));
  assert.deepEqual(assessStructure(p).issues, []);
  const md = renderMarkdown(p);
  assert.match(md, /Window: 2026-01-05 → 2026-02-02 \(28 days\)/);
  assert.match(md, /1 session read, 0 attributed to products, 1 unattributed/);
  assert.doesNotMatch(md, /all 1 sessions|\/tmp\/toy/);
});

test("submit rebuilds the split from logs and sends counts without folders", () => {
  const edited = { window, contact: { email: "toy@example.invalid" }, volume: { sessionsRead: 99, unattributed: skipped(99) },
    sources: [{ source: "pi", sessions: 99, attributed: 99, unattributed: skipped(99) }] };
  const payload = buildPayload(rebuildFromLogs(edited, logs(), { tz: "UTC" }));
  assert.equal(payload.volume.sessionsRead, 6);
  assert.deepEqual(payload.volume.unattributed, skipped(4));
  assert.deepEqual(payload.sources.map((s) => [s.sessions, s.attributed, s.unattributed]), [
    [3, 1, skipped(2)], [3, 1, skipped(2)],
  ]);
  assert.doesNotMatch(JSON.stringify(payload), /\/tmp|\/var\/folders|blocks|repoLabel/);
});

test("Markdown explains the split and identifies the sessions behind each lens", () => {
  const md = renderMarkdown(rebuildFromLogs({ window }, logs(), { tz: "UTC" }));
  assert.match(md, /\| codex \| structural \| 3 \| 1 \| 2 \| 7 \| — \|/);
  assert.match(md, /\| pi \| structural \| 3 \| 1 \| 2 \| — \| 1 \|/);
  assert.match(md, /6 sessions read, 2 attributed to products, 4 unattributed \(4 in temporary folders\)/);
  assert.equal(md.match(/all 6 sessions read/g)?.length, 1);
  assert.match(md, /## How this was measured[^]*Agent activity.*prompting.*practice intensity.*trajectory.*prompt length.*all 6 sessions read.*other cognitive tags.*attributed sessions/);
  assert.match(md, /Top 3 products: .*of attributed sessions/);
});

const row = (source, attributed, n) => ({ source, sessions: attributed + n, attributed, unattributed: skipped(n) });
const profile = () => ({
  sources: [row("pi", 3, 2), row("codex", 1, 1)],
  volume: { sessionsRead: 7, sessions: 4, unattributed: skipped(3) },
  projects: [], otherProjects: [{ sessions: 4 }],
});

test("structure reconciles each source, reason and total and rejects invalid or partial counts", () => {
  assert.deepEqual(assessStructure(profile()).issues, []);
  for (const edit of [
    (p) => p.sources[0].attributed++,
    (p) => p.sources[1].unattributed.temporaryFolder++,
    (p) => p.volume.sessionsRead++,
    (p) => p.volume.unattributed.total++,
    (p) => p.volume.unattributed.temporaryFolder++,
    (p) => { p.sources = [row("pi", 2, 3), row("codex", 1, 1)]; },
    (p) => { p.sources = [row("pi", 5, -1), row("codex", -1, 4)]; },
    (p) => { p.sources = [row("pi", 2.5, 2), row("codex", 1.5, 1)]; },
    (p) => { p.sources[1].source = "pi"; },
    (p) => { delete p.sources[0].unattributed; },
    (p) => { delete p.sources; },
  ]) {
    const p = profile();
    edit(p);
    assert.ok(assessStructure(p).issues.length, String(edit));
  }
});

test("log checks catch inflated and reassigned counts but accept growth", () => {
  const p = profile();
  const check = (sources) => assessAgainstLogs(p, [{ repo: "toy", sessions: 8 }], { sources });
  assert.equal(check([row("pi", 4, 3), row("codex", 2, 1)]).excessClaims, 0);
  const moved = check([row("pi", 2, 3), row("codex", 2, 0)]);
  assert.match(moved.issues.join(" "), /pi.*attributed/);
  assert.match(moved.issues.join(" "), /codex.*temporaryFolder/);
  const pruned = check([row("pi", 3, 1)]);
  assert.ok(pruned.excessClaims > 0);
  for (const field of ["volume.sessionsRead", "volume.unattributed.total", "volume.unattributed.temporaryFolder", "codex.sessions"]) {
    assert.ok(pruned.issues.some((s) => s.includes(field)), field);
  }
});

test("groundedness supports the read, attributed and temporary folder counts", () => {
  const p = {
    sources: [row("pi", 23, 11), row("codex", 57, 19)],
    volume: { sessionsRead: 110, sessions: 80, unattributed: skipped(30) },
    summary: "110 sessions read. Of 80 attributed, 23 and 57 came from each source. Temporary folders account for 30, split into 11 and 19.",
  };
  const g = assessGroundedness(p);
  assert.equal(g.total, 7);
  assert.equal(g.supported, g.total, JSON.stringify(g.anomalies));
});

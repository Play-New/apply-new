import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { readAllSources } from "../src/sources.mjs";
import { buildDigest } from "../src/digest.mjs";
import { computeAgenticLiteracy } from "../src/agentic-literacy.mjs";
import { assembleProfile, renderMarkdown, summarizeSources } from "../src/profile.mjs";
import { assessAgainstLogs, assessStructure } from "../src/consistency.mjs";
import { assessGroundedness } from "../src/groundedness.mjs";
import { fixedWindow, windowParsed } from "../src/window.mjs";
import { rebuildFromLogs } from "../src/rebuild.mjs";
import { buildPayload } from "../src/submit.mjs";
import { exportStream, readExport, mergeMachines } from "../src/machines.mjs";

const window = fixedWindow(Date.parse("2026-03-03T00:00:00Z"));

const timestamp = "2026-03-01T10:00:00Z";
const review = { subagent: "review" };
const spawn = { subagent: { thread_spawn: { parent_thread_id: "root" } } };

function fixture(t) {
  const root = mkdtempSync(join(import.meta.dirname, ".tmp-subagent-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const claudeRoot = join(root, "claude");
  mkdirSync(claudeRoot);
  const sources = {
    codex: { root: join(root, "codex") }, opencode: { root: join(root, "opencode"), json: true },
    kimi: { root: join(root, "kimi") }, pi: { disabled: true }, cursor: { disabled: true },
    antigravity: { disabled: true }, gemini: { disabled: true },
  };
  function write(path, ...records) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  }
  function codex(id, source, originator = "codex-tui") {
    write(`codex/${id}.jsonl`,
      { type: "session_meta", payload: { id, source, originator } },
      { timestamp, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Paint the toy moon" }] } },
      { timestamp, type: "response_item", payload: { type: "function_call", name: "spawn_agent", arguments: "{}" } },
      { timestamp, type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: '{"cmd":"git commit -m toy"}' } });
  }
  return { write, codex, read: () => readAllSources({ claudeRoot, sources }) };
}

for (const [kind, source, originator] of [["review", review, "codex_exec"], ["thread_spawn", spawn, "codex-tui"]]) {
  test(`Codex ${kind} contributes only a sub-agent count`, (t) => {
    const f = fixture(t);
    f.codex("child", source, originator);
    const parsed = f.read();
    assert.equal(parsed.sessions.length, 0);
    assert.deepEqual(parsed.files, []);
    assert.deepEqual(parsed.headlessRuns, []);
    assert.equal(buildDigest(parsed).projectCount, 0);
    assert.deepEqual(summarizeSources(parsed), [
      { source: "codex", captureLevel: "structural", sessions: 0, attributed: 0, unattributed: { total: 0, temporaryFolder: 0 },
        window: null, backend: null, subagentSessions: 1 },
    ]);
  });
}

test("Codex keeps cli and vscode sessions and their delegations, with exec counted separately", (t) => {
  const f = fixture(t);
  for (const source of ["cli", "vscode", "exec"]) f.codex(source, source);
  f.codex("child", spawn);
  const parsed = f.read();
  assert.deepEqual(parsed.sessions.map((s) => s.sessionId), ["cli", "vscode"]);
  assert.deepEqual(parsed.headless, { codex: 1 });
  assert.equal(parsed.headlessRuns.length, 1);
  assert.equal(computeAgenticLiteracy(parsed).uses.subagentDelegations, 2);
  const [p] = buildDigest(parsed).projects;
  assert.deepEqual([p.sessions, p.userMessages, p.delegation, p.landing.commits], [2, 2, 2, 2]);
  assert.equal(summarizeSources(parsed)[0].subagentSessions, 1);
});

test("opencode keeps the parent's task but excludes child edits, summaries and orphan sessions", (t) => {
  const f = fixture(t);
  for (const [id, parentID] of [["root", null], ["child", "root"], ["orphan", "gone"]]) {
    f.write(`opencode/session/${id}.json`, { id, parentID });
    f.write(`opencode/message/${id}/msg.json`, { id, role: "assistant", time: { created: 12345 } });
    f.write(`opencode/part/${id}/call.json`, { type: "tool", tool: parentID ? "edit" : "task" });
    if (parentID) {
      f.write(`opencode/part/${id}/summary.json`, { type: "compaction" });
      f.write(`opencode/part/${id}/text.json`, { type: "text", text: "toy ".repeat(80) });
    }
  }
  const parsed = f.read();
  assert.deepEqual(parsed.sessions.map((s) => s.sessionId), ["root"]);
  assert.deepEqual(parsed.compactionSummaries, []);
  assert.equal(parsed.files.length, 1);
  assert.equal(summarizeSources(parsed)[0].subagentSessions, 2);
  assert.equal(computeAgenticLiteracy(parsed).uses.subagentDelegations, 1);
  const [p] = buildDigest(parsed).projects;
  assert.deepEqual([p.sessions, p.delegation, p.mutations], [1, 1, 0]);
});

test("Claude sidechains sharing a sessionId stay separate from the parent and each other", (t) => {
  const f = fixture(t);
  const sessionId = "root";
  const user = { sessionId, timestamp, type: "user", message: { content: "Count the toy moons" } };
  const child = { sessionId, timestamp, isSidechain: true, type: "assistant",
    message: { content: [{ type: "tool_use", name: "Edit" }] } };
  f.write("claude/root.jsonl", user, { ...child, agentId: "inline" });
  for (const id of ["one", "two"]) {
    f.write(`claude/root/subagents/agent-${id}.jsonl`,
      { ...user, isSidechain: true, entrypoint: "sdk-cli", message: { content: "Your task is to create a detailed summary of the conversation" } },
      { ...child, message: { content: "toy ".repeat(80) } }, child, { sessionId, type: "summary" });
  }
  const parsed = f.read();
  assert.deepEqual(parsed.sessions.map((s) => [s.sessionId, s.messages.length]), [["root", 1]]);
  assert.deepEqual(parsed.headless, {});
  assert.deepEqual(parsed.headlessRuns, []);
  assert.deepEqual(parsed.compactionSummaries, []);
  assert.equal(parsed.files.length, 1);
  assert.equal(summarizeSources(parsed)[0].subagentSessions, 3);
  assert.equal(buildDigest(parsed).projects[0].mutations, 0);
});

test("kimi counts each linked wire once, without child prompts or an invented main session", (t) => {
  const f = fixture(t);
  const wire = (text) => ({ type: "context.append_message", time: 12345, message: { role: "user", content: [{ type: "text", text }] } });
  for (const id of ["full", "partial"]) {
    const dir = `kimi/wd_toy/session_${id}`;
    f.write(`${dir}/state.json`, { agents: { main: { parentAgentId: null }, worker: { parentAgentId: "main" } } });
    if (id === "full") f.write(`${dir}/agents/main/wire.jsonl`, wire("Count the toy stars"));
    f.write(`${dir}/agents/worker/wire.jsonl`, wire("Rotate the toy moon"), wire("Colour the toy moon"));
  }
  const parsed = f.read();
  assert.deepEqual(parsed.sessions.map((s) => s.sessionId), ["full"]);
  assert.equal(parsed.files.length, 2, "only the shared state and main wire remain");
  assert.deepEqual(buildDigest(parsed).projects[0].promptSamples, ["Count the toy stars"]);
  assert.equal(summarizeSources(parsed)[0].subagentSessions, 2);
});

test("only sub-agents with a message in the window count after a machine export", async (t) => {
  const f = fixture(t);
  f.codex("sprig", review);
  for (const [id, times] of [["leaf", [window.from]], ["bud", ["2025-01-01", "2027-01-01"]], ["stem", []]]) {
    const dir = `kimi/wd_fern/session_${id}`;
    f.write(`${dir}/state.json`, { agents: { worker: { parentAgentId: "main" } } });
    f.write(`${dir}/agents/worker/wire.jsonl`, ...times.map((ts) => ({
      type: "context.append_message", time: Date.parse(ts), message: { role: "user", content: "private-petal" },
    })));
  }
  const stream = new PassThrough();
  const exported = readExport(stream);
  await exportStream(f.read(), stream);
  const remote = await exported;
  assert.doesNotMatch(JSON.stringify(remote), /private-petal|sprig/);
  const merged = mergeMachines({ sessions: [] }, [remote, remote]);
  assert.equal(merged.subagentIds.kimi.length, 3);
  assert.deepEqual(summarizeSources(windowParsed(merged, window)).map((s) => [s.source, s.subagentSessions]),
    [["codex", 1], ["kimi", 1]]);
});

test("submit rebuilds optional sub-agent counts per source and in total, and Markdown shows both", (t) => {
  const f = fixture(t);
  f.codex("root", "cli");
  const clean = rebuildFromLogs({ window }, f.read(), { tz: "UTC" });
  assert.ok(!("subagentSessions" in clean.volume));
  assert.ok(!("subagentSessions" in clean.sources[0]));
  f.codex("child", spawn);
  f.codex("guardian", review);
  f.write("claude/worker.jsonl", { sessionId: "worker", timestamp, isSidechain: true, type: "user", message: { content: "toy" } });
  const edited = { window, contact: { email: "toy@example.invalid" }, volume: { subagentSessions: 88 }, sources: [{ source: "codex", subagentSessions: 88 }] };
  const p = rebuildFromLogs(edited, f.read(), { tz: "UTC" });
  assert.equal(p.volume.subagentSessions, 3);
  assert.deepEqual(p.sources.map((s) => [s.source, s.sessions, s.subagentSessions]), [["codex", 1, 2], ["claude-code", 0, 1]]);
  for (const key of ["aiRelationship", "intensity", "trajectory", "agenticLiteracy"]) assert.deepEqual(p[key], clean[key]);
  const md = renderMarkdown(p);
  assert.match(md, /\| codex \| structural \| 1 \| 1 \| 0 \| — \| 2 \|/);
  assert.match(md, /\| claude-code \| full \| 0 \| 0 \| 0 \| — \| 1 \|/);
  assert.match(md, /3 sub-agent sessions set aside in total/);
  const payload = buildPayload(p);
  assert.deepEqual(payload.sources, p.sources);
  assert.equal(payload.volume.subagentSessions, 3);
  assert.doesNotMatch(JSON.stringify(payload), /guardian|subagentIds/);
});

test("machine exports deduplicate synced sub-agents by source and session, even with identical times", async (t) => {
  const local = fixture(t), remote = fixture(t);
  local.codex("synced", review);
  remote.codex("synced", review);
  remote.codex("different", review);
  remote.write("opencode/session/synced.json", { id: "synced", parentID: "root" });
  const stream = new PassThrough();
  const exported = readExport(stream);
  await exportStream(remote.read(), stream);
  const copy = await exported;
  const merged = mergeMachines(local.read(), [copy, copy]);
  const sources = summarizeSources(merged);
  assert.deepEqual(sources.map((s) => [s.source, s.subagentSessions]), [["codex", 2], ["opencode", 1]]);
  assert.equal(assembleProfile({ projects: [], sources }).volume.subagentSessions, 3);
  assert.doesNotMatch(JSON.stringify(copy), /synced|different|Paint the toy moon/);
});

test("consistency checks the sub-agent sum and flags only counts that exceed the logs", (t) => {
  const f = fixture(t);
  f.codex("child", spawn);
  const parsed = f.read();
  const p = { sources: [{ source: "codex", subagentSessions: 2 }], volume: { subagentSessions: 3 } };
  assert.match(assessStructure(p).issues.join(" "), /subagentSessions/);
  assert.equal(assessAgainstLogs(p, [], parsed).excessClaims, 2);
  p.sources[0].subagentSessions = p.volume.subagentSessions = 1;
  assert.equal(assessStructure(p).issues.length, 0);
  assert.equal(assessAgainstLogs(p, [], parsed).excessClaims, 0);
  f.codex("next", review);
  assert.equal(assessAgainstLogs(p, [], f.read()).excessClaims, 0);
});

test("groundedness supports the per-source and total sub-agent counts", () => {
  const p = { sources: [{ subagentSessions: 3123 }, { subagentSessions: 1432 }], volume: { subagentSessions: 4555 },
    summary: "Of 4555 sub-agent sessions, 3123 came from one agent and 1432 from another." };
  const g = assessGroundedness(p);
  assert.ok(g.total >= 3);
  assert.equal(g.supported, g.total, JSON.stringify(g.anomalies));
});

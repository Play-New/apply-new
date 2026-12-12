// Headless runs (Claude Code started through the SDK or `claude -p`, logged with
// entrypoint "sdk-*") are pipelines, not a person at work. Counted as sessions
// they swamp every human lens: a batch of 2,795 labelling runs read as 87% of a
// real profile and pushed its verification rate to 1%. They are set aside at
// the one seam generate and submit share, and disclosed as a per-source count.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync as mkdtempRaw, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readClaudeCode } from "../src/adapters/claude-code.mjs";
import { readAllSources } from "../src/sources.mjs";
import { summarizeSources, renderMarkdown, assembleProfile } from "../src/profile.mjs";
import { assessAgainstLogs } from "../src/consistency.mjs";
import { assessGroundedness } from "../src/groundedness.mjs";
import { baseProfile } from "./factories.mjs";

// Every fixture folder is removed once the file's tests end.
const made = [];
const mkdtempSync = (prefix) => { const d = mkdtempRaw(prefix); made.push(d); return d; };
test.after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const ONLY_CLAUDE = {
  opencode: { disabled: true },
  codex: { disabled: true },
  pi: { disabled: true },
  cursor: { disabled: true },
  gemini: { disabled: true }, antigravity: { disabled: true }, kimi: { disabled: true },
};

function session(dir, sid, entrypoint) {
  const base = { sessionId: sid, cwd: "/Users/dee/proj", version: "2.1.0", ...(entrypoint ? { entrypoint } : {}) };
  const lines = [
    { ...base, type: "user", uuid: `${sid}-u`, parentUuid: null, timestamp: "2026-05-01T10:00:00.000Z", message: { role: "user", content: "label this passage" } },
    { ...base, type: "assistant", uuid: `${sid}-a`, parentUuid: `${sid}-u`, timestamp: "2026-05-01T10:00:05.000Z", message: { role: "assistant", model: "claude-x", content: [{ type: "text", text: "done" }] } },
  ];
  writeFileSync(join(dir, `${sid}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

function claudeRoot(spec) {
  const root = mkdtempSync(join(tmpdir(), "cc-headless-"));
  const dir = join(root, "-Users-dee-proj");
  mkdirSync(dir, { recursive: true });
  for (const [sid, ep] of spec) session(dir, sid, ep);
  return root;
}

test("claude-code adapter: an sdk-* entrypoint marks the session headless; cli and missing do not", () => {
  const root = claudeRoot([["s-cli", "cli"], ["s-sdk", "sdk-cli"], ["s-ts", "sdk-ts"], ["s-old", null]]);
  const bySid = Object.fromEntries(readClaudeCode(root).sessions.map((s) => [s.sessionId, s.headless]));
  assert.deepEqual(bySid, { "s-cli": false, "s-sdk": true, "s-ts": true, "s-old": false });
});

test("readAllSources: headless sessions leave the session list and are counted per source", () => {
  const root = claudeRoot([["s-cli", "cli"], ["h1", "sdk-cli"], ["h2", "sdk-cli"]]);
  const parsed = readAllSources({ claudeRoot: root, sources: ONLY_CLAUDE });
  assert.deepEqual(parsed.sessions.map((s) => s.sessionId), ["s-cli"]);
  assert.deepEqual(parsed.headless, { "claude-code": 2 });
});

test("readAllSources: with no headless runs the count map is empty", () => {
  const parsed = readAllSources({ claudeRoot: claudeRoot([["s-cli", "cli"]]), sources: ONLY_CLAUDE });
  assert.deepEqual(parsed.headless, {});
});

test("summarizeSources: discloses the headless count only where there is one", () => {
  const s = { sessionId: "a", source: "claude-code", firstTs: "2026-05-01T10:00:00Z", lastTs: "2026-05-01T11:00:00Z" };
  assert.equal(summarizeSources({ sessions: [s], headless: { "claude-code": 7 } })[0].headless, 7);
  assert.equal("headless" in summarizeSources({ sessions: [s] })[0], false);
});

test("summarizeSources: a source with only headless runs still gets its entry", () => {
  const s = { sessionId: "a", source: "claude-code", firstTs: "2026-05-01T10:00:00Z" };
  const out = summarizeSources({ sessions: [s], headless: { codex: 4 } });
  const cx = out.find((e) => e.source === "codex");
  assert.deepEqual(cx, { source: "codex", captureLevel: "structural", sessions: 0, attributed: 0,
    unattributed: { total: 0, temporaryFolder: 0 }, window: null, backend: null, headless: 4 });
});

test("renderMarkdown: the sources table says how many headless runs were set aside", () => {
  const p = baseProfile();
  p.authenticity = { score: 100, note: "x" };
  p.sources = [{ source: "claude-code", captureLevel: "full", sessions: 394, window: null, backend: null, headless: 2795 }];
  assert.match(renderMarkdown(p), /\| claude-code \| full \| 394 \| — \| — \| 2795 \| — \|/);
});

test("assessAgainstLogs: a headless count above the re-derived one is an excess claim", () => {
  const p = baseProfile();
  p.projects = [];
  p.volume = { products: 0, sessions: 0, instructions: 0 };
  p.sources = [{ source: "claude-code", captureLevel: "full", sessions: 0, window: null, backend: null, headless: 50 }];
  const r = assessAgainstLogs(p, [], { headless: { "claude-code": 12 } });
  assert.equal(r.excessClaims, 1);
  assert.match(r.issues[0], /50 headless runs.*12/);
  assert.equal(assessAgainstLogs(p, [], { headless: { "claude-code": 50 } }).excessClaims, 0);
});

test("groundedness: prose may cite the headless count", () => {
  const p = baseProfile();
  p.sources = [{ source: "claude-code", captureLevel: "full", sessions: 236, window: null, backend: null, headless: 2795 }];
  p.summary = "Runs 2795 headless labelling jobs beside 236 sessions across 30 products, with 3800 instructions.";
  const g = assessGroundedness(p);
  assert.equal(g.supported, g.total, JSON.stringify(g));
});

test("claude-code adapter: a headless session's compaction summary does not reach the narrative", () => {
  const root = mkdtempSync(join(tmpdir(), "cc-headless-sum-"));
  const dir = join(root, "-Users-dee-proj");
  mkdirSync(dir, { recursive: true });
  const summary = "S".repeat(300);
  const lines = (sid, entrypoint) => [
    { sessionId: sid, entrypoint, cwd: "/Users/dee/proj", type: "user", uuid: `${sid}-u`, parentUuid: null, timestamp: "2026-05-01T10:00:00.000Z", message: { role: "user", content: "Your task is to create a detailed summary of the conversation so far." } },
    { sessionId: sid, entrypoint, cwd: "/Users/dee/proj", type: "assistant", uuid: `${sid}-a`, parentUuid: `${sid}-u`, timestamp: "2026-05-01T10:00:05.000Z", message: { role: "assistant", content: [{ type: "text", text: `${sid}:${summary}` }] } },
  ];
  for (const [sid, ep] of [["human", "cli"], ["batch", "sdk-cli"]]) {
    writeFileSync(join(dir, `${sid}.jsonl`), lines(sid, ep).map((l) => JSON.stringify(l)).join("\n") + "\n");
  }
  const got = readClaudeCode(root).compactionSummaries;
  assert.equal(got.length, 1);
  assert.equal(got[0].ts, "2026-05-01T10:00:05.000Z");
  assert.ok(got[0].text.startsWith("human:"));
});

test("assembleProfile: a history with no human projects earns no verification-heavy tag", () => {
  const p = assembleProfile({ contact: { name: "X" }, projects: [], narrative: null, fingerprint: {}, forensics: {} });
  assert.equal(p.cognitive.tags.includes("verification-heavy"), false);
});

test("claude-code adapter: a summary request in one session does not capture the next session's reply", () => {
  const root = mkdtempSync(join(tmpdir(), "cc-headless-flag-"));
  const dir = join(root, "-Users-dee-proj");
  mkdirSync(dir, { recursive: true });
  const rec = (sid, entrypoint, type, content, n) => ({
    sessionId: sid, entrypoint, cwd: "/Users/dee/proj", type, uuid: `${sid}-${n}`, parentUuid: null,
    timestamp: `2026-05-01T10:00:0${n}.000Z`, message: { role: type, content },
  });
  writeFileSync(join(dir, "a-batch.jsonl"), JSON.stringify(rec("batch", "sdk-cli", "user", "Your task is to create a detailed summary of the conversation.", 1)) + "\n");
  writeFileSync(join(dir, "b-human.jsonl"), JSON.stringify(rec("human", "cli", "assistant", [{ type: "text", text: "R".repeat(300) }], 2)) + "\n");
  assert.deepEqual(readClaudeCode(root).compactionSummaries, []);
});

test("readAllSources: files that hold only headless sessions leave the file list", () => {
  const root = claudeRoot([["s-cli", "cli"], ["h1", "sdk-cli"]]);
  const parsed = readAllSources({ claudeRoot: root, sources: ONLY_CLAUDE });
  assert.deepEqual(parsed.files.map((f) => f.relPath.split(/[\\/]/).pop()), ["s-cli.jsonl"]);
});

test("readAllSources: a headless Claude Code file never removes another source's file with the same relative path", () => {
  const rel = join("2026", "05", "01");
  const uuid = "11111111-2222-7333-8444-555555555555";
  const cc = mkdtempSync(join(tmpdir(), "cc-collide-"));
  const cx = mkdtempSync(join(tmpdir(), "cx-collide-"));
  try {
    mkdirSync(join(cc, rel), { recursive: true });
    session(join(cc, rel), `rollout-${uuid}`, "sdk-cli");
    mkdirSync(join(cx, rel), { recursive: true });
    const T = (s) => `2026-05-01T10:00:0${s}.000Z`;
    const lines = [
      { timestamp: T(0), type: "session_meta", payload: { id: "cx1", cwd: "/Users/dee/proj", originator: "codex-tui", cli_version: "0.60.0" } },
      { timestamp: T(1), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "fix the build" }] } },
    ];
    writeFileSync(join(cx, rel, `rollout-${uuid}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n{not json\n");
    const parsed = readAllSources({ claudeRoot: cc, sources: { ...ONLY_CLAUDE, codex: { root: cx } } });
    assert.equal(parsed.headless["claude-code"], 1);
    assert.ok(parsed.sessions.some((s) => s.source === "codex"), "the codex session is read");
    assert.ok(parsed.files.some((f) => f.malformed > 0), "the codex file, with its malformed line, stays in the file list");
  } finally {
    rmSync(cc, { recursive: true, force: true });
    rmSync(cx, { recursive: true, force: true });
  }
});

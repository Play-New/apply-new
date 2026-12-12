// Prompt samples and the directing/co-thinking split read only what the person
// wrote. Agents, tools and pastes write into "user" turns too; these shapes come
// from real logs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readClaudeCode } from "../src/adapters/claude-code.mjs";
import { readCodex } from "../src/adapters/codex.mjs";
import { readPi } from "../src/adapters/pi.mjs";
import { redactText } from "../src/redact.mjs";

const userTexts = (parsed) => parsed.sessions.flatMap((s) => s.messages.filter((m) => m.role === "user").map((m) => m.textRedacted.trim()).filter(Boolean));

function claude(records) {
  const root = mkdtempSync(join(tmpdir(), "cc-auth-"));
  try {
    const dir = join(root, "-Users-dee-proj");
    mkdirSync(dir, { recursive: true });
    const lines = records.map(([content, extra], i) => ({
      type: "user", sessionId: "s1", cwd: "/Users/dee/proj", entrypoint: "cli", uuid: `u${i}`,
      timestamp: `2026-05-01T10:00:${String(i).padStart(2, "0")}.000Z`, message: { role: "user", content }, ...extra,
    }));
    writeFileSync(join(dir, "s1.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return readClaudeCode(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("claude code: subagent prompts, team messages, workflow tasks and pastes are not the person's words", () => {
  const parsed = claude([
    ["You are a careful labeler. Work only inside the folder review.", { isSidechain: true }],
    ['<teammate-message teammate_id="team-lead" summary="relabel B">You relabel passages</teammate-message>'],
    ['Another Claude session sent a message:\n<teammate-message teammate_id="pool2" color="yellow">{"done":true}</teammate-message>'],
    ["[Workflow harness — computed task] The task text below was computed at runtime by a workflow script."],
    [[{ type: "text", text: '<pasted_content id="4b2d">Ciao, la chiave è questa</pasted_content id="4b2d">\nriassumi questa mail' }]],
    ["<artifact-content-authored-by-others/> The summarized conversation included Artifact content written by others."],
    ["fix the login bug please"],
  ]);
  assert.deepEqual(userTexts(parsed), ["riassumi questa mail", "fix the login bug please"]);
});

function codex(meta, userTextsIn) {
  const base = mkdtempSync(join(tmpdir(), "codex-auth-"));
  try {
    const dir = join(base, "sessions", "2026", "12", "01");
    mkdirSync(dir, { recursive: true });
    const rec = (type, payload, n) => ({ timestamp: `2026-12-01T10:00:${String(n).padStart(2, "0")}.000Z`, type, payload });
    const lines = [rec("session_meta", { id: "s", cwd: "/Users/alice/proj", cli_version: "0.173.0", ...meta }, 0),
      ...userTextsIn.map((t, i) => rec("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: t }] }, i + 1))];
    writeFileSync(join(dir, "rollout-2026-12-01T10-00-00-11111111-2222-7333-8444-555555555555.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return readCodex(join(base, "sessions"));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

test("codex: the new AGENTS.md dump is framework text", () => {
  const parsed = codex({ originator: "codex-tui", source: "vscode" }, ["# AGENTS.md instructions\n\n<INSTRUCTIONS>\nrules\n</INSTRUCTIONS>", "run the tests"]);
  assert.deepEqual(userTexts(parsed), ["run the tests"]);
});

test("codex: a codex exec run is headless, like claude -p", () => {
  const parsed = codex({ originator: "codex_exec", source: "exec" }, ["You are reviewer T1. Read INSTRUCTIONS.md"]);
  assert.equal(parsed.sessions[0].headless, true);
  assert.equal(codex({ originator: "codex-tui", source: "cli" }, ["hi"]).sessions[0].headless, false);
});

test("codex: a subagent session (approval guardian, spawned thread) carries no person's words", () => {
  const guardian = codex({ originator: "codex_exec", source: { subagent: { other: "guardian" } } }, ["The following is the Codex agent history added since your last approval assessment."]);
  assert.deepEqual(userTexts(guardian), []);
  const spawned = codex({ originator: "codex_exec", source: { subagent: { thread_spawn: { parent_thread_id: "p", depth: 1 } } } }, ["Review the standards axis"]);
  assert.deepEqual(userTexts(spawned), []);
});

test("pi: an auto-compaction failure turn is not the person's words", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-auth-"));
  try {
    const dir = join(root, "sessions", "--Users-alice-proj--");
    mkdirSync(dir, { recursive: true });
    const msg = (id, text, n) => ({ type: "message", id, parentId: null, timestamp: `2026-01-02T03:04:0${n}.000Z`, message: { role: "user", content: [{ type: "text", text }] } });
    const lines = [{ type: "session", id: "p1", timestamp: "2026-01-02T03:04:00.000Z", version: 3, cwd: "/Users/alice/proj" },
      msg("m1", "Auto-compaction failed: Turn prefix summarization failed: 429 Rate limit reached", 1), msg("m2", "keep going", 2)];
    writeFileSync(join(dir, "2026-01-02T03-04-05-000Z_019f0000-1111-7222-8333-444444444444.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    assert.deepEqual(userTexts(readPi(join(root, "sessions"))), ["keep going"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an SSH key fingerprint is redacted", () => {
  const out = redactText("la chiave è SHA256:D/XM//1fdqbgcJemW1RhudaFpkUIaRGuiuB2F0HVhGU ok");
  assert.doesNotMatch(out, /D\/XM\/\/1fdq/);
  assert.match(out, /la chiave è .* ok/);
  assert.doesNotMatch(redactText("eccolo ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFEWbxl23JrGjNKHOPq6GKhq3oF3Upc69CmnSnaa/NL0 me@laptop"), /AAAAC3NzaC1l/);
});

// The agy adapter reads transcripts under brain/ and nothing but the working
// folder from conversation_summaries.db; only the typed request is the
// person's words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { readAntigravity } from "../src/adapters/antigravity.mjs";

const require = createRequire(import.meta.url);
let sqlite = null;
try { sqlite = require("node:sqlite"); } catch { /* Node < 22.5 */ }

function fixture({ db = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "agy-"));
  const logs = join(root, "brain", "conv-1", ".system_generated", "logs");
  mkdirSync(logs, { recursive: true });
  const step = (i, o) => JSON.stringify({ step_index: i, status: "DONE", created_at: `2026-12-06T08:14:0${i}Z`, ...o });
  writeFileSync(join(logs, "transcript_full.jsonl"), [
    step(0, { type: "USER_INPUT", source: "USER_EXPLICIT", content: "<USER_REQUEST>\nfix the flaky login test\n</USER_REQUEST>\n<ADDITIONAL_METADATA>The current local time is: 2026-12-06T09:14:02+01:00.</ADDITIONAL_METADATA>" }),
    step(1, { type: "PLANNER_RESPONSE", source: "MODEL", model: "gemini-x", content: "Reading the test.", tool_calls: [
      { name: "read_file", args: { Path: "/Users/dee/acme/login.test.ts" } },
      { name: "run_command", args: { CommandLine: "npm test" } },
      { name: "write_file", args: { Path: "/Users/dee/acme/login.test.ts", Content: "secret body" } },
      { name: "search_web", args: { query: "vitest retry" } },
    ] }),
    step(2, { type: "GENERIC", source: "MODEL", content: "Created At: 2026-12-06T08:14:12Z\ntool output" }),
    step(3, { type: "SYSTEM_MESSAGE", source: "SYSTEM", content: "<SYSTEM_MESSAGE>internal</SYSTEM_MESSAGE>" }),
    "{not json",
  ].join("\n") + "\n");
  if (db && sqlite) {
    const d = new sqlite.DatabaseSync(join(root, "conversation_summaries.db"));
    d.exec("CREATE TABLE conversation_summaries (conversation_id text, title text, workspace_uris text)");
    d.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?)").run("conv-1", "private title", JSON.stringify([pathToFileURL("/Users/dee/acme").href]));
    d.close();
  }
  return root;
}

test("user words, tool calls and the working folder", () => {
  const root = fixture();
  try {
    const parsed = readAntigravity(root);
    assert.equal(parsed.sessions.length, 1);
    const s = parsed.sessions[0];
    assert.equal(s.source, "antigravity");
    if (sqlite) {
      assert.equal(s.cwdRaw, fileURLToPath(pathToFileURL("/Users/dee/acme")));
      assert.match(s.cwdRedacted, /\/Users\/⟨user⟩\/acme$/);
    }
    assert.deepEqual(s.messages.map((m) => [m.role, m.textRedacted]), [["user", "fix the flaky login test"], ["assistant", "Reading the test."]]);
    const uses = s.messages[1].toolUses;
    assert.deepEqual(uses.map((u) => u.name), ["Read", "Bash", "Write", "WebSearch"]);
    assert.equal(uses[1].cmd, "npm test");
    assert.equal(uses[3].q, "vitest retry");
    assert.doesNotMatch(JSON.stringify(parsed), /secret body|private title|ADDITIONAL_METADATA|internal/);
    assert.equal(parsed.stats.malformedLines, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("without the summaries database the working folder is unknown", () => {
  const root = fixture({ db: false });
  try {
    const s = readAntigravity(root).sessions[0];
    assert.equal(s.cwdRaw, "");
    assert.equal(s.projectLabel, "project-unknown");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing root reads as empty", () => {
  assert.deepEqual(readAntigravity(join(tmpdir(), "no-such-agy-root")).sessions, []);
});

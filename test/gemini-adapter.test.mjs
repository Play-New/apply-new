// The Gemini CLI adapter reads chats under tmp/, resolves the project path
// from .project_root or a hashed projects.json key, and keeps only typed and
// reply text; a failed or cancelled call is a failed result.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { readGemini } from "../src/adapters/gemini.mjs";

const chat = (id, messages) => JSON.stringify({ sessionId: id, projectHash: "h", startTime: "2026-03-02T13:48:00Z", messages });
const msgs = [
  { id: "m1", type: "user", timestamp: "2026-03-02T13:48:01Z", content: [{ text: "rename the config loader" }] },
  { id: "m2", type: "gemini", timestamp: "2026-03-02T13:48:05Z", model: "gemini-x", content: "Looking at it.", thoughts: [{ subject: "s", description: "abcd" }], toolCalls: [
    { id: "c1", name: "read_file", args: { file_path: "/Users/dee/acme/config.ts" }, status: "success", result: [{ text: "file body" }] },
    { id: "c2", name: "write_file", args: { file_path: "/Users/dee/acme/config.ts", content: "secret body" }, status: "cancelled" },
    { id: "c3", name: "run_shell_command", args: { command: "npm test" }, status: "success" },
  ] },
  { id: "m3", type: "info", timestamp: "2026-03-02T13:48:06Z", content: "Request cancelled." },
];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "gemini-"));
  mkdirSync(join(root, "tmp", "acme", "chats"), { recursive: true });
  writeFileSync(join(root, "tmp", "acme", ".project_root"), "/Users/dee/acme\n");
  writeFileSync(join(root, "tmp", "acme", "chats", "session-2026-03-02T13-48-aaaa.json"), chat("s1", msgs));
  const old = createHash("sha256").update("/Users/dee/blog").digest("hex");
  mkdirSync(join(root, "tmp", old, "chats"), { recursive: true });
  writeFileSync(join(root, "tmp", old, "chats", "session-2025-11-24T12-21-bbbb.json"), chat("s2", msgs.slice(0, 1)));
  writeFileSync(join(root, "tmp", old, "chats", "session-2025-11-25T12-21-cccc.json"), "{broken");
  writeFileSync(join(root, "projects.json"), JSON.stringify({ projects: { "/Users/dee/blog": "blog" } }));
  writeFileSync(join(root, "oauth_creds.json"), "SHOULD-NEVER-BE-READ");
  return root;
}

test("sessions, words, tools, results and project paths", () => {
  const root = fixture();
  try {
    const parsed = readGemini(root);
    assert.deepEqual(parsed.sessions.map((s) => s.cwdRaw), ["/Users/dee/blog", "/Users/dee/acme"]);
    const s = parsed.sessions.find((x) => x.sessionId === "s1");
    assert.deepEqual(s.messages.map((m) => [m.role, m.textRedacted]), [["user", "rename the config loader"], ["assistant", "Looking at it."]]);
    const a = s.messages[1];
    assert.deepEqual(a.toolUses.map((u) => u.name), ["Read", "Write", "Bash"]);
    assert.equal(a.toolUses[2].cmd, "npm test");
    assert.deepEqual(a.toolResults.map((r) => [r.forId, r.isError]), [["c1", false], ["c2", true], ["c3", false]]);
    assert.equal(a.thinkingChars, 4);
    assert.equal(parsed.stats.malformedLines, 1);
    assert.doesNotMatch(JSON.stringify(parsed), /secret body|file body|Request cancelled|SHOULD-NEVER/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing root reads as empty", () => {
  assert.deepEqual(readGemini(join(tmpdir(), "no-such-gemini-root")).sessions, []);
});

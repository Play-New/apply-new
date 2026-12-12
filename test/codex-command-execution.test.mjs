// Recent Codex runs shell commands from JavaScript inside one custom tool,
// `exec`; the command itself is recorded as a CommandExecution event. Each
// one is a Bash call with its exit status; a command the user typed is not
// the agent's, and a session already logging shell calls is not counted twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readCodex } from "../src/adapters/codex.mjs";

const rec = (type, payload, n) => ({ timestamp: `2026-12-01T10:00:${String(n).padStart(2, "0")}.000Z`, type, payload });
const cmdItem = (id, cmd, { exit = 0, status = "completed", source = "unified_exec_startup" } = {}) =>
  ({ type: "item_completed", item: { type: "CommandExecution", id, command: ["/bin/zsh", "-lc", cmd], cwd: "/Users/alice/proj", exit_code: exit, status, source, aggregated_output: "SECRET OUTPUT" } });

function read(lines) {
  const base = mkdtempSync(join(tmpdir(), "codex-ce-"));
  try {
    const dir = join(base, "sessions", "2026", "12", "01");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "rollout-2026-12-01T10-00-00-11111111-2222-7333-8444-555555555555.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return readCodex(join(base, "sessions"));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const head = [
  rec("session_meta", { id: "s", cwd: "/Users/alice/proj", originator: "codex-tui", cli_version: "0.130.0" }, 0),
  rec("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "run the tests and commit" }] }, 1),
  rec("response_item", { type: "custom_tool_call", name: "exec", call_id: "x1", input: "await eval(load(\"do\"))" }, 2),
];

test("CommandExecution events become Bash calls with their outcome", () => {
  const s = read([...head,
    rec("event_msg", cmdItem("c1", "npm test", { exit: 1, status: "failed" }), 3),
    rec("event_msg", cmdItem("c2", "git commit -m fix"), 4),
    rec("event_msg", cmdItem("c3", "ls", { source: "user_shell" }), 5),
  ]).sessions[0];
  const uses = s.messages.flatMap((m) => m.toolUses).filter((u) => u.name === "Bash");
  assert.deepEqual(uses.map((u) => u.cmd), ["npm test", "git commit -m fix"]);
  const results = new Map(s.messages.flatMap((m) => m.toolResults).map((r) => [r.forId, r.isError]));
  assert.equal(results.get("c1"), true);
  assert.equal(results.get("c2"), false);
  assert.doesNotMatch(JSON.stringify(s), /SECRET OUTPUT/);
});

test("a session that logs shell function calls does not count its events twice", () => {
  const s = read([...head,
    rec("response_item", { type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: "npm test" }), call_id: "f1" }, 3),
    rec("event_msg", cmdItem("c1", "npm test"), 4),
  ]).sessions[0];
  assert.equal(s.messages.flatMap((m) => m.toolUses).filter((u) => u.name === "Bash").length, 1);
});

const fileChange = (id, changes, status) => ({
  type: "item_completed", item: { type: "FileChange", id, changes, status, stdout: "TOY_STDOUT", stderr: "TOY_STDERR" },
});

test("FileChange keeps only redacted edit paths, using the destination for a move", () => {
  const parsed = read([...head,
    rec("event_msg", fileChange("edit1", {
      "/Users/toybox/kit/old.js": { type: "update", unified_diff: "+TOY_DIFF", move_path: "/Users/toybox/kit/new.js" },
      "/Users/toybox/kit/page.css": { type: "add", unified_diff: "+TOY_DIFF", move_path: null },
    }, "completed"), 3),
  ]);
  const edits = parsed.sessions[0].messages.flatMap((m) => m.toolUses).filter((u) => u.name === "Edit");
  assert.deepEqual(edits, [
    { id: "edit1-0", resultId: "edit1", name: "Edit", path: "/Users/⟨user⟩/kit/new.js", cmd: "", q: "" },
    { id: "edit1-1", resultId: "edit1", name: "Edit", path: "/Users/⟨user⟩/kit/page.css", cmd: "", q: "" },
  ]);
  assert.doesNotMatch(JSON.stringify(parsed), /TOY_DIFF|TOY_STDOUT|TOY_STDERR|toybox|old\.js/);
});

test("FileChange counts a matching apply_patch once and keeps independent edits without status", () => {
  const changes = { "/toy/kit/tile.js": { type: "update" } };
  const s = read([...head,
    rec("response_item", { type: "custom_tool_call", name: "apply_patch", call_id: "patch1",
      input: "*** Begin Patch\n*** Update File: /toy/kit/tile.js\n+blue\n*** End Patch" }, 3),
    rec("event_msg", fileChange("patch1", changes, "completed"), 4),
    rec("event_msg", fileChange("patch2", { "/toy/kit/unused.js": { type: "delete" } }), 5),
    rec("event_msg", fileChange("patch3", changes, "failed"), 6),
    rec("event_msg", fileChange("patch4", changes, "declined"), 7),
  ]).sessions[0];
  const edits = s.messages.flatMap((m) => m.toolUses).filter((u) => u.name === "Edit");
  assert.deepEqual(edits.map((u) => u.path), ["/toy/kit/tile.js", "/toy/kit/unused.js"]);
  assert.equal(edits[1].op, "delete");
});

test("FileChange before apply_patch keeps the destination and a second call on the same path", () => {
  const s = read([...head,
    rec("event_msg", fileChange("move", { "/toy/a.js": { type: "update", move_path: "/toy/b.js" } }, "completed"), 3),
    rec("response_item", { type: "custom_tool_call", name: "apply_patch", call_id: "move",
      input: "*** Begin Patch\n*** Update File: /toy/a.js\n*** Move to: /toy/b.js\n*** End Patch" }, 4),
    rec("event_msg", fileChange("again", { "/toy/b.js": { type: "update" } }, "completed"), 5),
  ]).sessions[0];
  const edits = s.messages.flatMap((m) => m.toolUses).filter((u) => u.name === "Edit");
  assert.deepEqual(edits.map((u) => u.path), ["/toy/b.js", "/toy/b.js"]);
});

test("malformed FileChange collections produce no edits and cannot hide a classic patch", () => {
  const s = read([...head,
    rec("event_msg", fileChange("empty", null), 3),
    rec("event_msg", fileChange("broken", [{ type: "add" }]), 4),
    rec("response_item", { type: "custom_tool_call", name: "apply_patch", call_id: "broken",
      input: "*** Begin Patch\n*** Delete File: /toy/old.js\n*** End Patch" }, 5),
  ]).sessions[0];
  const edits = s.messages.flatMap((m) => m.toolUses).filter((u) => u.name === "Edit");
  assert.deepEqual(edits.map((u) => u.path), ["/toy/old.js"]);
});

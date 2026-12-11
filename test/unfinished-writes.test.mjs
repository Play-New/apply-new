// A file counts as authored only when its write finished well, and one file
// counts once however its path was spelled.
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeAgenticLiteracy } from "../src/agentic-literacy.mjs";

const builds = (session) => computeAgenticLiteracy({ sessions: [session] }).builds;
const write = (path, id = "w1") => ({ role: "assistant", toolUses: [{ id, name: "Write", path }] });

test("a Claude Code session cut off on its first write authors nothing", () => {
  assert.equal(builds({ source: "claude-code", cwdRedacted: "/r", messages: [write("/r/AGENTS.md")] }).projectMemoryFiles, 0);
});

test("a source that logs no results keeps counting the write (cursor)", () => {
  assert.equal(builds({ source: "cursor", cwdRedacted: "/r", messages: [write("/r/AGENTS.md")] }).projectMemoryFiles, 1);
});

test("an OpenCode write still running authors nothing", () => {
  const s = {
    source: "opencode", cwdRedacted: "/r",
    messages: [write("/r/AGENTS.md"), { role: "user", toolUses: [], toolResults: [{ forId: "w1", isError: true, bytes: 0 }] }],
  };
  assert.equal(builds(s).projectMemoryFiles, 0);
});

test("sub/../AGENTS.md and AGENTS.md are one file", () => {
  const s = { source: "cursor", cwdRedacted: "/r", messages: [write("AGENTS.md", "a"), write("sub/../AGENTS.md", "b")] };
  assert.equal(builds(s).projectMemoryFiles, 1);
});

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readOpencodeJson } from "../src/adapters/opencode.mjs";

test("opencode adapter: a write whose state is still running authors nothing", () => {
  const base = mkdtempSync(join(tmpdir(), "oc-running-"));
  const root = join(base, "storage");
  const w = (rel, obj) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), JSON.stringify(obj)); };
  try {
    w("session/p/s.json", { id: "ses_1", directory: "/r", time: { created: 1 } });
    w("message/ses_1/m.json", { id: "msg_1", role: "assistant", time: { created: 2 } });
    w("part/msg_1/p.json", { id: "prt_1", type: "tool", tool: "write", callID: "c1", state: { status: "running", input: { filePath: "/r/AGENTS.md" } } });
    assert.equal(computeAgenticLiteracy(readOpencodeJson(root)).builds.projectMemoryFiles, 0);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

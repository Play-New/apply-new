// BUILDS counts what the candidate wrote, not what they opened. A skill lives
// at skills/<name>/SKILL.md under .claude, .codex, .agents or a plugin root,
// and AGENTS.md is project memory just as CLAUDE.md is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeAgenticLiteracy } from "../src/agentic-literacy.mjs";

const run = (uses) =>
  computeAgenticLiteracy({
    sessions: [{ messages: [{ role: "assistant", toolUses: uses.map(([name, path]) => ({ name, path })) }] }],
  }).builds;

test("a skill counts in any skills/<name>/SKILL.md layout", () => {
  const b = run([
    ["Write", "/Users/⟨user⟩/.claude/skills/a/SKILL.md"],
    ["Edit", "/Users/⟨user⟩/.codex/skills/b/SKILL.md"],
    ["Write", "/Users/⟨user⟩/repo/.agents/skills/c/SKILL.md"],
    ["MultiEdit", "/Users/⟨user⟩/plugin/skills/d/SKILL.md"],
  ]);
  assert.equal(b.skillsAuthored, 4);
});

test("reading a skill, a command, an agent or project memory is not authoring", () => {
  const b = run([
    ["Read", "/Users/⟨user⟩/.claude/skills/a/SKILL.md"],
    ["Read", "/Users/⟨user⟩/.claude/commands/x.md"],
    ["Read", "/Users/⟨user⟩/.claude/agents/y.md"],
    ["Grep", "/Users/⟨user⟩/repo/CLAUDE.md"],
    ["Read", "/Users/⟨user⟩/.claude/settings.json"],
  ]);
  assert.deepEqual(b, { skillsAuthored: 0, commandsAuthored: 0, agentsAuthored: 0, hooksEdited: 0, projectMemoryFiles: 0 });
});

test("AGENTS.md is project memory beside CLAUDE.md", () => {
  const b = run([
    ["Edit", "/Users/⟨user⟩/repo/CLAUDE.md"],
    ["Write", "/Users/⟨user⟩/repo/AGENTS.md"],
    ["Edit", "/Users/⟨user⟩/other/AGENTS.md"],
  ]);
  assert.equal(b.projectMemoryFiles, 3);
});

test("a file merely named skills/.../SKILL.md elsewhere in a path still needs the skills/<name>/ shape", () => {
  const b = run([["Write", "/Users/⟨user⟩/repo/docs/SKILL.md"]]);
  assert.equal(b.skillsAuthored, 0);
});

// Adapter-to-lens: what the Codex and Claude Code logs really carry.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readCodex } from "../src/adapters/codex.mjs";
import { renderMarkdown } from "../src/profile.mjs";
import { baseProfile } from "./factories.mjs";

function codexBuilds(patch, output) {
  const root = mkdtempSync(join(tmpdir(), "builds-codex-"));
  try {
    const dir = join(root, "2026", "01", "15");
    mkdirSync(dir, { recursive: true });
    const rec = (type, payload, n) => ({ timestamp: `2026-01-15T10:00:0${n}.000Z`, type, payload });
    const lines = [
      rec("session_meta", { id: "s1", cwd: "/Users/dave/proj", originator: "codex-tui", cli_version: "0.60.0", model_provider: "openai" }, 0),
      rec("turn_context", { cwd: "/Users/dave/proj", model: "gpt-5.5" }, 1),
      rec("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "go" }] }, 2),
      rec("response_item", { type: "custom_tool_call", call_id: "p1", name: "apply_patch", input: `*** Begin Patch\n${patch}\n*** End Patch` }, 3),
      rec("response_item", { type: "custom_tool_call_output", call_id: "p1", ...output }, 4),
      rec("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] }, 5),
    ];
    writeFileSync(join(dir, "rollout-2026-01-15T10-00-00-11111111-2222-7333-8444-555555555555.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return computeAgenticLiteracy(readCodex(root)).builds;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("codex: a relative skill path written by apply_patch counts", () => {
  const b = codexBuilds("*** Add File: skills/review/SKILL.md\n+x", { status: "completed", output: "ok" });
  assert.equal(b.skillsAuthored, 1);
});

test("codex: deleting AGENTS.md is not writing project memory", () => {
  const b = codexBuilds("*** Delete File: AGENTS.md", { status: "completed", output: "ok" });
  assert.equal(b.projectMemoryFiles, 0);
});

test("codex: a failed patch authors nothing", () => {
  const b = codexBuilds("*** Add File: skills/review/SKILL.md\n+x", { status: "failed", output: "error" });
  assert.equal(b.skillsAuthored, 0);
});

test("claude code: a write whose result is an error authors nothing", () => {
  const b = computeAgenticLiteracy({
    sessions: [{
      messages: [
        { role: "assistant", toolUses: [{ id: "t1", name: "Write", path: "/Users/⟨user⟩/.claude/skills/a/SKILL.md" }] },
        { role: "user", toolUses: [], toolResults: [{ forId: "t1", isError: true, bytes: 10 }] },
      ],
    }],
  }).builds;
  assert.equal(b.skillsAuthored, 0);
});

test("relative paths from two checkouts are two files", () => {
  const b = computeAgenticLiteracy({
    sessions: ["/Users/⟨user⟩/a", "/Users/⟨user⟩/b"].map((cwd) => ({
      cwdRedacted: cwd,
      messages: [{ role: "assistant", toolUses: [{ name: "Edit", path: "AGENTS.md" }] }],
    })),
  }).builds;
  assert.equal(b.projectMemoryFiles, 2);
});

test("the rendered BUILDS block names both project memory files", () => {
  const p = baseProfile();
  p.authenticity = { score: 100, note: "x" };
  p.agenticLiteracy = {
    uses: { subagentDelegations: 0, taskTrackingEvents: 0, builtinSlashInvocations: 0, customSkillsCommands: { distinct: 0, invocations: 0 }, publicMcp: { servers: 0, calls: 0 }, customMcp: { servers: 0, tools: 0, calls: 0 } },
    builds: { skillsAuthored: 0, commandsAuthored: 0, agentsAuthored: 0, hooksEdited: 0, projectMemoryFiles: 1 },
    designs: { plansFirst: 0, subtaskTracking: 0, clarifies: 0 },
  };
  assert.match(renderMarkdown(p), /Project memory files \(CLAUDE\.md, AGENTS\.md\): 1/);
});

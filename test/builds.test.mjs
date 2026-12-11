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

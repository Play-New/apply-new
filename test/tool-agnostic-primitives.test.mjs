// The same primitive counts the same in every coding agent: a Codex
// spawn_agent is a delegation like a Claude Code Agent call, an opencode
// `skill` is a skill invocation like Claude Code's `Skill`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeAgenticLiteracy } from "../src/agentic-literacy.mjs";

const sess = (source, names) => ({
  source, cwdRedacted: "/r/p",
  messages: [{ role: "assistant", ts: "2026-05-01T10:00:00Z", toolUses: names.map((name, i) => ({ id: `t${i}`, name, path: "", cmd: "", q: "" })), toolResults: [] }],
});
const uses = (sessions) => computeAgenticLiteracy({ sessions }).uses;

test("delegation and agent messaging across agents", () => {
  const u = uses([sess("claude-code", ["Agent", "SendMessage"]), sess("codex", ["spawn_agent", "send_message", "wait"]), sess("opencode", ["Task"])]);
  assert.equal(u.subagentDelegations, 3);
  assert.equal(u.agentMessages, 2);
  assert.equal(u.backgroundTasks, 1);
});

test("skill invocations, background work and workflows", () => {
  const u = uses([sess("claude-code", ["Skill", "Skill", "Monitor", "TaskStop", "Workflow"]), sess("opencode", ["skill"])]);
  assert.equal(u.skillInvocations, 3);
  assert.equal(u.backgroundTasks, 2);
  assert.equal(u.workflows, 1);
});

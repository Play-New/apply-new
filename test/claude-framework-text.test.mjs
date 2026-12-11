// Claude Code writes framework text into user records: reminders, loaded skill
// bodies (isMeta), task notifications, slash-command wrappers, local command
// output, continuation summaries. None of it is the person's words; the
// arguments typed after a slash command are.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readClaudeCode } from "../src/adapters/claude-code.mjs";
import { computeAgenticLiteracy } from "../src/agentic-literacy.mjs";

function read(userContents) {
  const root = mkdtempSync(join(tmpdir(), "cc-frame-"));
  try {
    const dir = join(root, "-Users-dee-proj");
    mkdirSync(dir, { recursive: true });
    const lines = userContents.map(([content, extra], i) => ({
      type: "user", sessionId: "s1", cwd: "/Users/dee/proj", entrypoint: "cli", uuid: `u${i}`, parentUuid: i ? `u${i - 1}` : null,
      timestamp: `2026-05-01T10:00:${String(i).padStart(2, "0")}.000Z`, message: { role: "user", content }, ...extra,
    }));
    writeFileSync(join(dir, "s1.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return readClaudeCode(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const texts = (parsed) => parsed.sessions[0].messages.map((m) => m.textRedacted.trim()).filter(Boolean);

test("isMeta records and framework wrappers carry no text", () => {
  const parsed = read([
    ["Base directory for this skill: /Users/dee/.claude/skills/client-voice\n# client-voice", { isMeta: true }],
    ["<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>"],
    ["<local-command-stdout>Total cost: $1.20</local-command-stdout>"],
    ["<bash-input>git status</bash-input>"],
    ["<bash-stdout>On branch main</bash-stdout><bash-stderr></bash-stderr>"],
    ["This session is being continued from a previous conversation that ran out of context."],
    ["[Request interrupted by user for tool use]"],
    [[{ type: "text", text: "<system-reminder>Remember the rules</system-reminder>" }, { type: "text", text: "fix the login bug please" }]],
  ]);
  assert.deepEqual(texts(parsed), ["fix the login bug please"]);
});

test("a slash command keeps its arguments as text and still counts as a command", () => {
  const parsed = read([["<command-message>review is running…</command-message>\n<command-name>/review</command-name>\n<command-args>the auth module</command-args>"]]);
  assert.deepEqual(texts(parsed), ["the auth module"]);
  const lit = computeAgenticLiteracy(parsed);
  assert.equal(lit.uses.customSkillsCommands.invocations + lit.uses.builtinSlashInvocations, 1);
});

// What leaves at submit is rebuilt from the logs: a number edited into
// candidate.json leaves at the logs' value, while the candidate's prose,
// project choice and artifacts survive.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readClaudeCode } from "../src/adapters/claude-code.mjs";
import { fixedWindow } from "../src/window.mjs";
import { rebuildFromLogs } from "../src/rebuild.mjs";
import { buildPayload } from "../src/submit.mjs";

const window = fixedWindow(Date.parse("2026-05-02T00:00:00Z"));

const base = mkdtempSync(join(import.meta.dirname, ".tmp-rebuild-"));
test.after(() => rmSync(base, { recursive: true, force: true }));
const repo = join(base, "acme");
mkdirSync(join(repo, ".git"), { recursive: true });
const logs = join(base, "logs", "-proj");
mkdirSync(logs, { recursive: true });
const rec = (i, type, content) => ({
  type, sessionId: "s1", cwd: repo, entrypoint: "cli", uuid: `u${i}`, parentUuid: i ? `u${i - 1}` : null,
  timestamp: `2026-05-01T10:00:0${i}.000Z`, message: { role: type, content },
});
writeFileSync(join(logs, "s1.jsonl"), [
  rec(0, "user", "add the login page and commit it"),
  rec(1, "assistant", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "git commit -m login" } }]),
  rec(2, "user", [{ type: "tool_result", tool_use_id: "t1", content: "ok" }]),
].map((r) => JSON.stringify(r)).join("\n") + "\n");
const parsed = readClaudeCode(join(base, "logs"));

test("numbers come from the logs; prose, choice and artifacts from the file", () => {
  const honest = rebuildFromLogs({ window, contact: { name: "X", email: "x@example.com", city: "Milano", status: "looking" }, projects: [{ id: "p1", repoLabel: "acme" }] }, parsed, { tz: "UTC" });
  const edited = structuredClone(honest);
  edited.projects[0].landing.commits = 400;
  edited.projects[0].did = "Built the login flow.";
  edited.projects[0].artifact = { type: "url", url: "https://example.com", label: "demo" };
  edited.agenticLiteracy.builds.skillsAuthored = 50;
  edited.volume.sessions = 900;
  edited.summary = "Ships small, checked changes.";
  edited.domains = [{ label: "auth", products: 7, sessions: 80, note: "login work" }];

  const out = rebuildFromLogs(edited, parsed, { tz: "UTC" });
  assert.equal(out.projects[0].landing.commits, 1);
  assert.equal(out.agenticLiteracy.builds.skillsAuthored, 0);
  assert.equal(out.volume.sessions, 1);
  assert.equal(out.projects[0].did, "Built the login flow.");
  assert.equal(out.summary, "Ships small, checked changes.");
  assert.deepEqual(out.projects[0].artifact, edited.projects[0].artifact);

  const payload = buildPayload(out);
  assert.deepEqual(payload.domains, [{ label: "auth", note: "login work" }]);
});

test("submit rebuilds the log checks and score even after a profile edit", () => {
  const edited = {
    window, contact: { email: "sample@example.invalid" },
    authenticity: { score: 100, checks: [{ id: "malformed_lines", status: "pass" }] },
  };
  const logs = { ...parsed, files: parsed.files.map((file) => ({ ...file, malformed: 1 })) };
  const { authenticity } = buildPayload(rebuildFromLogs(edited, logs, { tz: "UTC" }));
  assert.equal(authenticity.score, 75);
  assert.deepEqual(authenticity.checks?.find((c) => c.id === "malformed_lines"), { id: "malformed_lines", status: "flag" });
});

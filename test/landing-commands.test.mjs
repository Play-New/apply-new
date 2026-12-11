// Commits, reverts and checks are what the shell ran, read at each
// sub-command's executable: a mention inside echo, grep or a message is text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { buildDigest } from "../src/digest.mjs";

const base = mkdtempSync(join(import.meta.dirname, ".tmp-landing-"));
test.after(() => rmSync(base, { recursive: true, force: true }));
const repo = join(base, "acme");
mkdirSync(join(repo, ".git"), { recursive: true });

const landing = (cmds) => buildDigest({
  sessions: [{
    source: "claude-code", cwdRaw: repo, cwdRedacted: repo.replace(/\\/g, "/"),
    messages: [{ role: "assistant", ts: "2026-05-01T10:00:00.000Z", textRedacted: "", toolUses: cmds.map((cmd) => ({ name: "Bash", path: "", cmd, q: "" })) }],
  }],
}).projects[0].landing;

test("mentions in echo, grep or a commit message count nothing", () => {
  const l = landing([`echo "remember to git commit and npm test"`, `grep -n "git revert" NOTES.md`, `rg "npm run build" docs`]);
  assert.equal(l.commits, 0);
  assert.equal(l.reverts, 0);
  assert.equal(l.checksRun, false);
});

test("real invocations count, behind -C, npx or a separator", () => {
  const l = landing([`git add -A && git -C ../acme commit -m "fix: git revert of tsc"`, `npx tsc --noEmit`, `cd web; npm run build`, `git reset --hard HEAD~1`]);
  assert.equal(l.commits, 1);
  assert.equal(l.reverts, 1);
  assert.equal(l.checksRun, true);
});

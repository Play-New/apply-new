// The repository folder comes from the candidate's logs. It reaches git as an
// argument, never through a shell: a folder named with $(...) must not run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { enrichRepo } from "../src/enrich.mjs";

test("enrichRepo: shell syntax in a folder name is data, not a command", { skip: process.platform === "win32" }, () => {
  const base = mkdtempSync(join(tmpdir(), "enrich-shell-"));
  const cwd = process.cwd();
  try {
    const repo = join(base, "Projects", "x$(touch pwned)");
    mkdirSync(repo, { recursive: true });
    const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
    git("init", "-q");
    writeFileSync(join(repo, "README.md"), "hello\n");
    git("add", "README.md");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "first commit");
    process.chdir(base);
    const out = enrichRepo(repo);
    assert.equal(existsSync(join(base, "pwned")), false, "the folder name ran as a command");
    assert.deepEqual(out.commits, ["first commit"]);
    assert.equal(out.totalCommits, 1);
  } finally {
    process.chdir(cwd);
    rmSync(base, { recursive: true, force: true });
  }
});

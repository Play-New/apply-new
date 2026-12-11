// Products are keyed by the git repository a session ran in. The path regex
// alone took the first folder under ~/Projects, so ~/Projects/Work/acme and
// ~/Projects/Work/globex both became "Work", and every linked worktree under
// ~/Projects/_worktrees became "_worktrees". When the folder still exists, the
// key is the main repository's folder name; otherwise the regex stays.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { productKey } from "../src/digest.mjs";

const base = mkdtempSync(join(tmpdir(), "repo-root-"));
test.after(() => rmSync(base, { recursive: true, force: true }));

const home = join(base, "Users", "dee");
const acme = join(home, "Projects", "Work", "acme");
const globex = join(home, "Projects", "Work", "globex");
const wt = join(home, "Projects", "_worktrees", "acme-fix");
const nested = join(acme, ".claude", "worktrees", "spike");
const loose = join(home, "Projects", "Work", "notes");
mkdirSync(join(acme, ".git", "worktrees", "acme-fix"), { recursive: true });
mkdirSync(join(acme, ".git", "worktrees", "spike"), { recursive: true });
mkdirSync(join(acme, "apps", "web"), { recursive: true });
mkdirSync(join(globex, ".git"), { recursive: true });
mkdirSync(wt, { recursive: true });
writeFileSync(join(wt, ".git"), `gitdir: ${join(acme, ".git", "worktrees", "acme-fix")}\n`);
mkdirSync(nested, { recursive: true });
writeFileSync(join(nested, ".git"), "gitdir: ../../../.git/worktrees/spike\n");
mkdirSync(loose, { recursive: true });

// The adapters hand the digest a POSIX redacted path (toPosix), on Windows too.
const key = (cwd) => productKey(cwd, cwd.replace(home, "/Users/⟨user⟩").replace(/\\/g, "/"));

test("two repositories under one container folder are two products", () => {
  assert.equal(key(acme), "acme");
  assert.equal(key(globex), "globex");
});

test("a session in a subfolder belongs to its repository", () => {
  assert.equal(key(join(acme, "apps", "web")), "acme");
});

test("a linked worktree resolves to its main repository", () => {
  assert.equal(key(wt), "acme");
});

test("a worktree whose gitdir is relative resolves too", () => {
  assert.equal(key(nested), "acme");
});

test("a folder that no longer exists keeps the path-based key", () => {
  assert.equal(key(join(home, "Projects", "deleted-app")), "deleted-app");
});

test("an existing folder outside any repository keeps the path-based key", () => {
  assert.equal(key(loose), "Work");
});

test("with no raw cwd (another machine's bundle) the redacted path decides", () => {
  assert.equal(productKey("", "/Users/⟨user⟩/Projects/Work/acme"), "Work");
});

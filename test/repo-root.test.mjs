// Products are keyed by the git repository a session ran in. The path regex
// alone took the first folder under ~/Projects, so ~/Projects/Work/acme and
// ~/Projects/Work/globex both became "Work", and every linked worktree under
// ~/Projects/_worktrees became "_worktrees". When the folder still exists, the
// product is its main repository; otherwise the regex stays. The resolution is
// Two repositories may share a label; submit checks claims against their sum.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveProduct, buildDigest } from "../src/digest.mjs";
import { enrichRepo } from "../src/enrich.mjs";
import { assessAgainstLogs } from "../src/consistency.mjs";

// resolveProduct tests can live under the OS temp dir.
const base = mkdtempSync(join(tmpdir(), "repo-root-"));
// buildDigest skips /tmp and /var/folders as ephemeral, so its fixtures live
// under test/; every folder there sits in its own repository, so the walk up
// never reaches this checkout's .git.
const local = mkdtempSync(join(import.meta.dirname, ".tmp-repo-root-"));
test.after(() => {
  rmSync(base, { recursive: true, force: true });
  rmSync(local, { recursive: true, force: true });
});

function tree(root) {
  const home = join(root, "Users", "dee");
  const t = {
    home,
    acme: join(home, "Projects", "Work", "acme"),
    globex: join(home, "Projects", "Work", "globex"),
    wt: join(home, "Projects", "_worktrees", "acme-fix"),
    nested: join(home, "Projects", "Work", "acme", ".claude", "worktrees", "spike"),
    loose: join(home, "Projects", "Work", "notes"),
    apiA: join(home, "Projects", "Work", "api"),
    apiB: join(home, "Projects", "Personal", "api"),
  };
  mkdirSync(join(t.acme, ".git", "worktrees", "acme-fix"), { recursive: true });
  mkdirSync(join(t.acme, ".git", "worktrees", "spike"), { recursive: true });
  mkdirSync(join(t.acme, "apps", "web"), { recursive: true });
  mkdirSync(join(t.globex, ".git"), { recursive: true });
  mkdirSync(join(t.apiA, ".git"), { recursive: true });
  mkdirSync(join(t.apiB, ".git"), { recursive: true });
  mkdirSync(t.wt, { recursive: true });
  writeFileSync(join(t.wt, ".git"), `gitdir: ${join(t.acme, ".git", "worktrees", "acme-fix")}\n`);
  mkdirSync(t.nested, { recursive: true });
  writeFileSync(join(t.nested, ".git"), "gitdir: ../../../.git/worktrees/spike\n");
  mkdirSync(t.loose, { recursive: true });
  return t;
}

const T = tree(base);
// The adapters hand the digest a POSIX redacted path (toPosix), on Windows too.
const redacted = (t, cwd) => cwd.replace(t.home, "/Users/⟨user⟩").replace(/\\/g, "/");
const label = (cwd) => resolveProduct(cwd, redacted(T, cwd)).label;

test("two repositories under one container folder are two products", () => {
  assert.equal(label(T.acme), "acme");
  assert.equal(label(T.globex), "globex");
});

test("a session in a subfolder belongs to its repository", () => {
  assert.equal(label(join(T.acme, "apps", "web")), "acme");
  assert.equal(resolveProduct(join(T.acme, "apps", "web"), "").id, resolveProduct(T.acme, "").id);
});

test("a linked worktree resolves to its main repository", () => {
  assert.equal(resolveProduct(T.wt, "").id, resolveProduct(T.acme, "").id);
  assert.equal(resolveProduct(T.nested, "").id, resolveProduct(T.acme, "").id);
});

test("a folder that no longer exists keeps the path-based key", () => {
  assert.equal(label(join(T.home, "Projects", "deleted-app")), "deleted-app");
});

test("an existing folder outside any repository keeps the path-based key", () => {
  assert.equal(label(T.loose), "Work");
});

test("with no raw cwd (another machine's bundle) the redacted path decides", () => {
  assert.equal(resolveProduct("", "/Users/⟨user⟩/Projects/Work/acme").label, "Work");
});

const L = tree(local);
const sess = (cwd, paths = []) => ({
  source: "claude-code",
  cwdRaw: cwd,
  cwdRedacted: redacted(L, cwd),
  messages: [{
    role: "assistant",
    ts: "2026-05-01T10:00:00.000Z",
    textRedacted: "",
    toolUses: paths.map((p) => ({ name: "Edit", path: redacted(L, p), cmd: "", q: "" })),
  }],
});
const labels = (d) => d.projects.map((p) => `${p.repo}:${p.sessions}`).sort();

test("buildDigest: two repositories with one folder name stay two products under one label", () => {
  const d = buildDigest({ sessions: [sess(L.apiA), sess(L.apiA), sess(L.apiB)] });
  assert.deepEqual(labels(d), ["api:1", "api:2"]);
});

test("submit: a claim under a shared label is checked against the sum of its products", () => {
  const d = buildDigest({ sessions: [sess(L.apiA), sess(L.apiA), sess(L.apiB)] });
  const claim = (n) => assessAgainstLogs({ volume: {}, projects: [{ id: "p1", repoLabel: "api", sessions: n }] }, d.projects);
  assert.equal(claim(2).excessClaims, 0, "a profile made before the second api appeared still passes");
  assert.equal(claim(3).excessClaims, 0);
  assert.equal(claim(4).excessClaims, 1);
});

test("buildDigest: a worktree's edits count as code areas of its repository", () => {
  const d = buildDigest({ sessions: [sess(L.wt, [join(L.wt, "src", "billing", "invoice.ts")])] });
  assert.deepEqual(labels(d), ["acme:1"]);
  assert.ok(Object.keys(d.projects[0].topAreas).some((a) => a.includes("billing")), JSON.stringify(d.projects[0].topAreas));
});

test("buildDigest: a path elsewhere that merely contains the checkout's name is no code area", () => {
  const d = buildDigest({ sessions: [sess(L.wt, [join(L.home, "elsewhere", "acme-fix", "secrets", "schema.ts")])] });
  assert.deepEqual(d.projects[0].topAreas, {});
});

test("buildDigest: a path relative to the checkout is a code area", () => {
  const s = sess(L.acme);
  s.messages[0].toolUses = [{ name: "Edit", path: "./src/billing/a.ts", cmd: "", q: "" }];
  const d = buildDigest({ sessions: [s] });
  assert.ok(Object.keys(d.projects[0].topAreas).some((a) => a.includes("billing")), JSON.stringify(d.projects[0].topAreas));
});

test("buildDigest: each project carries its resolved root for local enrichment", () => {
  const d = buildDigest({ sessions: [sess(join(L.acme, "apps", "web"))] });
  assert.equal(d.projects[0].root, L.acme);
});

test("enrichRepo: a folder that no longer exists reads nothing, not a sibling", () => {
  writeFileSync(join(L.globex, "README.md"), "GLOBEX README");
  writeFileSync(join(L.globex, "package.json"), JSON.stringify({ name: "globex" }));
  const e = enrichRepo(join(L.home, "Projects", "Work", "deleted"), null);
  assert.equal(e.found, false);
});

test("enrichRepo: reads the resolved repository, never a sibling under the same folder", () => {
  writeFileSync(join(L.globex, "README.md"), "GLOBEX README");
  writeFileSync(join(L.globex, "package.json"), JSON.stringify({ name: "globex" }));
  writeFileSync(join(L.acme, "README.md"), "ACME README");
  const e = enrichRepo(L.acme, L.acme);
  assert.equal(e.doc, "ACME README");
  assert.notEqual(e.pkgName, "globex");
});

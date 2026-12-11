// Enrichment reads a few named files from the candidate's repository. A link
// may point anywhere, so the reader opens only a regular file whose real path
// stays inside the repository and is not a dotfile such as .env.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readLocal } from "../src/local-file.mjs";
import { enrichRepo } from "../src/enrich.mjs";

const base = mkdtempSync(join(tmpdir(), "local-file-"));
test.after(() => rmSync(base, { recursive: true, force: true }));
const repo = join(base, "repo");
mkdirSync(join(repo, "docs"), { recursive: true });
writeFileSync(join(repo, ".env"), "API_KEY=sk-live-SECRET");
writeFileSync(join(base, "outside.md"), "OUTSIDE TEXT");
writeFileSync(join(repo, "AGENTS.md"), "AGENTS TEXT");
const link = (target, name) => {
  try { symlinkSync(target, join(repo, name)); return true; } catch { return false; }
};
const canLink = link(join(repo, ".env"), "README.md") && link(join(base, "outside.md"), "NOTES.md") && link(join(repo, "AGENTS.md"), "CLAUDE.md");

test("a link to .env yields nothing", { skip: !canLink && "no symlinks here" }, () => {
  assert.equal(readLocal(repo, join(repo, "README.md")), null);
});

test("a link out of the repository yields nothing", { skip: !canLink && "no symlinks here" }, () => {
  assert.equal(readLocal(repo, join(repo, "NOTES.md")), null);
});

test("a link to another file of the repository is read", { skip: !canLink && "no symlinks here" }, () => {
  assert.equal(readLocal(repo, join(repo, "CLAUDE.md")), "AGENTS TEXT");
});

test("a dotfile is never read, even named directly", () => {
  assert.equal(readLocal(repo, join(repo, ".env")), null);
});

test("the reader stops at its cap", () => {
  writeFileSync(join(repo, "docs", "big.md"), "x".repeat(10_000));
  assert.equal(readLocal(repo, join(repo, "docs", "big.md"), 100).length, 100);
});

test("enrichRepo never puts .env text in the narrative context", { skip: !canLink && "no symlinks here" }, () => {
  rmSync(join(repo, "CLAUDE.md"));
  const e = enrichRepo(repo, repo);
  assert.doesNotMatch(JSON.stringify(e), /SECRET/);
});

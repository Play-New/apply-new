// The same logs give the same profile whatever order the disk lists them in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildDigest } from "../src/digest.mjs";
import { selectRepresentatives } from "../src/profile.mjs";
import { walk } from "../src/adapters/claude-code.mjs";

const base = mkdtempSync(join(import.meta.dirname, ".tmp-order-"));
test.after(() => rmSync(base, { recursive: true, force: true }));
const loose = (name) => join(base, "Users", "dee", "scratch", name);
for (const n of ["zeta", "alpha", "mid"]) mkdirSync(join(loose(n), ".git"), { recursive: true });

const sess = (cwd) => ({
  source: "claude-code", cwdRaw: cwd, cwdRedacted: cwd.replace(/\\/g, "/"),
  messages: [{ role: "user", ts: "2026-05-01T10:00:00.000Z", textRedacted: "build it", toolUses: [] }],
});

test("projects with equal sessions come out in the same order whatever the input order", () => {
  const a = [sess(loose("zeta")), sess(loose("alpha")), sess(loose("mid"))];
  const order = (sessions) => buildDigest({ sessions }).projects.map((p) => p.repo);
  assert.deepEqual(order(a), order([...a].reverse()));
  const pick = (sessions) => selectRepresentatives(buildDigest({ sessions }).projects, 1).filter((p) => p.selected).map((p) => p.repo);
  assert.deepEqual(pick(a), pick([...a].reverse()));
});

test("walk visits files sorted by name", () => {
  const d = mkdtempSync(join(tmpdir(), "walk-"));
  try {
    for (const n of ["c.jsonl", "a.jsonl", "b.jsonl"]) writeFileSync(join(d, n), "");
    mkdirSync(join(d, "0sub"));
    writeFileSync(join(d, "0sub", "z.jsonl"), "");
    const got = [...walk(d)].map((p) => p.slice(d.length + 1).replace(/\\/g, "/"));
    assert.deepEqual(got, ["0sub/z.jsonl", "a.jsonl", "b.jsonl", "c.jsonl"]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

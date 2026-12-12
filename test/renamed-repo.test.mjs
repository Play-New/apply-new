import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { buildDigest, productFacts } from "../src/digest.mjs";
import { exportStream, mergeMachines, readExport } from "../src/machines.mjs";
import { assembleProfile } from "../src/profile.mjs";
import { narrativeInputFor } from "../src/profile-llm.mjs";
import { buildPayload } from "../src/submit.mjs";
import { assessAgainstLogs } from "../src/consistency.mjs";

const base = mkdtempSync(join(tmpdir(), "rename-"));
test.after(() => rmSync(base, { recursive: true, force: true }));
const git = (cwd, ...args) => execFileSync("git", [
  "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", ...args,
], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).trim();
const origin = (name) => `https://forge.invalid/toys/${name}.git`;
function init(name) {
  const dir = join(base, name);
  git(base, "init", "-q", dir);
  git(dir, "remote", "add", "origin", origin(name));
  return dir;
}
function clone(dir, name, ...args) {
  const dest = join(base, name);
  git(base, "clone", "-q", ...args, pathToFileURL(dir).href, dest);
  git(dest, "remote", "set-url", "origin", origin(name));
  return dest;
}

// Relative paths exercise local resolution without the digest's /tmp exclusion.
function session(dir, day) {
  const cwdRaw = relative(process.cwd(), dir);
  const ts = day && `2026-04-0${day}T08:00:00Z`;
  return {
    sessionId: `s${day}`, cwdRaw, cwdRedacted: cwdRaw.replace(/\\/g, "/"),
    messages: [{ role: "assistant", ts, toolUses: [] }],
  };
}
const labels = (sessions) => buildDigest({ sessions }).projects.map((p) => [p.repo, p.sessions]);

const old = init("pebble");
git(old, "commit", "--allow-empty", "-m", "seed");
const seed = git(old, "rev-parse", "HEAD");
const fresh = clone(old, "marble");
git(fresh, "commit", "--allow-empty", "-m", "after rename");

test("a rename keeps both clones' sessions and the label with the latest activity", () => {
  const sessions = [session(old, 1), session(fresh, 3), session(old, 2)];
  assert.deepEqual(labels(sessions), [["marble", 3]]);
  assert.deepEqual(labels(sessions.reverse()), [["marble", 3]]);
  assert.deepEqual(labels([session(fresh, 1), session(old, 2)]), [["pebble", 2]]);
});

test("equal or missing activity breaks label ties in name order", () => {
  for (const day of [1, null]) {
    const sessions = [session(old, day), session(fresh, day)];
    assert.deepEqual(labels(sessions), [["marble", 2]]);
    assert.deepEqual(labels(sessions.reverse()), [["marble", 2]]);
  }
});

test("a shared root travels in the machine export and stays out of the report", async () => {
  const remote = clone(fresh, "opal");
  const s = session(remote, 3);
  const stream = new PassThrough();
  const reading = readExport(stream);
  await exportStream({ sessions: [s] }, stream);
  const exported = await reading;
  renameSync(remote, join(base, "offline"));
  const merged = mergeMachines({ sessions: [session(old, 1)] }, [exported]);
  const { projects } = buildDigest(merged);
  assert.deepEqual(projects.map((p) => [p.repo, p.sessions]), [["opal", 2]]);
  assert.deepEqual(exported.products[s.cwdRaw].rootCommits, [seed]);
  const selected = projects.map((p) => ({ ...p, selected: true }));
  const profile = assembleProfile({ projects: selected, contact: { email: "fixture@example.invalid" } });
  assert.equal(assessAgainstLogs(profile, buildDigest(merged).projects).excessClaims, 0);
  for (const out of [projects, profile, narrativeInputFor(selected, []), buildPayload(profile)]) {
    assert.ok(!JSON.stringify(out).includes(seed));
  }
  const facts = exported.products[s.cwdRaw];
  const remoteSession = (id, rootCommits) => ({
    ...s, machine: id, product: { ...facts, id, rootCommits },
  });
  for (const roots of [undefined, ["unknown"], [null]]) {
    assert.equal(labels([remoteSession("origin:a", roots), remoteSession("origin:b", roots)]).length, 2);
  }
});

test("a late clone with two roots joins both histories, leaving unrelated roots apart", () => {
  const bridge = clone(old, "bridge");
  git(bridge, "checkout", "--orphan", "separate");
  git(bridge, "commit", "--allow-empty", "-m", "other seed");
  const other = clone(bridge, "agate");
  git(bridge, "merge", "--allow-unrelated-histories", "-m", "combine", seed);
  const sessions = [session(old, 1), session(other, 2)];
  assert.equal(labels(sessions).length, 2);
  sessions.push(session(bridge, 3));
  assert.deepEqual(labels(sessions), [["bridge", 3]]);
  assert.deepEqual(labels(sessions.reverse()), [["bridge", 3]]);
});

test("shallow and empty repositories keep the origin without claiming roots", () => {
  const shallow = clone(fresh, "shallow", "--depth=1");
  const empty = init("empty");
  for (const dir of [shallow, empty]) {
    const facts = productFacts(dir, dir);
    assert.deepEqual(facts.rootCommits, []);
    assert.match(facts.id, /^origin:forge\.invalid\/toys\//);
  }
  git(empty, "remote", "set-url", "origin", origin("pebble"));
  assert.deepEqual(labels([session(empty, 1), session(old, 2), session(shallow, 3)]), [["pebble", 2], ["shallow", 1]]);
});

test("unavailable git leaves the two original identities intact", () => {
  const path = process.env.PATH;
  try {
    process.env.PATH = base;
    assert.equal(labels([session(old, 1), session(fresh, 2)]).length, 2);
    assert.deepEqual(productFacts(old, old).rootCommits, []);
  } finally {
    process.env.PATH = path;
  }
});

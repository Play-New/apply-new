import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { readAllSources, headlessRunsOf } from "../src/sources.mjs";
import { buildDigest } from "../src/digest.mjs";
import { exportStream, readExport, mergeMachines } from "../src/machines.mjs";
import { assembleProfile, renderMarkdown, selectRepresentatives } from "../src/profile.mjs";
import { narrativeInputFor, selectionDrift } from "../src/profile-llm.mjs";
import { assessAgainstLogs, assessStructure } from "../src/consistency.mjs";
import { assessGroundedness } from "../src/groundedness.mjs";
import { rebuildFromLogs } from "../src/rebuild.mjs";
import { buildPayload } from "../src/submit.mjs";

const contact = { email: "toy@example.invalid" };
const one = { runs: 1, commits: 1, checksRun: true, editedFiles: 1, from: "2026-03", to: "2026-04" };
const rebuild = (parsed, projects = []) => rebuildFromLogs({ contact, projects }, parsed, { tz: "UTC" });

function fixture(t) {
  const root = mkdtempSync(join(import.meta.dirname, ".tmp-delegated-"));
  mkdirSync(join(root, "claude"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function repo(name, origin) {
    const dir = join(root, name);
    mkdirSync(join(dir, ".git"), { recursive: true });
    if (origin) writeFileSync(join(dir, ".git", "config"), '[remote "origin"]\n  url = ' + origin);
    return dir;
  }
  function log(id, cwd, { machine = "here", personal = false, path = "private-edit.py" } = {}) {
    const dir = join(root, machine);
    mkdirSync(dir, { recursive: true });
    const item = (payload, timestamp = "2026-04-02T00:00:00Z") => ({ type: "response_item", timestamp, payload });
    const text = personal ? "Inspect the toy wheel" : "private-script prompt for a batch";
    const cmd = personal ? "npm test" : 'echo "git commit" && git -C . commit -m private-script && npm test';
    const records = [
      { type: "session_meta", payload: { id, cwd, source: personal ? "cli" : "exec" } },
      item({ type: "message", role: "user", content: [{ type: "input_text", text }] }, "2026-03-01T00:00:00Z"),
      item({ type: "function_call", call_id: "cmd", name: "exec_command", arguments: JSON.stringify({ cmd }) }),
    ];
    if (!personal) records.push(item({ type: "custom_tool_call", call_id: "patch", name: "apply_patch",
      input: "*** Begin Patch\n*** Update File: " + path + "\n+private-body\n*** End Patch" }));
    writeFileSync(join(dir, id + ".jsonl"), records.map((r) => JSON.stringify(r)).join("\n"));
  }
  const off = { disabled: true };
  const read = (machine = "here") => readAllSources({ claudeRoot: join(root, "claude"), sources: {
    codex: { root: join(root, machine) }, opencode: off, pi: off, cursor: off, kimi: off, antigravity: off, gemini: off,
  } });
  return { root, repo, log, read };
}

test("worktrees count against the main git root, temporary and unresolved runs only against headless totals", (t) => {
  const f = fixture(t);
  const repo = f.repo("toy-wheel");
  const wt = join(f.root, "twig");
  mkdirSync(wt);
  writeFileSync(join(wt, ".git"), "gitdir: ../toy-wheel/.git/worktrees/twig");
  f.log("own", repo, { personal: true });
  f.log("batch", wt);
  f.log("again", repo, { path: join(repo, "private-edit.py") });
  f.log("missing", join(f.root, "gone"));
  f.log("scratch", "/tmp/fictional-wheels");
  const parsed = f.read();
  const { projects } = buildDigest(parsed);
  assert.equal(parsed.headless.codex, 4);
  assert.equal(parsed.sessions.length, 1);
  assert.equal(projects.length, 1);
  assert.deepEqual(projects[0].delegated, { ...one, runs: 2, commits: 2 });
  assert.equal(projects[0].landing.commits, 0);
  assert.deepEqual(projects[0].promptSamples, ["Inspect the toy wheel"]);
  assert.deepEqual(projects[0].tech, []);
  assert.doesNotMatch(JSON.stringify(parsed.headlessRuns), /private-|git commit|npm test/);
});

test("headless runs without tool calls count only toward headless totals", (t) => {
  const f = fixture(t);
  const cwd = f.repo("toy-kite");
  const reply = (sessionId, block) => ({
    sessionId, cwd, entrypoint: "sdk-cli", type: "assistant", timestamp: "2026-03-01T10:00:00Z",
    message: { content: [block] },
  });
  const records = ["red", "blue", "green"].map((id) => reply(id, { type: "text", text: "Round" }));
  records.push(reply("green", { type: "tool_use", name: "Read", input: { file_path: "kite.js" } }));
  writeFileSync(join(f.root, "claude", "batch.jsonl"), records.map((r) => JSON.stringify(r)).join("\n"));
  const parsed = f.read();
  assert.equal(parsed.headless["claude-code"], 3);
  assert.equal(parsed.headlessRuns.length, 3);
  assert.equal(buildDigest(parsed).projects[0].delegated.runs, 1);
  assert.equal(parsed.headlessRuns.filter((run) => run.product).length, 1);
});

test("a delegated-only product has no personal activity, even with missing dates and repeated edits", (t) => {
  const cwd = fixture(t).repo("toy-moon");
  const toolUses = [{ name: "Edit", path: "x" }, { name: "Write", path: "./x" }, { name: "Read", path: "y" },
    { name: "Bash", cmd: "echo 'npm test'" }];
  const headlessRuns = headlessRunsOf([{ cwdRaw: cwd, cwdRedacted: cwd.replaceAll("\\", "/"), messages: [{ ts: "bad", toolUses }] }]);
  const [p] = buildDigest({ sessions: [], headlessRuns }).projects;
  assert.deepEqual(p?.delegated, { runs: 1, from: null, to: null, commits: 0, checksRun: false, editedFiles: 1 });
  assert.equal(p.sessions, 0);
  assert.deepEqual(p.promptSamples, []);
  assert.equal(p.orchestration, null);
});

test("synced files count once, simultaneous files stay distinct and remote origins merge after checkout removal", async (t) => {
  const f = fixture(t);
  const here = f.repo("toy-wheel", "https://forge.invalid/toys/wheel.git");
  const there = f.repo("other-wheel", "git@forge.invalid:toys/wheel.git");
  f.log("own", here, { personal: true });
  f.log("local", here);
  f.log("synced", there);
  for (const id of ["synced", "another"]) f.log(id, there, { machine: "there" });
  const pipe = new PassThrough();
  const done = readExport(pipe);
  await exportStream(f.read("there"), pipe);
  const remote = await done;
  assert.doesNotMatch(JSON.stringify(remote), /private-|npm test|git commit/);
  renameSync(there, there + "-gone");
  const merged = mergeMachines(f.read(), [remote, remote]);
  assert.equal(merged.headless.codex, 3);
  assert.equal(merged.headlessRuns.length, 3);
  const { projects } = buildDigest(merged);
  assert.equal(projects.length, 1);
  assert.deepEqual(projects[0].delegated, { ...one, runs: 3, commits: 3 });
});

test("two Claude runs in one synced file contribute two runs and two distinct paths", (t) => {
  const f = fixture(t);
  const cwd = f.repo("toy-rings");
  const records = ["red", "blue"].map((sessionId) => ({
    sessionId, cwd, entrypoint: "sdk-cli", type: "assistant", timestamp: "2026-03-01T10:00:00Z",
    message: { content: [{ type: "tool_use", name: "Write", input: { file_path: sessionId + ".js" } }] },
  }));
  writeFileSync(join(f.root, "claude", "pair.jsonl"), records.map((r) => JSON.stringify(r)).join("\n"));
  const merged = mergeMachines({ sessions: [] }, [f.read(), f.read()]);
  assert.equal(merged.headless["claude-code"], 2);
  assert.deepEqual(buildDigest(merged).projects[0].delegated,
    { runs: 2, from: "2026-03", to: "2026-03", commits: 0, checksRun: false, editedFiles: 2 });
});

test("selection weighs delegated runs without increasing personal sessions", () => {
  const busy = { repo: "busy", sessions: 1, delegated: { runs: 60 } };
  const quiet = { repo: "quiet", sessions: 12 };
  for (const all of [[busy, quiet], [quiet, busy]]) {
    const [pick] = selectRepresentatives(all, 1).filter((p) => p.selected);
    assert.equal(pick.repo, "busy");
    assert.equal(pick.sessions, 1);
  }
});

test("narrative gets delegated counts only and personal lenses stay unchanged", (t) => {
  const f = fixture(t);
  const repo = f.repo("toy-wheel");
  f.log("own", repo, { personal: true });
  const before = rebuild(f.read());
  f.log("batch", repo);
  f.log("more", f.repo("toy-ice"));
  f.log("third", f.repo("toy-snow"));
  const parsed = f.read();
  const after = rebuild(parsed);
  const { projects } = buildDigest(parsed);
  const input = narrativeInputFor(projects, [], { allProjects: projects });
  assert.deepEqual(input.projects[0].delegated, { runs: 1, commits: 1, checksRun: true, editedFiles: 1 });
  assert.equal(input.domainEvidence.length, 1);
  assert.doesNotMatch(JSON.stringify(input), /toy-ice|toy-snow/);
  assert.doesNotMatch(JSON.stringify([input, after]), /private-|forge.invalid|git commit|npm test/);
  for (const key of ["aiRelationship", "cognitive", "trajectory", "intensity", "distribution", "window"]) {
    assert.deepEqual(after[key], before[key], key);
  }
  assert.equal(after.volume.sessions, 1);
  assert.equal(after.volume.instructions, 1);
});

test("a change of delegated evidence cannot pair the wrong prose with an unlabelled project", () => {
  const input = (runs) => ({ projects: [{ id: "p1", repoLabel: null, sessions: 0, delegated: { runs } }] });
  assert.equal(selectionDrift(input(3), input(3)), null);
  assert.match(selectionDrift(input(3), input(8)), /p1/);
});

test("submit rebuilds representative and inventory counts and whitelists their fields", (t) => {
  const f = fixture(t);
  const repo = f.repo("toy-wheel");
  f.log("own", repo, { personal: true });
  f.log("batch", repo);
  f.log("other", f.repo("toy-moon"));
  const parsed = f.read();
  const profile = rebuild(parsed, [{ repoLabel: "toy-wheel", delegated: { runs: 999 } }]);
  assert.deepEqual(profile.projects[0].delegated, one);
  assert.deepEqual(profile.otherProjects[0].delegated, one);
  assert.deepEqual(assessStructure(profile).issues, []);
  assert.deepEqual(assessAgainstLogs(profile, buildDigest(parsed).projects).issues, []);
  for (const row of [...profile.projects, ...profile.otherProjects]) row.delegated.extra = "private-path";
  const payload = buildPayload(profile);
  assert.deepEqual(payload.projects[0].delegated, one);
  assert.deepEqual(payload.otherProjects[0].delegated, one);
  assert.doesNotMatch(JSON.stringify(payload), /private-|toy-wheel|toy-moon/);
});

test("consistency bounds every delegated claim across both lists and shared labels", () => {
  const facts = { ...one, checksRun: false };
  const logs = [{ repo: "toy", delegated: facts }, { repo: "toy", delegated: facts }];
  const check = (delegated) => assessAgainstLogs({ projects: [{ id: "p1", repoLabel: "toy", delegated: facts }],
    otherProjects: [{ repoLabel: "toy", delegated }] }, logs);
  assert.deepEqual(check(facts).issues, []);
  assert.deepEqual(check({ ...facts, commits: 0, to: "2026-03" }).issues, []);
  for (const [field, value] of Object.entries({ runs: 2, commits: 2, editedFiles: 2, checksRun: true, from: "2026-02", to: "2026-05" })) {
    const result = check({ ...facts, [field]: value });
    assert.equal(result.excessClaims, 1, field);
    assert.match(result.issues[0], new RegExp("delegated[.]" + field));
  }
  assert.ok(check({ ...facts, runs: -1 }).issues.length);
  assert.ok(assessAgainstLogs({ otherProjects: [{ delegated: one }] }, logs).issues.length);
});

test("both project lists ground delegated counts and month bounds", () => {
  for (const key of ["projects", "otherProjects"]) {
    const delegated = { ...one, runs: 83, commits: 47, editedFiles: 119 };
    const g = assessGroundedness({ [key]: [{ delegated }], summary: "83 runs, 47 commits and 119 files in 2026-03 and 2026-04." });
    assert.equal(g.anomalies.some((a) => a.kind === "period" || ["83", "47", "119"].includes(a.anchor)), false);
  }
});

test("local and shareable reports distinguish own sessions from delegated work", () => {
  const profile = assembleProfile({ contact, fingerprint: {}, forensics: {}, projects: [{
    repo: "toy-wheel", selected: true, sessions: 2, userMessages: 2, type: ["exploration"], tech: [],
    landing: { commits: 0, reverts: 0 }, delegated: one,
  }] });
  for (const shareable of [false, true]) {
    const md = renderMarkdown(profile, { shareable });
    assert.match(md, /2 (own |personal )?sessions.*\n.*0 commits.*\n.*Delegated.*1 run.*1 commit.*1 edited file.*checks run/);
    if (shareable) assert.doesNotMatch(md, /toy-wheel/);
  }
});

test("delegated runs on a renamed clone join the product that shares its root commit", async () => {
  const { buildDigest } = await import("../src/digest.mjs");
  const root = "a".repeat(40);
  const session = {
    source: "claude-code", sessionId: "s1", machine: "m1", cwdRaw: "/nowhere/old-name", cwdRedacted: "/nowhere/old-name",
    product: { id: "origin:example.invalid/team/old-name", label: "old-name", rootCommits: [root], depTech: [] },
    messages: [{ role: "user", ts: "2026-05-01T10:00:00Z", textRedacted: "check the build", toolUses: [] }],
  };
  const run = {
    source: "codex", folder: "/nowhere/new-name", from: "2026-06-01T10:00:00.000Z", to: "2026-06-01T10:05:00.000Z",
    product: { id: "origin:example.invalid/team/new-name", label: "new-name", rootCommits: [root] },
    commits: 2, checksRun: true, edits: ["b".repeat(64)],
  };
  const { projects } = buildDigest({ sessions: [session], headlessRuns: [run] });
  assert.equal(projects.length, 1);
  assert.equal(projects[0].sessions, 1);
  assert.equal(projects[0].delegated.runs, 1);
  assert.equal(projects[0].delegated.commits, 2);
});

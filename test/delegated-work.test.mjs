import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { gunzipSync } from "node:zlib";
import { readAllSources, headlessRunsOf } from "../src/sources.mjs";
import { buildDigest } from "../src/digest.mjs";
import { exportStream, readExport, mergeMachines } from "../src/machines.mjs";
import { assembleProfile, renderMarkdown, selectRepresentatives } from "../src/profile.mjs";
import { narrativeInputFor, selectionDrift } from "../src/profile-llm.mjs";
import { assessAgainstLogs, assessStructure } from "../src/consistency.mjs";
import { assessGroundedness } from "../src/groundedness.mjs";
import { fixedWindow } from "../src/window.mjs";
import { rebuildFromLogs } from "../src/rebuild.mjs";
import { buildPayload } from "../src/submit.mjs";

const window = fixedWindow(Date.parse("2026-04-03T00:00:00Z"));

const contact = { email: "toy@example.invalid" };
const one = { runs: 1, commits: 1, checksRun: true, editedFiles: 1, from: "2026-03", to: "2026-04" };
const rebuild = (parsed, projects = []) => rebuildFromLogs({ window, contact, projects }, parsed, { tz: "UTC" });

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
  function log(id, cwd, { machine = "here", personal = false, path = "private-edit.py", prompt } = {}) {
    const dir = join(root, machine);
    mkdirSync(dir, { recursive: true });
    const item = (payload, timestamp = "2026-04-02T00:00:00Z") => ({ type: "response_item", timestamp, payload });
    const text = prompt ?? (personal ? "Inspect the toy wheel" : "private-script prompt for a batch");
    const cmd = personal ? "npm test" : 'echo "git commit" && git -C . commit -m private-script && npm test';
    const records = [
      { type: "session_meta", payload: { id, cwd, source: personal ? "cli" : "exec" } },
      item({ type: "message", role: "user", content: [{ type: "input_text", text }] }, "2026-03-10T00:00:00Z"),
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

test("only the first user text supplies a normalized prompt hash for eligible runs", (t) => {
  const cwdRaw = fixture(t).repo("toy-orbit");
  const user = (textRedacted) => ({ role: "user", textRedacted });
  const tool = { role: "assistant", toolUses: [{ name: "Read" }] };
  const prompt = user("  orbit \n 42 " + "x".repeat(2000));
  const runs = headlessRunsOf([[prompt, tool, user("later")], [user(" "), tool], [prompt], [tool]]
    .map((messages) => ({ cwdRaw, messages })));
  assert.equal(runs[0].promptKey, createHash("sha256").update("orbit 00 " + "x".repeat(1991)).digest("hex"));
  for (const run of runs.slice(1)) assert.ok(!("promptKey" in run));
});

test("12 recurring runs leave only the three distinct tasks in delegated evidence", (t) => {
  const cwdRaw = fixture(t).repo("toy-orbit");
  const run = (textRedacted, ts, toolUses) => ({ cwdRaw, messages: [{ role: "user", textRedacted, ts }, { toolUses }] });
  const scheduled = Array.from({ length: 12 }, (_, i) => run(`spin ${10 + i}`, i ? "2026-05-01" : "2026-01-01",
    [{ name: "Bash", cmd: "git commit && npm test" }, { name: "Write", path: "spin.js" }]));
  const tasks = ["tilt", "turn", "stop"].map((text) => run(text, "2026-02-01", [{ name: "Read" }]));
  const headlessRuns = headlessRunsOf([...scheduled, ...tasks]);
  const [p] = buildDigest({ sessions: [], headlessRuns }).projects;
  assert.deepEqual(p.automations, { count: 1, runs: 12, from: "2026-01", to: "2026-05" });
  assert.deepEqual(p.delegated, { runs: 3, commits: 0, checksRun: false, editedFiles: 0, from: "2026-02", to: "2026-02" });
});

test("nine matches stay delegated per product, and missing prompts never group", (t) => {
  const f = fixture(t);
  const batch = (cwdRaw, textRedacted, n) => Array.from({ length: n }, () => ({
    cwdRaw, messages: [{ role: "user", textRedacted }, { toolUses: [{ name: "Read" }] }],
  }));
  const first = f.repo("toy-bell");
  const headlessRuns = headlessRunsOf([...batch(first, "ring", 9), ...batch(first, "", 10), ...batch(f.repo("toy-chime"), "ring", 10)]);
  const [bell, chime] = buildDigest({ sessions: [], headlessRuns }).projects;
  assert.equal(bell.delegated.runs, 19);
  assert.ok(!("automations" in bell));
  assert.deepEqual(chime.automations, { count: 1, runs: 10, from: null, to: null });
  assert.ok(!("delegated" in chime));
});

test("renamed clones group after the machine merge in either order", () => {
  const machine = (label, month) => ({
    sessions: [], headlessRuns: Array.from({ length: 10 }, (_, i) => ({
      source: "codex", sha256: label + i, promptKey: i % 2 ? "orbit" : "turn",
      product: { id: "origin:forge.invalid/" + label, label, rootCommits: ["a".repeat(40)] },
      from: month + "-01", to: month + "-02", edits: [], commits: 0, checksRun: false,
    })),
  });
  const a = machine("toy-old", "2026-01"), b = machine("toy-new", "2026-04");
  const projects = (remotes) => buildDigest(mergeMachines({ sessions: [] }, remotes)).projects;
  const rows = projects([a, b, a]);
  assert.deepEqual(rows, projects([b, a]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].repo, "toy-new");
  assert.deepEqual(rows[0].automations, { count: 2, runs: 20, from: "2026-01", to: "2026-04" });
});

test("automation prompts stay off the wire and only counts and months reach either project list", async (t) => {
  const f = fixture(t);
  for (const label of ["toy-harp", "toy-flute"]) {
    const cwd = f.repo(label, `https://forge.invalid/toys/${label}.git`);
    for (let i = 0; i < 10; i++) f.log(label + i, cwd, { prompt: `plumchord ${i}` });
  }
  const pipe = new PassThrough();
  const bytes = buffer(pipe);
  await exportStream(f.read(), pipe);
  const compressed = await bytes;
  const wire = gunzipSync(compressed).toString();
  assert.doesNotMatch(wire, /plumchord/);
  assert.match(wire, /"promptKey":"[a-f0-9]{64}"/);
  const parsed = mergeMachines({ sessions: [] }, [await readExport(Readable.from([compressed]))]);
  const { projects } = buildDigest(parsed);
  const input = narrativeInputFor(projects.slice(0, 1), [], { allProjects: projects });
  assert.deepEqual(input.domainEvidence, []);
  assert.equal(input.projects[0].repoLabel, null);
  assert.deepEqual(input.projects[0].automations, { count: 1, runs: 10 });
  const profile = rebuild(parsed, [{ repoLabel: "toy-harp" }]);
  assert.deepEqual(assessAgainstLogs(profile, projects).issues, []);
  assert.doesNotMatch(JSON.stringify([input, profile]), /plumchord|promptKey/);
  const expected = { count: 1, runs: 10, from: "2026-03", to: "2026-04" };
  for (const key of ["projects", "otherProjects"]) {
    assert.deepEqual(profile[key][0].automations, expected);
    profile[key][0].automations.extra = "private-extra";
  }
  const payload = buildPayload(profile);
  assert.doesNotMatch(JSON.stringify(payload), /plumchord|promptKey|private-extra|toy-harp|toy-flute/);
  for (const key of ["projects", "otherProjects"]) assert.deepEqual(payload[key][0].automations, expected);
  for (const shareable of [true, false]) {
    const md = renderMarkdown(profile, { shareable });
    assert.equal(md.match(/1 automation.*10 runs/g)?.length, 2);
    if (shareable) assert.doesNotMatch(md, /toy-harp|toy-flute/);
  }
});

test("selection counts one session per automation regardless of run volume", () => {
  const automated = { sessions: 0, automations: { count: 2, runs: 500 } };
  const own = { sessions: 2 };
  for (const pair of [[automated, own], [own, automated]]) {
    assert.equal(selectRepresentatives(pair, 1)[0].selected, true);
  }
});

test("automation counts distinguish unlabelled projects at finalize", () => {
  const input = (runs) => ({ projects: [{ id: "p1", repoLabel: null, automations: { count: 1, runs } }] });
  assert.equal(selectionDrift(input(10), input(10)), null);
  assert.match(selectionDrift(input(10), input(11)), /p1/);
});

test("submit bounds automation claims across both lists with the same label", () => {
  const facts = { count: 2, runs: 43, from: "2026-02", to: "2026-06" };
  const logs = Array.from({ length: 2 }, () => ({ repo: "toy", automations: facts }));
  const check = (automations) => assessAgainstLogs({ projects: [{ repoLabel: "toy", automations: facts }],
    otherProjects: [{ repoLabel: "toy", automations }] }, logs);
  assert.deepEqual(check(facts).issues, []);
  assert.deepEqual(check({ ...facts, count: 1, runs: 10, to: "2026-03" }).issues, []);
  for (const [field, value] of Object.entries({ runs: 44, count: 3, from: "2026-01", to: "2026-07" })) {
    const result = check({ ...facts, [field]: value });
    assert.equal(result.excessClaims, 1, field);
    assert.equal(result.delegatedExcess, 0, field);
    assert.match(result.issues[0], new RegExp("automations[.]" + field));
  }
  assert.ok(check({ count: -1 }).issues.length);
  assert.ok(check({ runs: "43" }).issues.length);
  assert.ok(check({ ...facts, from: "2026-13" }).issues.length);
});

test("both project lists ground automation counts and month bounds", () => {
  const automations = { count: 17, runs: 327, from: "2026-02", to: "2026-06" };
  for (const key of ["projects", "otherProjects"]) {
    const g = assessGroundedness({ [key]: [{ automations }], summary: "17 automations and 327 runs from 2026-02 to 2026-06." });
    assert.deepEqual(g.anomalies, []);
  }
});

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

test("consistency counts delegated excess separately when other claims also exceed the logs", () => {
  const projects = [{ repoLabel: "toy", sessions: 2, delegated: { runs: 9, commits: 1 } }];
  const result = assessAgainstLogs({ projects }, [{ repo: "toy", sessions: 1, automations: { count: 1, runs: 10 } }]);
  assert.equal(result.excessClaims, 3);
  assert.equal(result.delegatedExcess, 2);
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
    assert.equal(result.delegatedExcess, 1, field);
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

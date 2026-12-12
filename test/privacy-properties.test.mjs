import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { mock, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { forAll, random, stamp, message, product, session, toolUse, headlessRun } from "./property.mjs";
import { fixedWindow, windowParsed } from "../src/window.mjs";

// The redactor captures the account once when the module loads.
const account = "toy" + random().string("abxy", 4, 6);
mock.method(os, "userInfo", () => ({ username: account }));
mock.method(os, "homedir", () => `/home/${account}`);
const { redactText } = await import("../src/redact.mjs");
mock.restoreAll();
const { readCodex } = await import("../src/adapters/codex.mjs");
const { exportStream, readExport, mergeMachines } = await import("../src/machines.mjs");
const { BACKENDS } = await import("../src/adapters/opencode.mjs");
const { STATUSES } = await import("../src/contact.mjs");
const { buildDigest, labelVocabulary, productFacts, resolveProduct, PROJECT_TYPES, REVERT_CHURN } = await import("../src/digest.mjs");
const { assembleProfile, summarizeSources, CAPTURE_LEVELS, COGNITIVE_TAGS, INCLUDED_BY } = await import("../src/profile.mjs");
const { computeAgentUsage } = await import("../src/agentic-literacy.mjs");
const { computeAiRelationship, AI_MODES } = await import("../src/ai-relationship.mjs");
const { computeDistribution, DISTRIBUTION_SHAPES } = await import("../src/distribution.mjs");
const { assessGroundedness } = await import("../src/groundedness.mjs");
const { computeIntensity, CADENCES, SESSION_SHAPES } = await import("../src/intensity.mjs");
const { buildTrajectory, THEME_NAMES, DELTA_METRICS, DELTA_FORMATS, DELTA_DIRECTIONS } = await import("../src/trajectory.mjs");
const { buildPayload } = await import("../src/submit.mjs");

const word = (r) => r.string("abcdefxyz", 3, 8);
const window = fixedWindow(Date.parse(stamp));
const contact = { email: "toy@example.invalid" };

forAll("Codex FileChange keeps only completed edit destinations", (r) => ({
  marker: `PRIVATE_${word(r)}`,
  items: r.array(1, 5, () => ({
    status: r.pick(["completed", "failed", "declined"]),
    paths: r.array(1, 4, () => ({ file: word(r), type: r.pick(["add", "delete", "update"]), move: r.pick([null, word(r)]) })),
  })),
}), ({ items, marker }) => {
  const records = [
    { type: "session_meta", payload: { id: "toy", cwd: "/toy", source: "cli" } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Change toy files" }] } },
  ];
  const expected = [];
  items.forEach(({ status, paths }, i) => {
    const changes = {};
    paths.forEach(({ file, type, move }, j) => {
      const path = `/toy/${i}/${j}-${file}.js`;
      const move_path = move && `/toy/${i}/new-${j}-${move}.js`;
      changes[path] = { type, move_path, unified_diff: `+${marker}-${i}-${j}` };
      if (status === "completed") expected.push(move_path ?? path);
    });
    const item = { type: "FileChange", id: `edit${i}`, status, changes, stdout: marker, stderr: marker };
    records.push({ type: "event_msg", payload: { type: "item_completed", item } });
  });
  const dir = mkdtempSync(join(os.tmpdir(), "toy-rollout-"));
  try {
    writeFileSync(join(dir, "rollout-toy.jsonl"), records.map((rec) => JSON.stringify({ timestamp: stamp, ...rec })).join("\n"));
    const parsed = readCodex(dir);
    assert.equal(parsed.sessions.length, 1);
    const uses = parsed.sessions[0].messages.flatMap((m) => m.toolUses);
    assert.deepEqual(uses.map((u) => [u.name, u.path]), expected.map((path) => ["Edit", path]));
    assert.ok(!JSON.stringify(parsed).includes(marker));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, { runs: 40 });

forAll("machine exports hide raw paths and preserve sessions", (r) =>
  r.array(1, 5, () => ({
    user: r.pick([account, `toy${word(r)}`]),
    folder: r.pick([word(r), `${account}-${word(r)}`, `${word(r)}-${account}`]),
    home: r.pick(["/home", "/Users"]),
  })),
async (rows) => {
  const sessions = rows.map(({ user, folder, home }, i) => {
    const cwdRaw = `toy-missing${home}/${user}/work/${folder}`;
    const model = `${home}/${user}/models/${folder}`;
    const files = [`-Users-${user}-work-${folder}/s${i}.jsonl`];
    return { sessionId: `s${i}`, source: "pi", cwdRaw, cwdRedacted: redactText(cwdRaw), files, models: [model],
      messages: [{ ...message(stamp, redactText(`Check ${account} in ${cwdRaw}`)), model }] };
  });
  const files = sessions.map((s) => ({ relPath: s.files[0] }));
  // Origin ids cross machines unchanged so they can join; the account here sits only in the label.
  const headlessRuns = rows.map(({ folder }, i) => ({ folder: sessions[i].cwdRedacted, product: { ...product(folder), id: `origin:forge.invalid/toy${i}` } }));
  const stream = new PassThrough();
  const bytes = buffer(stream);
  await exportStream({ root: sessions[0]?.cwdRaw, sessions, files, headlessRuns }, stream);
  const compressed = await bytes;
  const wire = gunzipSync(compressed).toString();
  assert.ok(!wire.includes(account));
  const remote = await readExport(Readable.from([compressed]));
  assert.equal(remote.sessions.length, rows.length);
  rows.forEach(({ user, folder }, i) => {
    assert.ok(!wire.includes(user));
    assert.ok(!wire.includes(sessions[i].cwdRaw));
    const label = folder.replace(account, "⟨user⟩");
    assert.equal(remote.products[remote.sessions[i].cwdKey].label, label);
    assert.deepEqual(remote.headlessRuns[i].product, { ...product(label), id: `origin:forge.invalid/toy${i}` });
    assert.equal(headlessRuns[i].product.label, folder);
  });
  assert.equal(mergeMachines({ sessions: [] }, [remote]).sessions.length, rows.length);
}, { runs: 36 });

forAll("local labels retain the account substring while samples and payload stay private", (r) =>
  r.pick([`${account}-${word(r)}`, `${word(r)}${account}`, `${word(r)}-${account}-${word(r)}`]), (folder) => {
  const dir = mkdtempSync(join("test", ".tmp-toy-"));
  try {
    const repo = join(dir, "Users", account, "Projects", folder);
    const cwdRaw = join(repo, "web");
    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(cwdRaw);
    const cwdRedacted = redactText(cwdRaw).replace(/\\/g, "/");
    const roots = new Map([[repo, []]]);
    assert.equal(resolveProduct(cwdRaw, cwdRedacted, roots).label, folder);
    const product = productFacts(cwdRaw, cwdRedacted, roots);
    assert.equal(product.label, folder);
    const missing = `toy-missing/Users/${account}/Projects/${folder}/web`;
    assert.equal(resolveProduct(missing, redactText(missing)).label, folder);
    assert.ok(!cwdRedacted.includes(account));
    const text = redactText(`Ask ${account} to check ${folder}`);
    const sessions = [{ cwdRaw, cwdRedacted, product, messages: [message(stamp, text)] }];
    const [project] = buildDigest({ sessions }).projects;
    assert.deepEqual(project.promptSamples, [`Ask ⟨user⟩ to check ${folder.replace(account, "⟨user⟩")}`]);
    const profile = assembleProfile({ projects: [{ ...project, selected: true }], contact, window });
    assert.equal(profile.projects[0].repoLabel, folder);
    const payload = JSON.stringify(buildPayload(profile));
    assert.ok(!payload.includes(folder) && !payload.includes("repoLabel"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, { runs: 32 });

function fullProfile() {
  const toy = product("toy"), batch = product("batch");
  const uses = [toolUse("Edit", "toy.py"), toolUse("Task"), toolUse("Bash", "", "npm test && gh pr list"),
    toolUse("mcp__linear__get_issue"), { ...toolUse("WebSearch"), q: "schema migration" }];
  const parsed = windowParsed({
    sessions: [window.from, window.from, stamp, stamp].map((ts, i) =>
      session(`s${i}`, toy, [message(ts, "Review the schema", uses)], i % 2 ? "opencode" : "codex")),
    backends: { opencode: "sqlite" }, subagentIds: { codex: [{ id: "child", times: [Date.parse(stamp)] }] },
    headlessRuns: [toy, batch].flatMap((repo) => [
      headlessRun(repo, "once"), ...Array.from({ length: 10 }, () => headlessRun(repo, "daily")),
    ]),
  }, window);
  const { projects } = buildDigest(parsed);
  projects[0].selected = true;
  const prose = { narrative: "Checks migrations." };
  const args = {
    window, projects, machines: 2, shortRetentionMachines: 1, sources: summarizeSources(parsed),
    contact: { ...contact, name: "Toy", city: "Rome", status: "student" },
    narrative: {
      summary: "4 sessions on 2 products.", domains: [{ label: "data", note: "Schemas", sessions: 4, products: 1 }],
      projects: [{ id: "p1", domain: "data", did: "Edited a schema.", why_representative: "Includes checks." }],
      cognitive: prose, ai_relationship: prose, agentic_literacy: prose, intensity: prose, distribution: prose,
      trajectory: { ...prose, vocabulary_adopted: ["schema"], principles_adopted: [{ when: "2026-04", text: "Check first." }] },
    },
    trajectory: buildTrajectory(parsed), aiRelationship: computeAiRelationship(parsed),
    intensity: computeIntensity(parsed, { tz: "Europe/Rome" }), distribution: computeDistribution(projects, window),
    ...computeAgentUsage(parsed, { opened: 4, merged: 2, reviewed: 3, commits: 8, agentCoauthored: 1 }),
    manifestHash: "a".repeat(64), forensics: { score: 100, checks: [{ id: "malformed_lines", status: "pass" }] },
  };
  const profile = assembleProfile({ ...args, groundedness: assessGroundedness(assembleProfile(args)) });
  profile.projects[0].artifact = { type: "file", path: "/work/toy/demo.png", label: "preview" };
  return profile;
}

const assembled = fullProfile();

test("buildPayload preserves the full assembled profile except local fields and domain counts", () => {
  const expected = structuredClone(assembled);
  delete expected.shortRetentionMachines;
  delete expected.projects[0].repoLabel;
  delete expected.otherProjects[0].repoLabel;
  expected.domains = [{ label: "data", note: "Schemas" }];
  expected.projects[0].artifact = { type: "file", name: "demo.png", label: "preview" };
  assert.ok(expected.trajectory.shifts.deltas.length && expected.trajectory.topics[0].themes.length);
  assert.ok(expected.projects[0].delegated && expected.otherProjects[0].automations);
  assert.deepEqual(expected.stackAdopted, ["Python"]);
  assert.deepEqual(expected.connectedTools.cli, { gh: 4 });
  assert.deepEqual(buildPayload(assembled), expected);
});

test("buildPayload preserves every value in the producers' vocabularies", () => {
  const delta = (entry) => ({ trajectory: { shifts: { deltas: [entry] } } });
  const cases = [
    [STATUSES, (status) => ({ contact: { ...contact, status } })],
    [CAPTURE_LEVELS, (captureLevel) => ({ sources: [{ captureLevel }] })],
    [BACKENDS, (backend) => ({ sources: [{ backend }] })],
    [PROJECT_TYPES, (type) => ({ projects: [{ type: [type] }], otherProjects: [{ type: [type] }] })],
    [labelVocabulary(), (tech) => ({ projects: [{ tech: [tech] }], stackAdopted: [tech] })],
    [REVERT_CHURN, (revertChurn) => ({ projects: [{ landing: { revertChurn } }] })],
    [INCLUDED_BY, (includedBy) => ({ otherProjects: [{ includedBy }] })],
    [COGNITIVE_TAGS, (tag) => ({ cognitive: { tags: [tag] } })],
    [AI_MODES, (mode) => ({ aiRelationship: { mode } })],
    [CADENCES, (cadence) => ({ intensity: { cadence } })],
    [SESSION_SHAPES, (sessionShape) => ({ intensity: { sessionShape } })],
    [DISTRIBUTION_SHAPES, (shape) => ({ distribution: { shape } })],
    [THEME_NAMES, (name) => ({ trajectory: { topics: [{ themes: [{ name }] }] } })],
    [DELTA_METRICS, (metric) => delta({ metric })],
    [DELTA_FORMATS, (format) => delta({ format })],
    [DELTA_DIRECTIONS, (dir) => delta({ dir })],
  ];
  for (const [values, fields] of cases) {
    for (const value of values) {
      const profile = { schema: assembled.schema, contact, ...fields(value) };
      assert.deepEqual(buildPayload(profile), profile);
    }
  }
});

test("buildPayload keeps a non-empty email without applying a second format check", () => {
  const profile = { schema: assembled.schema, contact: { email: "toy@localhost" } };
  assert.deepEqual(buildPayload(profile), profile);
  for (const email of ["", { private: true }]) {
    assert.throws(() => buildPayload({ ...profile, contact: { email } }), /missing contact\.email/);
  }
});

test("payload drops malformed identifiers, containers and scalar values without coercion", () => {
  const url = "https://example.invalid/demo";
  const payload = buildPayload({
    schema: "playnew-profile/v1", contact: { ...contact, status: "private" },
    sources: "private", generatedAt: "private", domains: [null, { label: "data", note: ["private"] }],
    projects: [
      { id: "private", sessions: true, selected: 1, span: { from: "private", to: null },
        landing: { checksRun: 1, commits: Infinity, revertChurn: "private" },
        artifact: { type: "url", url, label: { private: true } } },
      { id: "p2", artifact: { type: "file", path: "C:\\private\\demo.png" } },
      { id: "p3", artifact: { type: "url", url: [url] } },
      { id: "p4", artifact: { type: "file", path: ["private"] } },
    ],
    intensity: { timezone: "private", cadence: "private" }, connectedTools: [],
    authenticity: { manifestHash: "private", score: null }, trajectory: { topics: {}, shifts: null },
  });
  assert.deepEqual(payload, {
    schema: "playnew-profile/v1", contact, domains: [{ label: "data" }],
    projects: [
      { span: { to: null }, landing: {}, artifact: { type: "url", url, label: null } },
      { id: "p2", artifact: { type: "file", name: "demo.png", label: null } },
      { id: "p3", artifact: null }, { id: "p4", artifact: null },
    ],
    intensity: {}, authenticity: { score: null }, trajectory: { shifts: null },
  });
});

function markPrivate(value, marker) {
  if (!value || typeof value !== "object") return;
  for (const child of Object.values(value)) markPrivate(child, marker);
  if (Array.isArray(value)) value.push({ extra: marker });
  else value.extra = marker;
}

forAll("payload strips private fields from both project lists and headless work", (r) =>
  r.array(1, 5, () => ({ marker: `PRIVATE_${word(r)}`, extra: r.int(0, 89) })), (rows) => {
  const projects = rows.map(({ marker, extra }, i) => {
    const runs = 10 + extra;
    const local = { repoLabel: marker, cwdRaw: `/work/${marker}`, path: `/toy/${marker}`, prompt: marker,
      promptKey: marker, promptSamples: [marker] };
    return { id: `p${i}`, ...local, sessions: i, delegated: { runs, ...local }, automations: { count: 1, runs, ...local },
      metrics: { prompt: marker, delegation: { prompt: marker },
        orchestration: { prompt: marker, tools: { [marker]: 1, codex: marker } } },
      artifact: { type: "file", path: `/work/${marker}/toy.txt` } };
  });
  const profile = structuredClone(assembled);
  const marker = rows[0]?.marker ?? "PRIVATE";
  markPrivate(profile, marker);
  profile.volume.sessions = marker;
  profile.summary = { text: marker };
  profile.projects[0].tech.push(marker);
  profile.stackAdopted.push(marker);
  profile.projects[0].type.push(marker);
  profile.otherProjects[0].includedBy = marker;
  profile.sources[0].source = marker;
  profile.trajectory.shifts.deltas[0].metric = marker;
  profile.projects.unshift(...projects);
  profile.otherProjects.unshift(...projects);
  const payload = buildPayload({ ...profile, promptSamples: rows.map((row) => row.marker),
    cwdRaw: projects[0]?.cwdRaw, repoLabel: projects[0]?.repoLabel });
  const wire = JSON.stringify(payload);
  assert.ok(!wire.includes("repoLabel"));
  assert.ok(!wire.includes(marker));
  assert.ok(!("sessions" in payload.volume));
  rows.forEach(({ marker, extra }, i) => {
    const runs = 10 + extra;
    assert.ok(!wire.includes(marker));
    assert.ok(!("metrics" in payload.otherProjects[i]));
    for (const list of [payload.projects, payload.otherProjects]) {
      assert.deepEqual(list[i].automations, { count: 1, runs });
      assert.deepEqual(list[i].delegated, { runs });
    }
  });
});

test("buildPayload preserves the metrics assembled from personal and headless work", () => {
  const sources = ["claude-code", "opencode", "codex", "pi", "cursor", "kimi", "antigravity", "gemini", null];
  const uses = [toolUse("Read"), toolUse("Edit"), toolUse("Task"), toolUse("Bash", "", "codex exec toy")];
  const sessions = sources.map((source, i) => session(`s${i}`, product("toy"), [message(stamp, "", uses)], source));
  const { projects } = buildDigest({ sessions, headlessRuns: [headlessRun(product("batch"), "toy")] });
  const profile = assembleProfile({ projects: projects.map((p) => ({ ...p, selected: true })), contact, window });
  const expected = structuredClone(profile.projects.map((p) => p.metrics));
  assert.equal(expected[0].orchestration.toolOverlap, true);
  assert.equal(expected[1].orchestration, null);
  assert.deepEqual(buildPayload(profile).projects.map((p) => p.metrics), expected);
});

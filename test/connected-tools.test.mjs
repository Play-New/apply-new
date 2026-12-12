import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { exportStream, readExport, mergeMachines } from "../src/machines.mjs";
import * as literacy from "../src/agentic-literacy.mjs";
import { buildPayload } from "../src/submit.mjs";
import { narrativeInputFor } from "../src/profile-llm.mjs";
import { assessAgainstLogs } from "../src/consistency.mjs";
import { assessGroundedness } from "../src/groundedness.mjs";

const totals = [51, 23, 37, 173, 71];
const github = { opened: 51, merged: 23, reviewed: 37, commits: 173, agentCoauthored: 71 };
const mcp = { linear: { calls: 13, reads: 8, writes: 5 } };
const connectedTools = { github, mcp, customCalls: 17 };
const contact = { email: "quill@example.invalid" };
const leak = /phantom-|vaultworm/;

function fixture(t) {
  const dir = mkdtempSync(fileURLToPath(new URL(".tmp-tools-", import.meta.url)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const logs = join(dir, "logs", "-sprout");
  mkdirSync(logs, { recursive: true });
  const add = (id, month) => {
    const row = (type, content) => ({
      type, sessionId: id, cwd: "C:/imaginary/sprout", entrypoint: "cli",
      timestamp: month + "-12T23:00:00Z", message: { role: type, content },
    });
    writeFileSync(join(logs, id + ".jsonl"), [
      row("user", "Check the last change"),
      row("assistant", ["mcp__linear__get_issue", "mcp__vaultworm__send"].map((name, i) =>
        ({ type: "tool_use", id: "fake" + i, name, input: {} }))),
    ].map((r) => JSON.stringify(r)).join("\n") + "\n");
  };
  add("sprout", "2023-12");
  add("petal", "2024-02");
  const read = (file) => readFileSync(join(dir, "out", file), "utf8");
  const save = (file, value) => writeFileSync(join(dir, "out", file), JSON.stringify(value));
  const narrative = {
    summary: "2 sessions across 2 months.", cognitive: { narrative: "2 instructions and 2 reads." },
    projects: [{ id: "p1", domain: "plant care", did: "Improved watering." }],
  };
  function cli(args, answers = totals, status = 0) {
    writeFileSync(join(dir, "calls.jsonl"), "");
    const result = spawnSync(process.execPath, [
      "--import", new URL("./fake-gh.mjs", import.meta.url).href,
      fileURLToPath(new URL("../bin/apply-new.mjs", import.meta.url)), ...args,
      "--root", "logs", "--no-codex", "--no-opencode", "--no-pi", "--no-cursor", "--no-kimi",
      "--no-antigravity", "--no-gemini", "--name", "Quillix", "--email", contact.email, "--city", "Fernvale", "--status", "looking",
    ], { cwd: dir, encoding: "utf8", timeout: 15000, env: {
      ...process.env, ANTHROPIC_API_KEY: "", FAKE_SEARCH: JSON.stringify(answers), HOME: dir, USERPROFILE: dir,
    } });
    assert.equal(result.status, status, result.stderr + result.stdout);
    assert.doesNotMatch(result.stdout + result.stderr, leak);
    const events = readFileSync(join(dir, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map(JSON.parse);
    return { calls: events.filter((e) => e.command), delays: events.filter((e) => e.delay).map((e) => e.delay), stderr: result.stderr };
  }
  return { cli, add, read, save, narrative, json: (file) => JSON.parse(read(file)) };
}

test("prepare without --github makes zero calls and clears a previous yes", (t) => {
  const f = fixture(t);
  assert.deepEqual(f.cli(["prepare"]).calls, []);
  assert.equal(f.cli(["prepare", "--github"]).calls.length, 5);
  assert.deepEqual(f.cli(["prepare"]).calls, []);
  f.save("narrative.json", f.narrative);
  assert.deepEqual(f.cli(["finalize"]).calls, []);
  assert.deepEqual(f.cli(["submit", "--dry-run"]).calls, []);
  assert.equal(f.json("payload-preview.json").connectedTools.github, undefined);
});

test("gh searches whole UTC months once each, returning only deterministic counts", (t) => {
  const f = fixture(t);
  const { calls } = f.cli(["prepare", "--github"]);
  const range = "2023-12-01..2024-02-29";
  const commits = "author:@me author-date:" + range;
  assert.deepEqual(calls.map(({ args }) => args.find((s) => s.startsWith("q="))), [
    "q=is:pr author:@me created:" + range,
    "q=is:pr author:@me created:" + range + " merged:" + range,
    "q=is:pr reviewed-by:@me created:" + range,
    "q=" + commits,
    "q=" + commits + ' "Co-authored-by: Claude" OR "Co-authored-by: Codex" OR "Co-authored-by: Cursor" OR "Co-authored-by: Gemini" OR "Co-authored-by: Copilot" OR "Co-authored-by: opencode"',
  ]);
  calls.forEach(({ command, args, timeout }, i) => {
    assert.equal(command, "gh");
    assert.deepEqual(args.slice(0, 2), ["api", i < 3 ? "search/issues" : "search/commits"]);
    assert.ok(args.includes("GET") && args.includes("per_page=1") && !args.includes("--paginate"));
    assert.match(args[args.indexOf("--jq") + 1], /total_count.*incomplete_results/);
    assert.ok(timeout > 0 && timeout <= 30000);
  });
  const first = f.read("narrative-input.json");
  assert.doesNotMatch(first, leak);
  assert.deepEqual(JSON.parse(first).connectedTools.github, github);
  f.cli(["prepare", "--github"]);
  assert.equal(f.read("narrative-input.json"), first);
  const { stderr } = f.cli(["prepare", "--github"], [2, 3, 5, 6, 7]);
  assert.match(stderr, /inconsistent/);
  assert.equal(f.json("narrative-input.json").connectedTools.github, undefined);
});

test("missing gh, logout and incomplete or invalid answers disclose once and drop all GitHub counts", (t) => {
  const f = fixture(t);
  for (const [failure, reason] of [
    [{ error: { code: "ENOENT" } }, /not found/i],
    ["To get started with GitHub CLI, please run: gh auth login", /login|logged/i],
    ["gh: Bad credentials (HTTP 401) phantom-orbit", /login|logged/i],
    [{ status: 0, stdout: '{"total_count":9,"incomplete_results":true}' }, /incomplete/i],
    [{ status: 0, stdout: '{"total_count":-1,"incomplete_results":false}' }, /invalid/i],
    [{ status: 0, stdout: "bad" }, /invalid/i],
  ]) {
    const { calls, stderr } = f.cli(["prepare", "--github"], [51, failure]);
    assert.equal(calls.length, 2);
    const lines = stderr.split("\n").filter((line) => /GitHub/.test(line));
    assert.equal(lines.length, 1);
    assert.match(lines[0], reason);
    assert.equal(f.json("narrative-input.json").connectedTools.github, undefined);
  }
});

test("only rate limits and network failures retry with bounded exponential backoff", (t) => {
  const f = fixture(t);
  for (const failure of ["gh: API rate limit exceeded (HTTP 403)", "HTTP 429: secondary rate limit",
    "dial tcp: lookup github.invalid: no such host", { error: { code: "ETIMEDOUT" } }, { error: { code: "ECONNRESET" } }]) {
    const { calls, delays } = f.cli(["prepare", "--github"], [failure, failure, ...totals]);
    assert.equal(calls.length, 7);
    assert.deepEqual(calls[0], calls[2]);
    assert.ok(delays.length === 2 && delays[1] === 2 * delays[0]);
    assert.deepEqual(f.json("narrative-input.json").connectedTools.github, github);
  }
  for (const failure of ["HTTP 403: forbidden", "HTTP 429", "rate limit", "HTTP 422: invalid query"]) {
    assert.equal(f.cli(["prepare", "--github"], [failure]).calls.length, 1);
  }
  const exhausted = f.cli(["prepare", "--github"], Array(4).fill("connection reset by peer"));
  assert.equal(exhausted.calls.length, 3);
  assert.match(exhausted.stderr, /GitHub/);
  assert.equal(f.json("narrative-input.json").connectedTools.github, undefined);
});

test("finalize recalls consent, renders counts and submit rechecks the original window after log growth", (t) => {
  const f = fixture(t);
  f.cli(["prepare", "--github"]);
  f.save("narrative.json", f.narrative);
  assert.equal(f.cli(["finalize"]).calls.length, 5);
  const profile = f.json("candidate.json");
  f.cli(["finalize"]);
  const again = f.json("candidate.json");
  assert.deepEqual({ ...again, generatedAt: profile.generatedAt }, profile);
  assert.deepEqual(profile.connectedTools, { github, mcp: { linear: { calls: 2, reads: 2, writes: 0 } }, customCalls: 2 });
  assert.match(f.read("profile.md"), /## How they use coding agents[^]*### Connected tools[^]*GitHub[^]*51[^]*linear[^]*2 reads/);
  f.add("bud", "2024-03");
  const { calls } = f.cli(["submit", "--dry-run"], [55, ...totals.slice(1)]);
  assert.equal(calls.length, 5);
  for (const { args } of calls) assert.match(args.join(" "), /2023-12-01\.\.2024-02-29/);
  const rebuilt = f.json("payload-preview.json").connectedTools;
  assert.equal(rebuilt.github.opened, 55);
  assert.equal(rebuilt.mcp.linear.reads, 3);
  assert.doesNotMatch(f.read("payload-preview.json"), leak);
  f.cli(["submit", "--dry-run"], [50, ...totals.slice(1)], 2);
  assert.equal(f.json("payload-preview.json").connectedTools.github.opened, 50);
});

test("generate saves consent and submit discards stale GitHub counts on failure", (t) => {
  const f = fixture(t);
  f.cli(["prepare"]);
  f.save("narrative.json", f.narrative);
  f.cli(["generate", "--github", "--narrative-file", "out/narrative.json"]);
  assert.deepEqual(f.json("candidate.json").connectedTools.github, github);
  assert.match(f.cli(["submit", "--dry-run"], ["HTTP 401"]).stderr, /GitHub/);
  assert.equal(f.json("payload-preview.json").connectedTools.github, undefined);
  const p = f.json("candidate.json");
  p.window.to = "2024-13 org:phantom-orbit";
  f.save("candidate.json", p);
  assert.deepEqual(f.cli(["submit", "--dry-run"]).calls, []);
});

const session = (sessionId, names) => ({
  sessionId, source: "codex", cwdRedacted: "C:/imaginary/sprout",
  messages: [{ toolUses: names.map((name) => ({ name: "mcp__" + name })) }],
});

test("MCP splits public actions, leaves unknown verbs in totals and never names custom servers", () => {
  const calls = ["get_issue", "list-comments", "searchIssues", "query", "fetch_data", "create_issue", "save",
    "updateItem", "delete-item", "comment", "send_message", "merge", "getaway", "preview"];
  const parsed = { sessions: [session("sprout", [...calls.map((verb) => "linear__" + verb),
    "claude_ai_Linear__get_comment", "plugin_vaultworm_github__merge_pull_request",
    "vaultworm__list", "vaultworm__delete"])] };
  const usage = literacy.computeAgentUsage(parsed);
  assert.deepEqual(usage.connectedTools, {
    mcp: { github: { calls: 1, reads: 0, writes: 1 }, linear: { calls: 15, reads: 6, writes: 7 } }, customCalls: 2,
  });
  assert.doesNotMatch(JSON.stringify(usage), leak);
});

test("MCP survives machine export and counts a synced session once", async () => {
  const synced = session("petal", ["slack__send_message", "vaultworm__save"]);
  const stream = new PassThrough();
  const remote = readExport(stream);
  await exportStream({ sessions: [synced, session("bud", ["claude_ai_Slack__list_channels", "notion__create_page"])] }, stream);
  const parsed = mergeMachines({ sessions: [synced] }, [await remote]);
  assert.deepEqual(literacy.computeAgentUsage(parsed).connectedTools, {
    mcp: { notion: { calls: 1, reads: 0, writes: 1 }, slack: { calls: 2, reads: 1, writes: 1 } }, customCalls: 1,
  });
});

test("payload and narrative whitelist only public keys and integer counts at every level", () => {
  const dirty = structuredClone(connectedTools);
  dirty.github.repo = "phantom-orbit/phantom-fern";
  dirty.org = "phantom-orbit";
  dirty.mcp.linear.tool = "vaultworm";
  dirty.mcp.vaultworm = mcp.linear;
  dirty.mcp.github = { calls: "phantom-fern", reads: {}, writes: -3 };
  const profile = { schema: "playnew-profile/v1", contact, connectedTools: dirty };
  for (const result of [buildPayload(profile), narrativeInputFor([], [], profile)]) {
    assert.deepEqual(result.connectedTools, connectedTools);
    assert.doesNotMatch(JSON.stringify(result), leak);
  }
});

test("each connected count is checked in one direction, including a server absent from fresh logs", () => {
  const check = (derived) => assessAgainstLogs({ connectedTools }, [], { connectedTools: derived });
  assert.deepEqual(check(connectedTools).issues, []);
  for (const path of [["customCalls"], ...Object.keys(github).map((k) => ["github", k]),
    ...Object.keys(mcp.linear).map((k) => ["mcp", "linear", k])]) {
    const derived = structuredClone(connectedTools);
    const key = path.pop();
    const row = path.reduce((o, k) => o[k], derived);
    row[key]++;
    assert.deepEqual(check(derived).issues, []);
    row[key] -= 2;
    assert.equal(check(derived).excessClaims, 1, key);
  }
  assert.equal(check({ ...connectedTools, mcp: {} }).excessClaims, 3);
  const partial = { github: { opened: 99 }, mcp: { linear: { writes: 22 } } };
  assert.equal(assessAgainstLogs({ connectedTools: partial }, [], { connectedTools }).excessClaims, 2);
});

test("agentic literacy prose can cite every connected count but cannot ground an invented number", () => {
  const counts = [...totals, 13, 8, 5, 17];
  const g = assessGroundedness({ connectedTools, agenticLiteracy: { narrative: counts.join(" and ") + " and 910" } });
  assert.equal(g.supported, counts.length);
  assert.deepEqual(g.anomalies, [{ where: "agenticLiteracy.narrative", anchor: "910", kind: "number" }]);
});

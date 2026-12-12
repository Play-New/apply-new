import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { exportStream, readExport, mergeMachines } from "../src/machines.mjs";
import { readCodex } from "../src/adapters/codex.mjs";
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

function fixture(t, intakeUrl) {
  const dir = mkdtempSync(fileURLToPath(new URL(".tmp-tools-", import.meta.url)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const logs = join(dir, "logs", "-sprout");
  mkdirSync(logs, { recursive: true });
  const add = (id, date, command, flags = {}) => {
    const row = (type, content) => ({
      type, sessionId: id, cwd: "C:/imaginary/sprout", entrypoint: "cli", ...flags,
      timestamp: date + "T23:00:00Z", message: { role: type, content },
    });
    const calls = command
      ? [{ type: "tool_use", id: "fake-shell", name: "Bash", input: { command } }]
      : ["mcp__linear__get_issue", "mcp__vaultworm__send"].map((name, i) =>
        ({ type: "tool_use", id: "fake" + i, name, input: {} }));
    writeFileSync(join(logs, id + ".jsonl"), [
      row("user", "Check the last change"),
      row("assistant", calls),
    ].map((r) => JSON.stringify(r)).join("\n") + "\n");
  };
  add("sprout", "2023-12-04");
  add("petal", "2023-12-29");
  const read = (file) => readFileSync(join(dir, "out", file), "utf8");
  const save = (file, value) => writeFileSync(join(dir, "out", file), JSON.stringify(value));
  const narrative = {
    summary: "2 sessions across 2 weeks.", cognitive: { narrative: "2 instructions and 2 reads." },
    projects: [{ id: "p1", domain: "plant care", did: "Improved watering." }],
  };
  function cli(args, answers = totals, status = 0, daysLater = 0) {
    writeFileSync(join(dir, "calls.jsonl"), "");
    const result = spawnSync(process.execPath, [
      "--import", new URL("./fake-gh.mjs", import.meta.url).href,
      fileURLToPath(new URL("../bin/apply-new.mjs", import.meta.url)), ...args,
      "--root", "logs", "--no-codex", "--no-opencode", "--no-pi", "--no-cursor", "--no-kimi",
      "--no-antigravity", "--no-gemini", "--name", "Quillix", "--email", contact.email, "--city", "Fernvale", "--status", "looking",
    ], { cwd: dir, encoding: "utf8", timeout: 15000, env: {
      ...process.env, PLAYNEW_INTAKE_URL: intakeUrl, ANTHROPIC_API_KEY: "", DAYS_LATER: String(daysLater),
      FAKE_SEARCH: JSON.stringify(answers), HOME: dir, USERPROFILE: dir,
    } });
    assert.equal(result.status, status, result.stderr + result.stdout);
    assert.doesNotMatch(result.stdout + result.stderr, leak);
    const events = readFileSync(join(dir, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map(JSON.parse);
    return { events, calls: events.filter((e) => e.command), delays: events.filter((e) => e.delay).map((e) => e.delay), stdout: result.stdout, stderr: result.stderr };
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

test("prepare pins finalize and submit to the same instant even after new messages arrive", (t) => {
  const f = fixture(t);
  f.add("expired", "2023-12-03", "docker ps");
  f.add("child", "2023-12-30", "gh help", { isSidechain: true });
  f.add("old-child", "2023-12-03", "gh help", { isSidechain: true });
  f.cli(["prepare"]);
  const window = f.json("window.json");
  assert.deepEqual(window, { from: "2023-12-04T00:00:00.000Z", to: "2024-01-01T00:00:00.000Z", days: 28 });
  const input = f.json("narrative-input.json");
  assert.equal(input.aiRelationship.sampledPrompts, 2);
  assert.equal(input.distribution.multiWeekProducts, 1);
  assert.equal(input.intensity.observedDays, 28);
  f.add("tomorrow", "2024-01-01", "docker ps");
  f.save("narrative.json", f.narrative);
  f.cli(["finalize"], totals, 0, 1);
  const p = f.json("candidate.json");
  assert.deepEqual(p.window, window);
  assert.equal(p.generatedAt, window.to);
  assert.equal(p.volume.sessions, 2);
  assert.equal(p.volume.subagentSessions, 1);
  f.save("window.json", {});
  f.cli(["submit", "--dry-run"], totals, 0, 1);
  const preview = f.json("payload-preview.json");
  assert.deepEqual(preview.window, window);
  assert.deepEqual(preview.volume, p.volume);
  assert.equal(preview.connectedTools.cli, undefined);
  for (const flag of ["--dry-run", "--yes"]) {
    const { stderr } = f.cli(["submit", flag, "--endpoint", "https://example.invalid"], totals, 2, 3);
    assert.match(stderr, /regenerate.*oldest.*deleted/i);
  }
  delete p.window.days;
  f.save("candidate.json", p);
  assert.match(f.cli(["submit", "--dry-run"], totals, 2).stderr, /regenerate.*oldest.*deleted/i);
});

test("submit names the same destination in consent and dry-run output", (t) => {
  const f = fixture(t);
  const hint = /Play New's intake unless you pass --endpoint or set PLAYNEW_INTAKE_URL/;
  assert.match(f.cli(["prepare"]).stdout, hint);
  f.save("narrative.json", f.narrative);
  assert.match(f.cli(["finalize"]).stdout, hint);
  const custom = f.cli(["submit", "--dry-run", "--endpoint", "https://intake.example.invalid/private-path"]).stdout;
  const preview = f.read("payload-preview.json");
  assert.doesNotMatch(custom, /submit to Play New|sent to Play New|private-path/);
  assert.ok(custom.includes("About to submit to intake.example.invalid (not Play New's intake)"));
  assert.ok(custom.includes("Nothing was sent to intake.example.invalid (not Play New's intake)."));
  const standard = f.cli(["submit", "--dry-run"]).stdout;
  assert.equal(f.read("payload-preview.json"), preview);
  assert.ok(standard.includes("About to submit to Play New (dashboard.playnew.com)"));
  assert.ok(standard.includes("Nothing was sent to Play New (dashboard.playnew.com)."));
});

test("submit --yes distinguishes a different intake on the default host before posting", (t) => {
  const f = fixture(t, "https://dashboard.playnew.com/other-intake");
  f.cli(["prepare"]);
  f.save("narrative.json", f.narrative);
  f.cli(["finalize"]);
  const { stdout, stderr } = f.cli(["submit", "--yes"], totals, 1);
  assert.match(stderr, /Unexpected network request/);
  assert.ok(stdout.includes("About to submit to dashboard.playnew.com (not Play New's intake)"));
  assert.doesNotMatch(stdout, /other-intake/);
});

test("submit rejects a remote HTTP endpoint before printing anything", (t) => {
  const f = fixture(t);
  const { stdout, stderr } = f.cli(["submit", "--dry-run", "--endpoint", "http://intake.example.invalid/x"], totals, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /remote endpoint must use https/);
});

test("submit explains the automation threshold only for excess delegated work", (t) => {
  const f = fixture(t);
  f.cli(["prepare"]);
  f.save("narrative.json", f.narrative);
  f.cli(["finalize"]);
  const p = f.json("candidate.json");
  const preview = (claim) => {
    f.save("candidate.json", { ...p, projects: [{ ...p.projects[0], ...claim }] });
    return f.cli(["submit", "--dry-run"], totals, 2).stdout;
  };
  const sessions = preview({ sessions: 3 });
  assert.match(sessions, /claims 3 sessions, logs show 2/);
  assert.match(sessions, /Claude Code prunes sessions/);
  assert.doesNotMatch(sessions, /automation/);
  const delegated = preview({ delegated: { runs: 9 } });
  assert.match(delegated, /delegated[.]runs claims 9, logs show 0/);
  assert.match(delegated, /scheduled agent.*automation threshold/i);
  assert.match(delegated, /earlier delegated runs.*automation/i);
  assert.match(delegated, /regenerate now and submit right away/);
});

test("gh searches the fixed UTC date range once each, returning only deterministic counts", (t) => {
  const f = fixture(t);
  const { calls } = f.cli(["prepare", "--github"]);
  const range = "2023-12-04..2024-01-01";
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

test("gh spaces the five searches without waiting before the first or after the last", (t) => {
  const { events } = fixture(t).cli(["prepare", "--github"]);
  assert.deepEqual(events.map((e) => e.command ?? e.delay), ["gh", 2000, "gh", 2000, "gh", 2000, "gh", 2000, "gh"]);
});

test("missing gh, logout and malformed or invalid answers disclose once and drop all GitHub counts", (t) => {
  const f = fixture(t);
  for (const [failure, reason] of [
    [{ error: { code: "ENOENT" } }, /not found/i],
    ["To get started with GitHub CLI, please run: gh auth login", /login|logged/i],
    ["gh: Bad credentials (HTTP 401) phantom-orbit", /login|logged/i],
    [{ status: 0, stdout: '{"total_count":9}' }, /incomplete/i],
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

const incomplete = { status: 0, stdout: '{"total_count":9,"incomplete_results":true}' };

test("an incomplete search retries the same query and keeps only the complete count", (t) => {
  const f = fixture(t);
  const { calls, delays } = f.cli(["prepare", "--github"], [51, incomplete, ...totals.slice(1)]);
  assert.deepEqual(f.json("narrative-input.json").connectedTools.github, github);
  assert.deepEqual(calls[1], calls[2]);
  assert.deepEqual(delays, [2000, 1000, 2000, 2000, 2000]);
});

for (const [kind, middle] of [["incomplete search", incomplete], ["network error", "connection reset"]]) {
  test("an incomplete third attempt drops all counts after a prior " + kind, (t) => {
    const f = fixture(t);
    const { calls, delays, stderr } = f.cli(["prepare", "--github"], [51, incomplete, middle, incomplete, 23]);
    assert.equal(calls.length, 4);
    assert.deepEqual(delays, [2000, 1000, 2000]);
    assert.deepEqual(stderr.split("\n").filter((line) => /GitHub/.test(line)), ["Skipping GitHub: incomplete search."]);
    assert.equal(f.json("narrative-input.json").connectedTools.github, undefined);
  });
}

test("a rate limit beyond the wait cap skips immediately", (t) => {
  const f = fixture(t);
  const { calls, delays, stderr } = f.cli(["prepare", "--github"], ["HTTP 429\nRetry-After: 301", ...totals]);
  assert.equal(calls.length, 1);
  assert.deepEqual(delays, []);
  assert.match(stderr, /Skipping GitHub: .*rate limit.*wait/i);
  assert.doesNotMatch(stderr, /waiting/i);
  assert.equal(f.json("narrative-input.json").connectedTools.github, undefined);
});

const primary = "gh: API rate limit exceeded (HTTP 403) phantom-orbit";
const secondary = "gh: You have exceeded a secondary rate limit. Please wait a few minutes (HTTP 403)";
for (const [kind, failure] of [["primary", primary], ["secondary", secondary], ["429", "HTTP 429: secondary rate limit"]]) {
  test(kind + " rate limit reports each exponential wait without diagnostics", (t) => {
    const f = fixture(t);
    const { calls, delays, stderr } = f.cli(["prepare", "--github"], [failure, failure, ...totals]);
    assert.deepEqual(delays, [60000, 120000, 2000, 2000, 2000, 2000]);
    assert.deepEqual(calls[0], calls[2]);
    const waits = stderr.split("\n").filter((line) => /waiting/i.test(line));
    assert.equal(waits.length, 2);
    assert.match(waits[0], /60 seconds/);
    assert.match(waits[1], /120 seconds/);
    assert.deepEqual(f.json("narrative-input.json").connectedTools.github, github);
  });
}

for (const [hint, failure] of [
  ["Retry-After seconds", secondary + "\nRetry-After: 17"],
  ["Retry-After date", primary + "\nRetry-After: Mon, 01 Jan 2024 00:00:17 GMT"],
  ["reset in stdout", { status: 1, stderr: primary, stdout: "X-RateLimit-Reset: 1704067217" }],
  ["JSON retry_after", { status: 1, stderr: "HTTP 429", stdout: '{"message":"secondary rate limit phantom-orbit","retry_after":17}' }],
]) {
  test("rate limit uses " + hint, (t) => {
    const f = fixture(t);
    const { delays, stderr } = f.cli(["prepare", "--github"], [failure, ...totals]);
    assert.equal(delays[0], 17000);
    assert.match(stderr, /waiting 17 seconds/i);
    assert.deepEqual(f.json("narrative-input.json").connectedTools.github, github);
  });
}

test("rate limit waits and search spacing share a five minute cap across queries", (t) => {
  const f = fixture(t);
  const { calls, delays, stderr } = f.cli(["prepare", "--github"], [
    primary + "\nRetry-After: 180", 51, secondary + "\nRetry-After: 119", ...totals.slice(1),
  ]);
  assert.deepEqual(delays, [180000, 2000]);
  assert.equal(calls.length, 3);
  assert.match(stderr, /Skipping GitHub: .*rate limit.*wait/i);
  assert.doesNotMatch(stderr, /waiting 119/i);
  assert.equal(f.json("narrative-input.json").connectedTools.github, undefined);
});

test("a persistent rate limit skips after three attempts without another wait", (t) => {
  const f = fixture(t);
  const { calls, delays, stderr } = f.cli(["prepare", "--github"], Array(3).fill(primary + "\nRetry-After: invalid"));
  assert.equal(calls.length, 3);
  assert.deepEqual(delays, [60000, 120000]);
  assert.match(stderr, /Skipping GitHub: .*rate limit/i);
  assert.equal(f.json("narrative-input.json").connectedTools.github, undefined);
});

test("network failures keep short bounded retries and unrelated HTTP errors stop immediately", (t) => {
  const f = fixture(t);
  for (const failure of ["dial tcp: lookup github.invalid: no such host", { error: { code: "ETIMEDOUT" } }, { error: { code: "ECONNRESET" } }]) {
    const { calls, delays } = f.cli(["prepare", "--github"], [failure, failure, ...totals]);
    assert.equal(calls.length, 7);
    assert.deepEqual(calls[0], calls[2]);
    assert.deepEqual(delays, [1000, 2000, 2000, 2000, 2000, 2000]);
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
  assert.deepEqual(again, profile);
  assert.deepEqual(profile.connectedTools, { github, mcp: { linear: { calls: 2, reads: 2, writes: 0 } }, customCalls: 2 });
  assert.match(f.read("profile.md"), /## How they use coding agents[^]*### Connected tools[^]*GitHub[^]*51[^]*linear[^]*2 reads/);
  f.add("bud", "2024-01-01");
  const { calls } = f.cli(["submit", "--dry-run"], [55, ...totals.slice(1)]);
  assert.equal(calls.length, 5);
  for (const { args } of calls) assert.match(args.join(" "), /2023-12-04\.\.2024-01-01/);
  const rebuilt = f.json("payload-preview.json").connectedTools;
  assert.equal(rebuilt.github.opened, 55);
  assert.equal(rebuilt.mcp.linear.reads, 2);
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
  assert.deepEqual(f.json("window.json"), f.json("candidate.json").window);
  assert.equal(f.json("candidate.json").generatedAt, "2024-01-01T00:00:00.000Z");
  assert.match(f.cli(["submit", "--dry-run"], ["HTTP 401"]).stderr, /GitHub/);
  assert.equal(f.json("payload-preview.json").connectedTools.github, undefined);
  const p = f.json("candidate.json");
  p.window.to = "2024-13 org:phantom-orbit";
  f.save("candidate.json", p);
  assert.deepEqual(f.cli(["submit", "--dry-run"], totals, 2).calls, []);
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

const shell = (sessionId, ...commands) => ({
  ...session(sessionId, []),
  messages: [{ toolUses: commands.map((cmd) => ({ name: "Bash", cmd })) }],
});

test("CLI counts use only public executables after assignments and wrappers in each shell segment", () => {
  const s = shell("fern",
    'X=1 sudo env Y="two words" timeout 30 /phantom-tools/gh pr list && aws help || gh help; docker ps | kubectl version\nvercel ls',
    'timeout 5 sudo env MODE=test "Z:\\phantom tools\\supabase.exe" status',
    "glab; netlify; railway; flyctl; gcloud; az; helm; terraform; wrangler; firebase; heroku; stripe",
    "git gh; npm run aws; npx vercel; node docker; python kubectl; vaultworm; gh-helper; echo /phantom-tools/gh",
    'echo "x && gh help" | cat # ; docker ps\ncat <<END\naws help\nEND\nvercel ls',
    "echo x\\; gh help; timeout gh; env NOT_A_CALL=gh", null, { cmd: "gh" });
  s.messages[0].toolUses.push({ name: "Read", cmd: "gh" });
  const usage = literacy.computeAgentUsage({ sessions: [s] });
  assert.deepEqual(usage.connectedTools.cli, {
    gh: 2, aws: 1, docker: 1, kubectl: 1, vercel: 2, supabase: 1, glab: 1, netlify: 1, railway: 1,
    flyctl: 1, gcloud: 1, az: 1, helm: 1, terraform: 1, wrangler: 1, firebase: 1, heroku: 1, stripe: 1,
  });
  assert.doesNotMatch(JSON.stringify(usage), leak);
});

test("CLI counts include Codex exec, shell arrays and command events once", (t) => {
  const dir = mkdtempSync(fileURLToPath(new URL(".tmp-codex-", import.meta.url)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const call = (name, args) => ({ type: "response_item", payload: { type: "function_call", name, arguments: JSON.stringify(args) } });
  const event = (command) => ({ type: "event_msg", payload: { type: "item_completed", item: { type: "CommandExecution", command } } });
  const log = (id, ...items) => writeFileSync(join(dir, id + ".jsonl"), [
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Check progress" }] } },
    ...items,
  ].map((r) => JSON.stringify(r)).join("\n"));
  log("fern", call("exec_command", { cmd: "gh status" }), event(["gh", "status"]),
    call("shell_command", { command: "aws help" }), call("shell", { command: ["bash", "-lc", "docker ps"] }));
  log("bud", event(["/phantom-tools/zsh", "-c", "kubectl version"]), event(["python", "-c", "gh"]),
    event(["git", "commit", "-m", "example; gh help"]));
  assert.deepEqual(literacy.computeAgentUsage(readCodex(dir)).connectedTools.cli, { gh: 1, aws: 1, docker: 1, kubectl: 1 });
});

test("CLI counts survive machine export, including remote-only calls and each synced session once", async () => {
  const synced = shell("bud", "gh status");
  const stream = new PassThrough();
  const remote = readExport(stream);
  await exportStream({ sessions: [synced, shell("fern", "gh help && aws help")] }, stream);
  const parsed = mergeMachines({ sessions: [synced, shell("petal", "vercel ls")] }, [await remote]);
  assert.deepEqual(literacy.computeAgentUsage(parsed).connectedTools.cli, { gh: 2, aws: 1, vercel: 1 });
});

test("CLI counts in the narrative and payload discard unknown names, paths and malformed counts", () => {
  const cli = { gh: 4, vaultworm: 3, "/phantom-tools/aws": 1, aws: "2", glab: -1, docker: 1.5,
    az: Number.MAX_SAFE_INTEGER + 1, helm: { args: "phantom-orbit" }, git: 2, node: 1, npm: 1 };
  const profile = { schema: "playnew-profile/v1", contact, connectedTools: { ...connectedTools, cli } };
  for (const result of [buildPayload(profile), narrativeInputFor([], [], profile)]) {
    assert.deepEqual(result.connectedTools, { ...connectedTools, cli: { gh: 4 } });
    assert.doesNotMatch(JSON.stringify(result), leak);
  }
});

test("CLI claims may grow in the logs but cannot exceed individual fresh counts", () => {
  const profile = { connectedTools: { cli: { gh: 7, aws: 9 } } };
  const check = (cli) => assessAgainstLogs(profile, [], { connectedTools: { cli } });
  assert.deepEqual(check({ gh: 7, aws: 10 }).issues, []);
  assert.equal(check({ gh: 6, aws: 20 }).excessClaims, 1);
  assert.equal(check({ gh: 7 }).excessClaims, 1);
});

test("CLI names and counts ground narrative citations only for observed public tools", () => {
  const g = assessGroundedness({
    connectedTools: { cli: { supabase: 43, vercel: 0, prisma: 91 } },
    agenticLiteracy: { narrative: "43 Supabase calls, 91 Prisma calls and Vercel." },
  });
  assert.equal(g.supported, 2);
  assert.deepEqual(g.anomalies.map((a) => a.anchor).sort(), ["91", "prisma", "vercel"]);
});

test("CLI counts render alongside MCP for personal sessions and submit rebuilds them without GitHub", (t) => {
  const f = fixture(t);
  f.add("sprout", "2023-12-04", "/phantom-tools/gh status && gh help; vaultworm phantom-orbit");
  f.add("seed", "2023-12-29", "aws help", { entrypoint: "sdk-cli" });
  f.add("leaf", "2023-12-29", "vercel ls", { isSidechain: true });
  f.cli(["prepare"]);
  f.save("narrative.json", f.narrative);
  f.cli(["finalize"]);
  f.add("bud", "2023-12-30", "gh help | docker ps");
  assert.deepEqual(f.cli(["submit", "--dry-run"]).calls, []);
  assert.deepEqual(f.json("payload-preview.json").connectedTools.cli, { gh: 3, docker: 1 });
  for (const file of ["narrative-input.json", "candidate.json"]) {
    assert.deepEqual(f.json(file).connectedTools.cli, { gh: 2 });
  }
  assert.match(f.read("profile.md"), /### Connected tools[^]*\| CLI \| gh \| 2 calls \|[^]*\| MCP \| linear \|/);
  for (const file of ["narrative-input.json", "candidate.json", "profile.md", "payload-preview.json"]) {
    assert.doesNotMatch(f.read(file), leak);
  }
});

import assert from "node:assert/strict";
import { buildDigest } from "../src/digest.mjs";
import { headlessRunsOf } from "../src/sources.mjs";
import { fixedWindow, windowParsed } from "../src/window.mjs";
import { forAll, random, stamp, product, session, message, toolUse, headlessRun } from "./property.mjs";

const windowOf = (offset) => fixedWindow(Date.parse(stamp) + offset);
const instant = (r, window) => r.iso(window, r.pick([true, false]));

forAll("window keeps exactly the in-range messages in any session order", (r) => {
  const window = windowOf(r.int(0, 30_000_000_000));
  return { window, rows: r.array(1, 6, () => r.array(1, 6, () => instant(r, window))) };
}, ({ window, rows }) => {
  const sessions = rows.map((times, i) => session(i, product("toy"), times.map((ts) => message(ts))));
  const expected = rows.map((times, id) => [id, times.filter((ts) => ts >= window.from && ts <= window.to)])
    .filter(([, times]) => times.length);
  const once = windowParsed({ sessions }, window);
  assert.deepEqual(once.sessions.map((s) => [s.sessionId, s.messages.map((m) => m.ts)]), expected);
  assert.deepEqual(windowParsed(once, { ...window }), once);
  const reversed = windowParsed({ sessions: [...sessions].reverse() }, window);
  reversed.sessions.sort((a, b) => a.sessionId - b.sessionId);
  assert.deepEqual(reversed, once);
});

forAll("window clips exactly the overlapping headless runs", (r) => {
  const window = windowOf(r.int(0, 30_000_000_000));
  const spans = r.array(1, 8, () => {
    const [from, to] = [instant(r, window), instant(r, window)].sort();
    return { from, to };
  });
  return { window, spans };
}, ({ window, spans }) => {
  const headlessRuns = spans.map(({ from, to }, i) => headlessRun(product("toy"), `key${i}`, from, to));
  const expected = headlessRuns.filter((run) => run.from <= window.to && run.to >= window.from)
    .map((run) => ({ ...run, from: run.from < window.from ? window.from : run.from, to: run.to > window.to ? window.to : run.to }));
  const once = windowParsed({ sessions: [], headlessRuns }, window);
  assert.deepEqual(once.headlessRuns, expected);
  assert.equal(once.headless.codex ?? 0, expected.length);
  assert.deepEqual(windowParsed(once, { ...window }), once);
});

forAll("digest projects keep their order and counts across shuffles", (r) => ({
  rows: r.array(2, 9, () => ({
    repo: r.int(0, 3), source: r.pick(["codex", "pi"]), cmd: r.pick(["git commit", "npm test", "gh help"]),
    ts: r.iso(windowOf(0), true),
  })),
  runs: r.array(2, 18, () => r.int(0, 5)), order: r.int(0, 9999),
}), ({ rows, runs, order }) => {
  const rng = random(order);
  const repo = (id) => product(`toy${id}`);
  // Hold prompt content constant per product to isolate ordering and aggregation from prompt sampling.
  const sessions = rows.map((row, i) => session(i, repo(row.repo), [
    message(row.ts, `Review toy ${row.repo}`), message(row.ts, "", [toolUse("Bash", "", row.cmd)]),
  ], row.source));
  const headlessRuns = runs.map((id, i) => ({
    ...headlessRun(repo(id), "batch", new Date(Date.parse(stamp) - i * 86400000).toISOString()),
    commits: i % 3, edits: [`file${i}`], checksRun: i % 2 === 0,
  }));
  const expected = buildDigest({ sessions, headlessRuns }).projects;
  assert.deepEqual(buildDigest({ sessions: rng.shuffle(sessions), headlessRuns: rng.shuffle(headlessRuns) }).projects, expected);
}, { runs: 50 });

forAll("headless work partitions by product and recurring prompt", (r) =>
  r.array(1, 4, () => ({ a: r.int(0, 13), b: r.int(0, 13), blank: r.int(0, 12) })), (groups) => {
  const headlessRuns = [headlessRun(null)];
  const expected = new Map();
  groups.forEach(({ a, b, blank }, i) => {
    const repo = product(`toy${i}`);
    for (const [key, count] of [["a", a], ["b", b], [undefined, blank]]) {
      for (let j = 0; j < count; j++) headlessRuns.push(headlessRun(repo, key));
    }
    const recurring = [a, b].filter((n) => n >= 10);
    if (a + b + blank) expected.set(repo.label, [a + b + blank, recurring.length, recurring.reduce((n, k) => n + k, 0)]);
  });
  const { projects } = buildDigest({ sessions: [], headlessRuns });
  assert.equal(projects.length, expected.size);
  for (const p of projects) {
    const [total, count, automated] = expected.get(p.repo);
    assert.equal((p.delegated?.runs ?? 0) + (p.automations?.runs ?? 0), total);
    assert.equal(Boolean(p.automations), count > 0);
    assert.equal(p.automations?.count ?? 0, count);
    assert.equal(p.automations?.runs ?? 0, automated);
  }
});

const task = (text, tools) => session("toy", product("gear"), [message(stamp, text), message(stamp, "", tools)]);

forAll("prompt keys ignore whitespace and digit substitutions", (r) => ({
  word: r.string("abcdefgh", 2, 8), digits: r.string("123456789", 1, 9), gap: r.string(" \t\n", 1, 5),
}), ({ word, digits, gap }) => {
  const prompts = [`${word} ${"0".repeat(digits.length)}`, `${gap}${word}${gap}${digits}\n`, `other ${digits}`];
  const [a, b, c] = headlessRunsOf(prompts.map((text) => task(text, [toolUse("Read")])));
  assert.ok(a.promptKey);
  assert.equal(a.promptKey, b.promptKey);
  assert.notEqual(a.promptKey, c.promptKey);
});

forAll("tool-free runs never receive a product", (r) => r.array(1, 8, () => r.string("abc ", 0, 10)), (texts) => {
  const runs = headlessRunsOf([task("open", [toolUse("Read")]), ...texts.map((text) => task(text, []))]);
  assert.ok(runs[0].product);
  assert.equal(runs.length, texts.length + 1);
  for (const run of runs.slice(1)) assert.equal(run.product, undefined);
  assert.equal(buildDigest({ sessions: [], headlessRuns: runs }).projects[0].delegated.runs, 1);
});

// Each source tags a vertex so the digest exposes exact component membership.
const sources = ["codex", "pi", "cursor", "opencode", "kimi", "gemini", "claude-code", "antigravity"];
function component(roots, start) {
  const seen = new Set([start]);
  for (const i of seen) {
    roots.forEach((other, j) => {
      if (roots[i].some((hash) => other.includes(hash))) seen.add(j);
    });
  }
  return [...seen].map((i) => sources[i]).sort();
}

forAll("renamed repositories join exactly the connected root sets", (r) => ({
  sets: r.array(2, sources.length, () => r.pick([null, ["invalid"], r.array(0, 3, () => r.int(0, 5))])),
  order: r.int(0, 9999),
}), ({ sets, order }) => {
  const valid = sets.map((set) => (set ?? []).filter(Number.isInteger));
  const sessions = sets.map((set, i) => {
    const hashes = set?.map((n) => Number.isInteger(n) ? String(n).repeat(n % 2 ? 40 : 64) : n);
    return session(i, product(`toy${i}`, hashes), [message()], sources[i]);
  });
  const projects = buildDigest({ sessions }).projects;
  assert.deepEqual(buildDigest({ sessions: random(order).shuffle(sessions) }).projects, projects);
  const groups = projects.map((p) => Object.keys(p.orchestration.tools).sort());
  valid.forEach((_, i) => {
    assert.deepEqual(groups.filter((g) => g.includes(sources[i])), [component(valid, i)]);
  });
}, { runs: 120 });

// Headless runs are orchestration evidence: counted, with how many ran at
// once and from how many folders, while their script-written prompts stay
// out of every human metric.
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeAgenticLiteracy } from "../src/agentic-literacy.mjs";
import { headlessRunsOf } from "../src/sources.mjs";

const run = (cwd, from, to) => ({
  source: "claude-code", headless: true, cwdRedacted: cwd,
  messages: [{ role: "user", ts: from, textRedacted: "scripted prompt" }, { role: "assistant", ts: to, textRedacted: "" }],
});

test("runs, folders and peak parallelism", () => {
  const runs = headlessRunsOf([
    run("/r/a", "2026-05-01T10:00:00Z", "2026-05-01T10:10:00Z"),
    run("/r/a", "2026-05-01T10:05:00Z", "2026-05-01T10:12:00Z"),
    run("/r/b", "2026-05-01T10:06:00Z", "2026-05-01T10:07:00Z"),
    run("/r/b", "2026-05-01T11:00:00Z", "2026-05-01T11:01:00Z"),
  ]);
  const lit = computeAgenticLiteracy({ sessions: [], headlessRuns: runs });
  assert.deepEqual(lit.uses.headlessRuns, { runs: 4, folders: 2, peakParallel: 3 });
  assert.doesNotMatch(JSON.stringify(runs), /scripted prompt/);
});

test("no headless runs reads as zeros", () => {
  assert.deepEqual(computeAgenticLiteracy({ sessions: [] }).uses.headlessRuns, { runs: 0, folders: 0, peakParallel: 0 });
});

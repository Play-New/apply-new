// Two profile rows may carry one label (two repositories with one name).
// Their claims together must not exceed what the logs show for that label.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assessAgainstLogs } from "../src/consistency.mjs";

const logs = [
  { repo: "api", sessions: 2, landing: { commits: 2 }, orchestration: { dispatchCommands: 1, delegation: 1, tools: { codex: 1 }, toolOverlap: false } },
  { repo: "api", sessions: 1, landing: { commits: 0 }, orchestration: { dispatchCommands: 0, delegation: 0, tools: {}, toolOverlap: false } },
];
const row = (id, over = {}) => ({ id, repoLabel: "api", sessions: 1, landing: { commits: 0 }, ...over });
const check = (projects) => assessAgainstLogs({ volume: {}, projects }, logs);

test("two rows that split the label's commits pass", () => {
  assert.equal(check([row("p1", { landing: { commits: 2 } }), row("p2")]).excessClaims, 0);
});

test("two rows that both claim the label's commits fail", () => {
  assert.equal(check([row("p1", { landing: { commits: 2 } }), row("p2", { landing: { commits: 2 } })]).excessClaims, 1);
});

test("sessions and orchestration counts are summed across rows too", () => {
  assert.equal(check([row("p1", { sessions: 2 }), row("p2", { sessions: 2 })]).excessClaims, 1);
  const orch = { dispatchCommands: 1, delegation: 1, tools: { codex: 1 } };
  assert.equal(check([row("p1", { metrics: { orchestration: orch } }), row("p2", { metrics: { orchestration: orch } })]).excessClaims, 3);
});

test("one row keeps the old per-row check", () => {
  assert.equal(check([row("p1", { sessions: 3, landing: { commits: 2 } })]).excessClaims, 0);
  assert.equal(check([row("p1", { sessions: 4 })]).excessClaims, 1);
});

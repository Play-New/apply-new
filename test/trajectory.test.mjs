import { test } from "node:test";
import assert from "node:assert/strict";
import { fixedWindow } from "../src/window.mjs";
import { buildTrajectory } from "../src/trajectory.mjs";

// Build a synthetic "parsed" object the way claude-code.mjs would emit it.
function session(sid, ts, msgs = []) {
  return {
    sessionId: sid,
    firstTs: ts[0],
    lastTs: ts.at(-1),
    chain: ts.map((t, i) => ({ uuid: `${sid}-${i}`, parentUuid: i === 0 ? null : `${sid}-${i - 1}`, ts: t })),
    messages: msgs,
  };
}
function user(text, ts) {
  return { role: "user", ts, textRedacted: text, toolUses: [], toolResults: [], usage: null };
}
function assistant(ts, tools = []) {
  return { role: "assistant", ts, textRedacted: "", toolUses: tools.map((n, i) => ({ id: `t${i}`, name: n, path: "", cmd: "", q: "" })), toolResults: [], usage: null };
}

const WINDOW = fixedWindow(Date.parse("2026-05-11T00:00:00Z"));
const LONG_PROMPT = "Explore the codebase thoroughly. Read the API routes, the data model, the migrations. Identify any inconsistencies, dead code, missing validation. Produce a numbered checklist of fixes with file paths and line numbers, then propose an execution plan that splits into parallel sub-tasks.";

// Days after 2026-04-13: the window midpoint is 2026-04-27T00:00Z, so days
// 1..13 land in the early half and days 15..27 in the late half.
function overHalf(prefix, count, firstDay, lastDay, text, tools) {
  const out = [];
  const span = lastDay - firstDay;
  for (let i = 0; i < count; i++) {
    const day = firstDay + Math.floor((i * span) / Math.max(count - 1, 1));
    const ts = new Date(Date.UTC(2026, 3, 13 + day, 10, 0, 0)).toISOString();
    out.push(session(`${prefix}${i}`, [ts], [user(text, ts), assistant(ts, tools)]));
  }
  return out;
}

test("shifts detect a real change in prompt length and delegation", () => {
  const parsed = {
    window: WINDOW,
    sessions: [
      // EARLY half: short prompts, no Task delegation.
      ...overHalf("e", 15, 1, 13, "ok fix this", ["Edit"]),
      // LATE half: longer structured prompts, Task delegation.
      ...overHalf("l", 15, 15, 27, LONG_PROMPT, ["Task", "Read"]),
    ],
  };
  const t = buildTrajectory(parsed);
  assert.equal(t.shifts.available, true);
  const median = t.shifts.deltas.find((d) => d.metric === "median prompt words");
  const delegation = t.shifts.deltas.find((d) => d.metric === "delegation rate");
  assert.ok(median.late > median.early, "late half has longer prompts");
  assert.equal(median.dir, "up");
  assert.equal(delegation.dir, "up");
});

test("a split is reported only when each half clears the session floor", () => {
  const t = buildTrajectory({
    window: WINDOW,
    sessions: [
      ...overHalf("e", 4, 1, 13, "ok fix this", ["Edit"]),
      ...overHalf("l", 158, 15, 27, LONG_PROMPT, ["Task"]),
    ],
  });
  assert.equal(t.shifts.available, false, "4:158 split must not report direction");
  assert.equal(t.shifts.deltas, undefined);
  assert.equal(t.shifts.early.sessions, 4);
  assert.equal(t.shifts.late.sessions, 158);
  assert.match(t.shifts.reason, /early half/);
});

test("a thin late half is refused the same way as a thin early half", () => {
  const t = buildTrajectory({
    window: WINDOW,
    sessions: [
      ...overHalf("e", 158, 1, 13, "ok fix this", ["Edit"]),
      ...overHalf("l", 4, 15, 27, LONG_PROMPT, ["Task"]),
    ],
  });
  assert.equal(t.shifts.available, false);
  assert.equal(t.shifts.deltas, undefined);
  assert.equal(t.shifts.early.sessions, 158);
  assert.equal(t.shifts.late.sessions, 4);
  assert.match(t.shifts.reason, /late half/);
});

test("fewer than four sessions keeps the original empty shape", () => {
  const t = buildTrajectory({
    window: WINDOW,
    sessions: overHalf("e", 3, 1, 13, "ok fix this", ["Edit"]),
  });
  assert.deepEqual(t.shifts, { available: false });
});

test("system-injected compaction prompts are excluded from prompt-length metrics", () => {
  const longSummary = "Your task is to create a detailed summary of the conversation so far " + "words ".repeat(500);
  const early = overHalf("e", 15, 1, 13, "fix it", ["Edit"]);
  early[0] = session("e-summary", ["2026-04-14T10:00:00Z"], [user(longSummary, "2026-04-14T10:00:00Z")]);
  const parsed = {
    window: WINDOW,
    sessions: [...early, ...overHalf("l", 15, 15, 27, "explore the codebase", ["Read"])],
  };
  const t = buildTrajectory(parsed);
  // If the compaction prompt had leaked in, "early median" would be hundreds.
  const median = t.shifts.deltas.find((d) => d.metric === "median prompt words");
  assert.ok(median.early == null || median.early < 50, `compaction prompt leaked: early=${median.early}`);
});

test("vocabulary candidates surface words that appear only in the late half", () => {
  const parsed = {
    window: fixedWindow(Date.parse("2026-05-11T00:00:00Z")),
    sessions: [
      session("e", ["2026-04-14T10:00:00Z"], [user("simple change here please", "2026-04-14T10:00:00Z")]),
      session("e2", ["2026-04-16T10:00:00Z"], [user("simple change again here", "2026-04-16T10:00:00Z")]),
      session("l1", ["2026-05-01T10:00:00Z"], [user("apply enrichment pipeline", "2026-05-01T10:00:00Z")]),
      session("l2", ["2026-05-05T10:00:00Z"], [user("enrichment layer should run", "2026-05-05T10:00:00Z")]),
      session("l3", ["2026-05-10T10:00:00Z"], [user("the enrichment phase here", "2026-05-10T10:00:00Z")]),
    ],
  };
  const t = buildTrajectory(parsed);
  assert.ok(t.vocabularyCandidates.includes("enrichment"), `vocabularyCandidates missing 'enrichment': ${t.vocabularyCandidates.join(", ")}`);
  // 'simple' is early and should NOT be in the late-vocab.
  assert.ok(!t.vocabularyCandidates.includes("simple"));
});

test("topics cluster web queries into themes per quarter", () => {
  const sess = (sid, ts, q) =>
    session(sid, [ts], [
      { role: "assistant", ts, textRedacted: "", usage: null, toolResults: [],
        toolUses: [{ id: "t", name: "WebSearch", path: "", cmd: "", q }] },
    ]);
  const parsed = {
    sessions: [
      sess("a", "2026-01-15T10:00:00Z", "Anthropic Agent SDK subagents composition"),
      sess("b", "2026-02-15T10:00:00Z", "Swiss typographic style design grid"),
      sess("c", "2026-04-15T10:00:00Z", "Supabase postgres schema migration drizzle index"),
    ],
  };
  const t = buildTrajectory(parsed);
  const q1 = t.topics.find((q) => q.quarter === "2026-Q1");
  const q2 = t.topics.find((q) => q.quarter === "2026-Q2");
  assert.ok(q1.themes.some((th) => th.name === "agent architecture"));
  assert.ok(q1.themes.some((th) => th.name === "design & UI"));
  assert.ok(q2.themes.some((th) => th.name === "data & schema"));
});

// --- the raw-candidates fallback (defect-to-test) ----------------------------
// The fallback `vocabulary_adopted ?? vocabularyCandidates` shipped unfiltered
// late-half words — which can include client and product names — into
// candidate.json whenever the narrative omitted vocabulary_adopted. Vocabulary
// is ONLY the narrative's filtered pick now; raw candidates never serialize.
import { assembleProfile } from "../src/profile.mjs";

const vocabArgs = (narrative) => ({
  contact: { name: "X", email: "x@y.z", city: "C", status: "freelance" },
  projects: [{ repo: "app", selected: true, type: ["feature-work"], from: "2026-05", to: "2026-05", sessions: 3, userMessages: 9, tech: [], landing: {}, researchToMutation: null, delegation: 0, topAreas: {} }],
  narrative,
  fingerprint: { totals: {} },
  forensics: { score: 100 },
  manifestHash: "h",
  trajectory: { shifts: null, topics: [], vocabularyCandidates: ["acme-corp", "clientname"] },
});

test("raw vocabularyCandidates never reach candidate.json when the narrative omits its pick", () => {
  const p = assembleProfile(vocabArgs({ summary: "works on things" }));
  assert.deepEqual(p.trajectory.newVocabulary, []);
  assert.ok(!JSON.stringify(p).includes("acme-corp"), "raw candidate words must not serialize");
});

test("the narrative's filtered vocabulary pick passes through unchanged", () => {
  const p = assembleProfile(vocabArgs({ summary: "x", trajectory: { vocabulary_adopted: ["idempotency", "rls"] } }));
  assert.deepEqual(p.trajectory.newVocabulary, ["idempotency", "rls"]);
});

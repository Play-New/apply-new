// The authenticity screen must not emit a positive score when there is no
// full-capture source to screen. computeForensics filters to FULL_CAPTURE_SOURCES
// up front (claude-code); if that slice is empty (an opencode-only bundle, or a
// sparse ~/.claude alongside opencode) every session-based check passes
// vacuously on the empty set. Returning 100 there would assert a clean tamper
// screen over ZERO verified sessions — a forgery-shaped structural session would
// "pass". The screen must be UNSCORED (null) instead, like the groundedness gate.

import { test } from "node:test";
import assert from "node:assert/strict";
import { computeForensics } from "../src/forensics.mjs";
import { assembleProfile, renderMarkdown, summarizeSources } from "../src/profile.mjs";
import { buildPayload } from "../src/submit.mjs";

const claudeSession = () => ({
  source: "claude-code",
  chain: [
    { uuid: "u1", parentUuid: null, ts: "2026-05-01T10:00:00.000Z" },
    { uuid: "u2", parentUuid: "u1", ts: "2026-05-01T10:00:01.000Z" },
  ],
  messages: [
    { role: "assistant", model: "claude", messageId: "msg_1", requestId: "req_1",
      usage: { cacheRead: 0, cacheCreate: 10 }, toolUses: [{ id: "t1" }],
      toolResults: [{ forId: "t1" }] },
  ],
});

// A deliberately forgery-shaped opencode session: impossible token accounting
// (cache read with zero cache write) and an unmatched tool_use. If these were
// screened they would FLAG; because opencode is structural, they must not be.
const forgedOpencodeSession = () => ({
  source: "opencode",
  chain: [{ uuid: "m1", parentUuid: null, ts: "2026-05-01T10:00:00.000Z" }],
  messages: [
    { role: "assistant", model: "qwen", messageId: "m1", requestId: null,
      usage: { cacheRead: 999, cacheCreate: 0 }, toolUses: [{ id: "x1" }],
      toolResults: [] },
  ],
});

test("no full-capture source => authenticity score is null, not a vacuous 100", () => {
  const f = computeForensics({ files: [], sessions: [forgedOpencodeSession()] });
  assert.equal(f.score, null, `expected null (unscored), got ${f.score} — forgery-shaped structural session scored a pass`);
});

test("a full-capture session still scores normally (null path does not over-fire)", () => {
  const f = computeForensics({ files: [], sessions: [claudeSession()] });
  assert.equal(typeof f.score, "number", `expected a numeric score, got ${f.score}`);
  assert.ok(f.score >= 0 && f.score <= 100);
});

test("a claude+opencode mix still scores (>=1 full-capture session present)", () => {
  const f = computeForensics({ files: [], sessions: [claudeSession(), forgedOpencodeSession()] });
  assert.equal(typeof f.score, "number");
});

test("profile renders 'n/a' (not 'null/100') and discloses the reason when unscored", () => {
  const forensics = computeForensics({ files: [], sessions: [forgedOpencodeSession()] });
  const profile = assembleProfile({
    contact: { name: "X" },
    projects: [],
    narrative: null,
    fingerprint: { manifest: { bundleHash: "abc" } },
    forensics,
    manifestHash: "abc",
    sources: [{ source: "opencode", captureLevel: "structural", sessions: 1, backend: "json" }],
  });
  assert.equal(profile.authenticity.score, null);
  assert.match(profile.authenticity.note, /no full-capture source/i);
  const md = renderMarkdown(profile);
  assert.match(md, /Log consistency screen: n\/a/);
  assert.ok(!md.includes("null/100"), "must not render null/100");
});

function profileFor(sessions, malformed = 0) {
  const parsed = { sessions, files: [{ malformed }] };
  return assembleProfile({
    contact: { email: "sample@example.invalid" }, projects: [],
    forensics: computeForensics(parsed), sources: summarizeSources(parsed),
  });
}

test("Markdown groups checks by source coverage and excludes structural sessions", () => {
  const p = profileFor([claudeSession(), forgedOpencodeSession()]);
  const md = renderMarkdown(JSON.parse(JSON.stringify(p)));
  assert.match(md, /All sources.*malformed log records/);
  assert.match(md, /Full-capture sessions only.*missing parent messages.*replies dated before their parent.*future timestamps.*unexpected ID prefixes.*cache reads without writes.*tool calls without results/);
  assert.match(md, /No anomalies flagged/);
  assert.doesNotMatch(md, /100\/100|\(flagged\)/);
});

test("Markdown identifies the single anomaly behind a score of 75", () => {
  const session = claudeSession();
  session.chain[1].parentUuid = "absent";
  const p = profileFor([session]);
  assert.equal(p.authenticity.score, 75);
  const md = renderMarkdown(p);
  assert.match(md, /missing parent messages \(flagged\)/);
  assert.equal(md.match(/\(flagged\)/g).length, 1);
  assert.doesNotMatch(md, /75\/100|No anomalies flagged/);
});

test("Markdown marks every flagged check without exposing log identifiers", () => {
  const session = { ...forgedOpencodeSession(), source: "claude-code" };
  session.chain.push(
    { uuid: "early", parentUuid: "m1", ts: "2020-01-01T00:00:00Z" },
    { uuid: "late", parentUuid: "private-marker", ts: "2099-01-01T00:00:00Z" },
  );
  const md = renderMarkdown(profileFor([session], 1));
  assert.equal(md.match(/\(flagged\)/g)?.length, 7);
  assert.doesNotMatch(md, /private-marker|0\/100/);
});

test("structural logs still report malformed records without claiming session checks", () => {
  const p = profileFor([forgedOpencodeSession()], 1);
  const md = renderMarkdown(p);
  assert.match(md, /All sources.*malformed log records \(flagged\)/);
  assert.match(md, /no full-capture sessions/i);
  assert.doesNotMatch(md, /tool calls without results|No anomalies flagged/);
  assert.deepEqual(p.authenticity.checks, [{ id: "malformed_lines", status: "flag" }]);
});

test("older profiles show neither a grade nor invented check results", () => {
  const p = assembleProfile({ projects: [], forensics: { score: 75 } });
  assert.match(renderMarkdown(p), /Check details unavailable/);
  assert.doesNotMatch(renderMarkdown(p), /75\/100|No anomalies flagged/);
});

test("the profile keeps only fixed check codes and statuses", () => {
  const p = profileFor([claudeSession()]);
  const expected = computeForensics({ sessions: [claudeSession()], files: [] }).checks
    .map(({ id, status }) => ({ id, status }));
  assert.deepEqual(p.authenticity.checks, expected);
});

test("the payload drops extra check fields and unknown codes and statuses", () => {
  const p = profileFor([claudeSession()]);
  p.authenticity.checks = [
    { id: "malformed_lines", status: "pass", detail: "private-marker" },
    { id: "private-marker", status: "flag" },
    { id: "ts_future", status: "private-marker" },
  ];
  assert.deepEqual(buildPayload(p).authenticity, {
    ...p.authenticity, checks: [{ id: "malformed_lines", status: "pass" }],
  });
});

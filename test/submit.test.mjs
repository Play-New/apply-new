// Defect-to-test: stripRepoLabels ran invisibly inside submitProfile right
// before the POST — a candidate under NDA had no way to see the exact bytes
// leaving the machine, and the pre-submit preview never mentioned the strip.
// buildPayload is the one pure step both the POST and `submit --dry-run`
// share: what the candidate inspects IS what is sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPayload } from "../src/submit.mjs";

const profile = () => ({
  schema: "playnew-profile/v1",
  contact: { name: "X", email: "x@y.z", city: "C", status: "freelance" },
  volume: { products: 2, sessions: 8, instructions: 30 },
  projects: [{ id: "p1", repoLabel: "acme-storefront", sessions: 5, landing: {} }],
  otherProjects: [{ repoLabel: "acme-experiments", sessions: 3 }],
});

test("buildPayload strips repoLabel from representative AND inventory projects", () => {
  const payload = buildPayload(profile());
  assert.ok(!("repoLabel" in payload.projects[0]));
  assert.ok(!("repoLabel" in payload.otherProjects[0]));
  assert.ok(!JSON.stringify(payload).includes("repoLabel"));
});

test("buildPayload does not mutate its input", () => {
  const input = profile();
  buildPayload(input);
  assert.equal(input.projects[0].repoLabel, "acme-storefront");
  assert.equal(input.otherProjects[0].repoLabel, "acme-experiments");
});

test("buildPayload validates schema and contact email with the original messages", () => {
  assert.throws(() => buildPayload({ ...profile(), schema: "wrong/v0" }), /expected schema playnew-profile\/v1/);
  const noEmail = profile();
  noEmail.contact = { name: "X" };
  assert.throws(() => buildPayload(noEmail), /missing contact\.email/);
});

test("everything except repoLabel survives byte-identical", () => {
  const input = profile();
  const payload = buildPayload(input);
  const expected = JSON.parse(JSON.stringify(input));
  delete expected.projects[0].repoLabel;
  delete expected.otherProjects[0].repoLabel;
  assert.deepEqual(payload, expected);
});

// What leaves is built field by field: an extra field added to candidate.json
// by hand or by the model stays on the machine, and so does a file's local path.
import { mkdtempSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readAttachment, endpointFor, submitProfile } from "../src/submit.mjs";

test("unknown fields at any level never leave", () => {
  const input = profile();
  input.secretNote = "client: ACME";
  input.contact.phone = "+39 333";
  input.domains = [{ label: "fintech", products: 1, sessions: 5, client: "ACME" }];
  input.projects[0].privateNotes = "ACME billing";
  input.otherProjects[0].path = "/Users/x/acme";
  const out = JSON.stringify(buildPayload(input));
  assert.doesNotMatch(out, /ACME|acme|\+39/);
});

test("a file artifact leaves as its name, never its local path", () => {
  const input = profile();
  input.projects[0].artifact = { type: "file", path: "/Users/x/Clients/acme/shot.png", label: "screenshot" };
  assert.deepEqual(buildPayload(input).projects[0].artifact, { type: "file", name: "shot.png", label: "screenshot" });
});

test("an attachment is sent only if it is a regular, visible file under the cap", () => {
  const d = mkdtempSync(join(tmpdir(), "attach-"));
  try {
    writeFileSync(join(d, ".env"), "KEY=sk-live");
    writeFileSync(join(d, "shot.png"), "png");
    assert.match(readAttachment(join(d, ".env")).error, /hidden/);
    assert.equal(readAttachment(join(d, "shot.png")).bytes.toString(), "png");
    assert.match(readAttachment(d).error, /regular/);
    let linked = true;
    try { symlinkSync(join(d, ".env"), join(d, "notes.txt")); } catch { linked = false; }
    if (linked) assert.match(readAttachment(join(d, "notes.txt")).error, /hidden/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("a remote endpoint must use https; localhost may use http", () => {
  assert.throws(() => endpointFor("http://intake.example.com/api"), /https/);
  assert.equal(endpointFor("http://localhost:3000/api").hostname, "localhost");
  assert.equal(endpointFor("https://intake.example.com/api").protocol, "https:");
});

test("submitProfile sends the object it is given, with a deadline", async () => {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), init, body: JSON.parse(await init.body.get("profile").text()) });
    return new Response(JSON.stringify({ id: "a1" }), { status: 200 });
  };
  try {
    const res = await submitProfile(profile(), { endpoint: "https://intake.example.com/api" });
    assert.equal(res.id, "a1");
    assert.ok(seen[0].init.signal instanceof AbortSignal);
    assert.equal(seen[0].body.volume.sessions, 8);
  } finally {
    globalThis.fetch = real;
  }
});

// The intake moved with the dashboard; the old host answers 401 to every
// candidate, so a stale default silently loses submissions.
test("the default intake is the dashboard's /api/apply", () => {
  const saved = process.env.PLAYNEW_INTAKE_URL;
  delete process.env.PLAYNEW_INTAKE_URL;
  try {
    assert.equal(endpointFor().href, "https://dashboard.playnew.com/api/apply");
  } finally {
    if (saved !== undefined) process.env.PLAYNEW_INTAKE_URL = saved;
  }
});

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

// The redactor reads the account once, at module load.
mock.method(os, "userInfo", () => ({ username: "orbit" }));
mock.method(os, "homedir", () => "/Users/orbit");
const { redactText } = await import("../src/redact.mjs");
mock.restoreAll();
const { buildDigest, productFacts, resolveProduct } = await import("../src/digest.mjs");
const { assembleProfile } = await import("../src/profile.mjs");
const { narrativeInputFor } = await import("../src/profile-llm.mjs");
const { buildPayload } = await import("../src/submit.mjs");

test("a repository named after the account keeps its local label, also from another machine", () => {
  const dir = mkdtempSync(join(import.meta.dirname, ".tmp-label-"));
  try {
    const repo = join(dir, "Users", "orbit", "Projects", "orbit-core");
    const cwdRaw = join(repo, "web");
    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(cwdRaw);
    const cwdRedacted = redactText(cwdRaw).replace(/\\/g, "/");
    const textRedacted = redactText("Ask orbit to check /Users/orbit/Projects/orbit-core");
    const messages = [{ role: "user", ts: "2026-05-01T10:00:00Z", textRedacted, toolUses: [] }];
    const { projects } = buildDigest({ sessions: [{ cwdRaw, cwdRedacted, messages }] });
    const profile = assembleProfile({ projects: [{ ...projects[0], selected: true }], contact: { email: "toy@example.invalid" } });
    assert.equal(projects[0].repo, "orbit-core");
    assert.equal(profile.projects[0].repoLabel, "orbit-core");
    assert.match(cwdRedacted, /\/Users\/⟨user⟩\/Projects\/⟨user⟩-core\/web$/);
    assert.deepEqual(projects[0].promptSamples, ["Ask ⟨user⟩ to check /Users/⟨user⟩/Projects/⟨user⟩-core"]);
    assert.equal(productFacts(cwdRaw, cwdRedacted).label, "orbit-core");
    const input = narrativeInputFor(projects, [], { allProjects: projects });
    assert.equal(input.projects[0].repoLabel, "⟨user⟩-core");
    assert.doesNotMatch(JSON.stringify(input), /orbit/i);
    assert.doesNotMatch(JSON.stringify(buildPayload(profile)), /orbit|repoLabel/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing checkout keeps the folder label and matches edits on the redacted path", () => {
  const cwdRaw = "C:\\Users\\orbit\\Projects\\orbit-core\\web";
  const cwdRedacted = redactText(cwdRaw).replace(/\\/g, "/");
  const toolUses = [{ name: "Edit", path: `${cwdRedacted}/page.ts` }];
  const messages = [{ role: "assistant", ts: "2026-05-01T10:00:00Z", toolUses }];
  const [project] = buildDigest({ sessions: [{ cwdRaw, cwdRedacted, messages }] }).projects;
  assert.equal(project.repo, "orbit-core");
  assert.deepEqual(project.topAreas, { "page.ts": 1 });
  assert.equal(resolveProduct("", cwdRedacted).label, "⟨user⟩-core");
  assert.doesNotMatch(resolveProduct("/Users/orbit", "/Users/⟨user⟩").label, /orbit/i);
});

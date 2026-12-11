// The narrative input carries local repository text (README, commits, doctrine
// lines). Whatever its source, a secret or an email never reaches it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { narrativeInputFor } from "../src/profile-llm.mjs";

test("every string of the narrative input is redacted", () => {
  const selected = [{ repo: "acme", type: "web", from: "2026-01", to: "2026-02", sessions: 3, topAreas: {}, tech: [], landing: {}, learningTopics: [], promptSamples: [] }];
  const enrichments = [{
    pkgDescription: "contact ops@acme-corp.com",
    doc: "Setup: export API_KEY=sk-live-0123456789abcdefghijkl and run",
    commits: ["rotate token ghp_0123456789abcdefghijABCDEFGHIJ0123"],
    principlesDiff: [{ added: "never commit AKIAABCDEFGHIJKLMNOP", when: "2026-01" }],
    deps: [],
  }];
  const out = JSON.stringify(narrativeInputFor(selected, enrichments, { allProjects: selected }));
  assert.doesNotMatch(out, /ops@acme-corp\.com|sk-live-0123|ghp_0123|AKIAABCDEFGHIJKLMNOP/);
});

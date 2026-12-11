// Play New reads how a person uses coding agents, not what they built: no
// project text reaches the narrative model, whatever the repository holds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { narrativeInputFor } from "../src/profile-llm.mjs";

test("the narrative input carries usage signals, never project content", () => {
  const p = { repo: "acme", type: ["product-build"], from: "2026-01", to: "2026-02", sessions: 3, topAreas: { "src/billing": 4 }, tech: ["Next.js"], landing: { commits: 2 }, learningTopics: ["stripe webhooks retry"], promptSamples: ["plan first, then implement the retry"] };
  const enrichments = [{ pkgDescription: "Acme billing portal", doc: "Acme internal README", commits: ["fix invoice rounding for client X"], deps: ["stripe"], principlesDiff: [{ added: "never call the Acme API directly", when: "2026-01" }] }];
  const trajectory = { shifts: { available: false }, topics: [{ quarter: "2026Q1", topics: ["stripe"] }], vocabularyCandidates: ["invoice"] };
  const input = narrativeInputFor([p], enrichments, { allProjects: [p], trajectory, compactionSummaries: [{ text: "We fixed Acme's invoices" }] });
  const out = JSON.stringify(input);
  assert.doesNotMatch(out, /Acme billing portal|Acme internal README|invoice rounding|stripe webhooks|never call the Acme API|We fixed Acme|src\/billing|"stripe"|"invoice"/);
  assert.match(out, /plan first, then implement the retry/);
  assert.equal(input.projects[0].sessions, 3);
});

import { renderMarkdown } from "../src/profile.mjs";
import { baseProfile } from "./factories.mjs";

test("profile.md opens with how they use coding agents, in four areas, before projects", () => {
  const p = baseProfile();
  p.agenticLiteracy = {
    uses: { subagentDelegations: 5, taskTrackingEvents: 1, builtinSlashInvocations: 2, customSkillsCommands: { distinct: 1, invocations: 3 }, publicMcp: { servers: 1, calls: 4 }, customMcp: { servers: 0, tools: 0, calls: 0 }, agentMessages: 2, skillInvocations: 6, backgroundTasks: 1, workflows: 0 },
    builds: { skillsAuthored: 1, commandsAuthored: 0, agentsAuthored: 0, hooksEdited: 0, projectMemoryFiles: 2 },
    designs: { plansFirst: 3, subtaskTracking: 4, clarifies: 1 },
  };
  p.aiRelationship = { directing: 60, coThinking: 40, mode: "director" };
  const md = renderMarkdown(p);
  const at = (h) => md.indexOf(h);
  for (const h of ["## How they use coding agents", "### Primitives", "### Customization", "### Orchestration", "### Prompting"]) assert.ok(at(h) > 0, h);
  assert.ok(at("### Prompting") < at("## Representative projects"));
  assert.ok(at("## How they use coding agents") < at("### Primitives"));
});

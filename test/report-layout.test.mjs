import { test } from "node:test";
import assert from "node:assert/strict";
import { computeAgenticLiteracy } from "../src/agentic-literacy.mjs";
import { renderMarkdown } from "../src/profile.mjs";
import { baseProfile } from "./factories.mjs";

function report() {
  const p = baseProfile();
  p.summary = "Builds reporting tools.";
  p.volume = { products: 2, sessions: 3, instructions: 8, machines: 2, sessionsRead: 4, unattributed: { total: 1, temporaryFolder: 1 } };
  p.sources = [{ source: "opencode", backend: "sqlite", captureLevel: "structural", sessions: 4,
    attributed: 3, unattributed: p.volume.unattributed, headless: 1 }];
  p.authenticity = { score: null, checks: [{ id: "malformed_lines", status: "flag" }] };
  p.agenticLiteracy = computeAgenticLiteracy({ sessions: [], headlessRuns: [{ folder: "private-folder" }] });
  p.agenticLiteracy.narrative = "Delegates reviews.";
  p.agenticLiteracy.uses.subagentDelegations = 1;
  p.connectedTools = {
    github: { opened: 9, merged: 6, reviewed: 5, commits: 17, agentCoauthored: 2 },
    cli: { gh: 1 }, mcp: { linear: { calls: 1, reads: 1, writes: 0 } }, customCalls: 1,
  };
  p.aiRelationship = { narrative: "Asks questions.", directing: 40, coThinking: 60, mode: "co-thinking" };
  Object.assign(p.projects[0], {
    repoLabel: "private-sparrow", type: ["feature-work", "orchestrated"], sessions: 1,
    did: "Added filters.", whyRepresentative: "A recurring task.", artifact: { label: "Sample export" },
    metrics: { orchestration: { dispatchCommands: 1, delegation: 1 } },
  });
  p.otherProjects = [{ repoLabel: "secret-finch", type: ["static-site", "testing"], sessions: 2, span: p.window }];
  p.domains = [{ label: "Analytics", products: 1, sessions: 1, note: "Reports" }];
  p.trajectory = { narrative: "Changed focus." };
  p.intensity = { narrative: "Works in bursts.", activeDays: 1, observedDays: 2, activeDaysRatio: 0.5,
    medianSessionsPerActiveDay: 4, medianSessionToolCalls: 1, longestStreak: 1, peakDayToolCalls: 4,
    cadence: "weekly", sessionShape: "short" };
  p.distribution = { narrative: "Moves between products.", products: 2, medianSessionsPerProduct: 1.5,
    meanSessionsPerProduct: 1.5, top3Share: 1, multiMonthProducts: 1, multiMonthShare: 0.5, shape: "portfolio" };
  p.cognitive.narrative = "Reads first.";
  p.stackAdopted = ["Python", "Zod", "Vercel", "ExampleKit"];
  return p;
}

function inOrder(md, ...parts) {
  let start = 0;
  for (const part of parts) {
    const at = md.indexOf(part, start);
    assert.ok(at >= 0, `Missing or out of order: ${part}`);
    start = at + part.length;
  }
}

test("the summary and narrative lead, with the method and full inventory last", () => {
  const p = report();
  for (const shareable of [false, true]) {
    const md = renderMarkdown(p, { shareable });
    inOrder(md, "# Agentic profile — X", "employed", "Product window", "Machines read: 2", p.summary,
      "## Key numbers", "## How they use coding agents", "Delegates reviews.", "### Orchestration",
      "### Primitives", "### Customization", "### Connected tools", "### Prompting", "Asks questions.", "40% directing",
      "## Representative projects", "### Project 1 · feature work, orchestrated\n", p.projects[0].domain,
      "1 session", "153", "1 agent dispatch", "Added filters.", "A recurring task.", "Sample export",
      "Other products", "static site", "## Trajectory", "Changed focus.", "## Practice intensity", "Works in bursts.",
      "Active days", "## Work distribution", "Moves between products.", "Sessions per product",
      "## Cognitive profile", "Reads first.", "research-first", "## Stack adopted", "Languages", "Python",
      "Frameworks and libraries", "Zod", "Infrastructure and tooling", "Vercel", "Other", "ExampleKit",
      "## How this was measured", "Overall,", "Log consistency", "lower bounds", "### Other projects (inventory)", "static-site · testing");
    assert.doesNotMatch(md, /undefined|null|private-folder/);
  }
});

test("key numbers use profile counts and omit optional GitHub rows together", () => {
  const p = report();
  const numbers = () => renderMarkdown(p).split("## Key numbers")[1]?.split("## How they use")[0].trim();
  const core = [
    "| Activity | Count |", "| --- | ---: |", "| Sessions attributed to products | 3 |", "| Products | 2 |",
    "| Instructions | 8 |", "| Sub-agent delegations | 1 |", "| Headless runs | 1 |",
  ];
  assert.equal(numbers(), [...core, "| GitHub PRs opened | 9 |", "| GitHub commits authored | 17 |"].join("\n"));
  delete p.connectedTools.github;
  assert.equal(numbers(), core.join("\n"));
});

test("tools and sources have separate tables and the session basis appears once in the appendix", () => {
  const md = renderMarkdown(report());
  inOrder(md, "### Connected tools", "| Source | Tool or activity | Count | Details |", "| --- |",
    "| GitHub | PRs opened | 9 |", "| GitHub | PRs reviewed | 5 |", "| GitHub | Commits authored | 17 |",
    "| CLI | gh | 1 call |", "| MCP | linear | 1 call | 1 read · 0 writes |", "| MCP | Custom servers | 1 call |",
    "## How this was measured", "| Source | Capture | Sessions read | Attributed | Unattributed | Headless set aside | Sub-agent set aside |",
    "| --- |", "| opencode (sqlite) | structural | 4 | 3 | 1 | 1 | — |", "all 4 sessions read",
    "A flagged check", "malformed log records (flagged)");
  assert.equal(md.match(/all 4 sessions read/g)?.length, 1);
});

test("singular counts use singular nouns, including dispatch and activity details", () => {
  const md = renderMarkdown(report());
  assert.doesNotMatch(md, /\b1 (sessions|products|calls|reads|folders|tool calls|consecutive days|agent dispatches|sub-agent delegations)\b/);
  for (const phrase of ["1 folder", "1 session", "1 agent dispatch", "1 sub-agent delegation", "1 tool call", "1 day"]) {
    assert.ok(md.includes(phrase), phrase);
  }
});

test("the shareable report keeps labels and notes but hides contact, folder and domain counts in both sections", () => {
  const p = report();
  const before = structuredClone(p);
  const local = renderMarkdown(p);
  const share = renderMarkdown(p, { shareable: true });
  inOrder(local, "x@y.io", "Milano", "private-sparrow", "**Analytics** · 1 product · 1 session — Reports",
    "## How this was measured", "secret-finch");
  assert.match(share, /\*\*Analytics\*\* — Reports/);
  assert.doesNotMatch(share, /private-sparrow|secret-finch|x@y\.io|Milano|Analytics\*\* ·/);
  assert.deepEqual(p, before);
});

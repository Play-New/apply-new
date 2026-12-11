// Research topics describe what the person looked up on the web. A grep of the
// codebase or an MCP tool's query is local, may name private identifiers, and
// never becomes a topic.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { buildDigest } from "../src/digest.mjs";
import { buildTrajectory } from "../src/trajectory.mjs";

const base = mkdtempSync(join(import.meta.dirname, ".tmp-topics-"));
test.after(() => rmSync(base, { recursive: true, force: true }));
const repo = join(base, "acme");
mkdirSync(join(repo, ".git"), { recursive: true });

const parsed = {
  sessions: [{
    source: "opencode",
    cwdRaw: repo,
    cwdRedacted: repo.replace(/\\/g, "/"),
    messages: [{
      role: "assistant",
      ts: "2026-05-01T10:00:00.000Z",
      textRedacted: "",
      toolUses: [
        { name: "Grep", path: "", cmd: "", q: "AcmeBillingSchemaAgent" },
        { name: "mcp__linear__list_issues", path: "", cmd: "", q: "Acme client security audit" },
        { name: "WebSearch", path: "", cmd: "", q: "react server components design" },
      ],
    }],
  }],
};

test("learning topics hold only web queries", () => {
  assert.deepEqual(buildDigest(parsed).projects[0].learningTopics, ["react server components design"]);
});

test("trajectory topics count only web queries", () => {
  const themes = JSON.stringify(buildTrajectory(parsed).topics);
  assert.doesNotMatch(themes, /agent architecture|security/);
  assert.match(themes, /design/);
});

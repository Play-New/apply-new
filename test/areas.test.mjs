// Code areas reach the narrative model. They describe the product's code, so
// they never carry an agent's own files (custom command and skill names are
// counts only), never a path outside the checkout, and one file is one area
// however the log spelled it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { buildDigest } from "../src/digest.mjs";

// buildDigest skips /tmp and /var/folders as ephemeral, so the fixture lives
// under test/, inside its own repository.
const base = mkdtempSync(join(import.meta.dirname, ".tmp-areas-"));
test.after(() => rmSync(base, { recursive: true, force: true }));
const home = join(base, "Users", "dee");
const repo = join(home, "Projects", "acme");
mkdirSync(join(repo, ".git"), { recursive: true });
mkdirSync(join(repo, "apps", "web"), { recursive: true });

const red = (p) => p.replace(home, "/Users/⟨user⟩").replace(/\\/g, "/");
const areas = (cwd, paths) =>
  Object.keys(buildDigest({
    sessions: [{
      source: "claude-code",
      cwdRaw: cwd,
      cwdRedacted: red(cwd),
      messages: [{ role: "assistant", ts: "2026-05-01T10:00:00.000Z", textRedacted: "", toolUses: paths.map((p) => ({ name: "Edit", path: p, cmd: "", q: "" })) }],
    }],
  }).projects[0].topAreas).sort();

test("an agent's own files are never code areas", () => {
  assert.deepEqual(areas(repo, [
    red(join(repo, ".claude", "commands", "ClientName.md")),
    red(join(repo, ".codex", "skills", "client-skill", "SKILL.md")),
    ".agents/skills/other-client/SKILL.md",
    red(join(repo, "skills", "plugin-skill", "SKILL.md")),
  ]), []);
});

test("a relative path that climbs out of the checkout is no code area", () => {
  assert.deepEqual(areas(repo, ["../outside/client/x.ts", red(join(repo, "..", "outside", "a.ts"))]), []);
});

test("from a subfolder, one file spelled relative and absolute is one area", () => {
  const cwd = join(repo, "apps", "web");
  assert.deepEqual(areas(cwd, ["thing.ts", red(join(cwd, "thing.ts"))]), ["web/thing.ts"]);
});

test("ordinary code paths still count", () => {
  assert.deepEqual(areas(repo, ["src/billing/invoice.ts"]), ["billing/invoice.ts"]);
});

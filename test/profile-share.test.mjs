import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assembleProfile, renderMarkdown } from "../src/profile.mjs";

const bin = fileURLToPath(new URL("../bin/apply-new.mjs", import.meta.url));
const narrative = {
  summary: "Reviewed changes to data pipelines.",
  domains: [{ label: "Data processing", products: 2, sessions: 2, note: "Batch imports" }],
  projects: [{ id: "p1", domain: "Validation", did: "Checked input formats.", why_representative: "Recurring work." }],
  cognitive: { narrative: "Read before editing." },
  agentic_literacy: { narrative: "Used file reads." },
  ai_relationship: { narrative: "Gave direct instructions." },
  intensity: { narrative: "Worked in short sessions." },
  distribution: { narrative: "Split work evenly." },
  trajectory: {
    narrative: "Focused on imports.", vocabulary_adopted: ["backfill"],
    principles_adopted: [{ when: "2025-03", text: "Validate inputs first." }],
  },
};

for (const command of ["generate", "finalize"]) {
  test(`${command} writes a shareable report and keeps local names in the review copy`, (t) => {
    const dir = mkdtempSync(fileURLToPath(new URL(".tmp-share-", import.meta.url)));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const logs = join(dir, "logs", "-mistwood");
    mkdirSync(logs, { recursive: true });
    for (const folder of ["amber-quill", "velvet-thorn"]) {
      const cwd = `Q:/mistwood/work/${folder}`;
      const row = { sessionId: folder, cwd, timestamp: "2025-03-01T10:00:00Z", entrypoint: "cli" };
      writeFileSync(join(logs, folder + ".jsonl"), [
        { ...row, type: "user", message: { role: "user", content: "Check the change." } },
        { ...row, type: "assistant", message: { role: "assistant", content: [
          { type: "tool_use", id: "ink", name: "Read", input: { file_path: cwd + "/moonleaf.py" } },
        ] } },
      ].map((line) => JSON.stringify(line)).join("\n") + "\n");
    }
    writeFileSync(join(dir, "story.json"), JSON.stringify(narrative));
    const run = (sub) => execFileSync(process.execPath, [
      "--import", "data:text/javascript,Date.now=()=>Date.parse('2025-03-02T00:00:00Z')", bin, sub, "--root", "logs", "--top", "1", "--narrative-file", "story.json",
      "--no-opencode", "--no-codex", "--no-pi", "--no-cursor", "--no-kimi", "--no-antigravity", "--no-gemini",
      "--name", "Quillix", "--email", "ink@example.invalid", "--city", "Thornvale", "--status", "looking",
    ], { cwd: dir, timeout: 15000, stdio: "pipe", env: { ...process.env, HOME: dir, USERPROFILE: dir, ANTHROPIC_API_KEY: "" } });
    if (command === "finalize") run("prepare");
    run(command);

    const read = (file) => readFileSync(join(dir, "out", file), "utf8");
    const local = read("profile.md");
    assert.match(local, /### Project 1 [^]*Validation[^]*_\(amber-quill\)_/);
    assert.match(local, /Other projects \(inventory\)[^]*velvet-thorn/);
    assert.match(local, /looking · ink@example\.invalid · Thornvale/);
    assert.match(local, /Data processing\*\* · 2 products · 2 sessions/);
    assert.equal(local, renderMarkdown(JSON.parse(read("candidate.json"))));

    const share = read("profile.share.md");
    assert.doesNotMatch(share, /amber-quill|velvet-thorn|moonleaf|mistwood|quiet-arch|Q:|\\|\.\.\/|example\.invalid|Thornvale/i);
    assert.match(share, /^# Agentic profile — Quillix\nlooking\n/);
    assert.ok(share.includes(narrative.summary));
    assert.match(share, /## Domains\n- \*\*Data processing\*\* — Batch imports\n/);
    assert.equal(share, local
      .replace(" · ink@example.invalid · Thornvale", "")
      .replace(" · 2 products · 2 sessions — Batch imports", " — Batch imports")
      .replace(" _(amber-quill)_", "")
      .replace(" _(velvet-thorn)_", ""));
    assert.match(share, /Sessions attributed to products \| 2 \|[^]*Products \| 2 \|[^]*Instructions \| 2 \|/);
    assert.match(share, /## Representative projects[^]*### Project 1 [^]*stack: Python/);
    assert.match(share, /### Other projects \(inventory\)[^]*1 session/);
    assert.match(share, /## Stack adopted[^]*\*\*Languages\*\* · Python/);
  });
}

test("sharing keeps the full stack and artifact label without exposing the file path or changing the profile", () => {
  const profile = assembleProfile({
    projects: [{
      selected: true, type: ["testing"], sessions: 1, userMessages: 1,
      landing: { commits: 0, reverts: 0, revertChurn: "n/d" }, tech: ["Next.js/React", "batch-validator"],
    }],
  });
  profile.projects[0].artifact = { type: "file", label: "Validation report", path: "Q:\\mistwood\\proof.png" };
  const before = structuredClone(profile);
  const share = renderMarkdown(profile, { shareable: true });
  assert.doesNotMatch(share, /mistwood|Q:|\\/);
  assert.match(share, /artifact: Validation report/);
  assert.match(share, /stack: Next\.js\/React, batch-validator\n/);
  assert.match(share, /## Stack adopted[^]*\*\*Frameworks and libraries\*\* · Next\.js\/React\n- \*\*Other\*\* · batch-validator\n/);
  assert.deepEqual(profile, before);
});

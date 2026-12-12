import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { mergeMachines, readExport } from "../src/machines.mjs";
import { assembleProfile, renderMarkdown } from "../src/profile.mjs";
import { buildPayload } from "../src/submit.mjs";

const bin = fileURLToPath(new URL("../bin/apply-new.mjs", import.meta.url));
const privateSetting = /hiddenFixture|quartz-lantern/;

function fixture(t) {
  const home = mkdtempSync(join(import.meta.dirname, ".tmp-retention-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const logs = join(home, ".claude", "projects", "-waxwing");
  mkdirSync(logs, { recursive: true });
  const row = { sessionId: "wing", cwd: "Q:/mistgrove/waxwing", timestamp: "2026-03-01T12:00:00Z" };
  writeFileSync(join(logs, "wing.jsonl"), JSON.stringify({
    ...row, type: "user", message: { role: "user", content: "Check the import." },
  }) + "\n");
  writeFileSync(join(home, "story.json"), JSON.stringify({
    summary: "Checked data.", cognitive: { narrative: "Reviewed the import." },
    projects: [{ id: "p1", domain: "Data", did: "Checked the import." }],
  }));
  function run(command, ...args) {
    const r = spawnSync(process.execPath, [
      "--import", "data:text/javascript,Date.now=()=>Date.parse('2026-03-02T00:00:00Z')", bin, command, ...args, "--no-opencode", "--no-codex", "--no-pi", "--no-cursor",
      "--no-kimi", "--no-antigravity", "--no-gemini", "--name", "Quillix",
      "--email", "wing@example.invalid", "--city", "Mistgrove", "--status", "looking",
    ], { cwd: home, timeout: 15000, env: { ...process.env, HOME: home, USERPROFILE: home, ANTHROPIC_API_KEY: "" } });
    assert.equal(r.status, 0, String(r.stderr));
    assert.doesNotMatch(String(r.stderr), privateSetting);
    if (command === "export") return readExport(Readable.from([r.stdout]));
    const output = String(r.stdout) + String(r.stderr);
    assert.doesNotMatch(output, privateSetting);
    return output;
  }
  return {
    run,
    settings: (text) => writeFileSync(join(home, ".claude", "settings.json"), text),
    read: (file) => readFileSync(join(home, "out", file), "utf8"),
  };
}

test("export keeps only numeric Claude retention and defaults to 30 for missing or invalid settings", async (t) => {
  const { run, settings } = fixture(t);
  for (const [text, days] of [
    [undefined, 30], ['{"hiddenFixture":"quartz-lantern"}', 30], ['{"hiddenFixture":', 30],
    ['{"cleanupPeriodDays":"90"}', 30], ['{"cleanupPeriodDays":0}', 0],
    ['{"cleanupPeriodDays":90,"hiddenFixture":"quartz-lantern"}', 90],
  ]) {
    if (text) settings(text);
    const bundle = await run("export");
    assert.equal(bundle.retentionDays, days);
    assert.doesNotMatch(JSON.stringify(bundle), privateSetting);
  }
});

test("prepare and generate without a narrative warn once by default and keep settings out of narrative input", (t) => {
  const { run, read } = fixture(t);
  for (const command of ["prepare", "generate"]) {
    const lines = run(command).split("\n").filter((line) => line.includes("cleanupPeriodDays"));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /Claude Code.*30 days.*cleanupPeriodDays.*settings\.json/);
    assert.doesNotMatch(read("narrative-input.json"), /retention|cleanupPeriodDays/i);
  }
});

for (const command of ["generate", "finalize"]) {
  test(`${command} shows short retention once in the appendix and omits it above 30 days`, (t) => {
    const { run, read, settings } = fixture(t);
    if (command === "finalize") run("prepare");
    settings('{"cleanupPeriodDays":7,"hiddenFixture":"quartz-lantern"}');
    const output = run(command, "--narrative-file", "story.json");
    assert.equal(output.match(/cleanupPeriodDays/g)?.length, 1);
    for (const file of ["profile.md", "profile.share.md"]) {
      assert.match(read(file), /## How this was measured[^]*Claude Code.*30 days.*cleanupPeriodDays/);
      assert.doesNotMatch(read(file), privateSetting);
    }
    const profile = JSON.parse(read("candidate.json"));
    assert.equal(profile.shortRetentionMachines, 1);
    assert.doesNotMatch(JSON.stringify(profile), privateSetting);
    assert.doesNotMatch(JSON.stringify(buildPayload(profile)), /retention|cleanupPeriodDays/i);
    settings('{"cleanupPeriodDays":31}');
    assert.doesNotMatch(run(command, "--narrative-file", "story.json"), /cleanupPeriodDays/);
    assert.equal(JSON.parse(read("candidate.json")).shortRetentionMachines, undefined);
  });
}

test("merge counts machines independently of synced sessions and reports only the aggregate", () => {
  const machine = (retentionDays) => ({ sessions: [{ sessionId: "synced-wing" }], retentionDays, host: "quartz-lantern" });
  const merged = mergeMachines(machine(30), [machine(90), machine(7)]);
  assert.equal(merged.shortRetentionMachines, 2);
  const profile = assembleProfile({ projects: [], machines: merged.machines, shortRetentionMachines: merged.shortRetentionMachines });
  const md = renderMarkdown(profile);
  assert.match(md, /## How this was measured[^]*Claude Code.*2 of 3 machines.*cleanupPeriodDays/);
  assert.doesNotMatch(md + JSON.stringify(profile), privateSetting);
});

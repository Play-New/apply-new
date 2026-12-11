// The profile is a report: the texts that instruct the narrative model ask
// for observed actions, never for a level or a judgment of the person.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const JUDGMENT = /\b(matur\w*|proficien\w*|seniority|skill level|how (good|skilled|experienced))\b/i;

for (const file of ["src/profile-llm.mjs", ".claude/commands/apply-new.md"]) {
  test(`${file} never asks the model to judge the person`, () => {
    const hit = read(file).match(JUDGMENT);
    assert.equal(hit, null, `found "${hit?.[0]}"`);
  });
}

// The narrative pairs with projects by id. The ids must be exactly those of
// the input it was written for, and that input's selection must still be the
// one finalize rebuilds; otherwise prose lands on the wrong project.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateNarrative, selectionDrift } from "../src/profile-llm.mjs";

const n = (ids) => ({
  summary: "s",
  cognitive: { narrative: "c" },
  projects: ids.map((id) => ({ id, domain: "d", did: "x" })),
});

test("ids must be exactly the input's, each once", () => {
  const expected = ["p1", "p2"];
  validateNarrative(n(["p2", "p1"]), "t", expected);
  assert.throws(() => validateNarrative(n(["p1"]), "t", expected), /p2 missing/);
  assert.throws(() => validateNarrative(n(["p1", "p1", "p2"]), "t", expected), /p1 repeated/);
  assert.throws(() => validateNarrative(n(["p1", "p2", "p3"]), "t", expected), /p3 unknown/);
});

test("a selection that changed since prepare is refused", () => {
  const saved = { projects: [{ id: "p1", repoLabel: "acme" }, { id: "p2", repoLabel: "blog" }] };
  assert.equal(selectionDrift(saved, { projects: [{ id: "p1", repoLabel: "acme" }, { id: "p2", repoLabel: "blog" }] }), null);
  assert.match(selectionDrift(saved, { projects: [{ id: "p1", repoLabel: "blog" }, { id: "p2", repoLabel: "acme" }] }), /p1/);
  assert.match(selectionDrift(saved, { projects: [{ id: "p1", repoLabel: "acme" }] }), /2.*1|count/);
  assert.match(selectionDrift(null, { projects: [] }), /prepare/);
});

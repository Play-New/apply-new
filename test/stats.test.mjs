// A median of an even sample is the mean of its middle pair, and a day's tool
// calls are the calls made that day, not every call of a session opened then.
import { test } from "node:test";
import assert from "node:assert/strict";
import { median } from "../src/stats.mjs";
import { computeDistribution } from "../src/distribution.mjs";
import { computeIntensity } from "../src/intensity.mjs";

test("median: odd, even and empty samples", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 9]), 5);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([1, 2]), 1.5);
  assert.equal(median([]), null);
});

test("distribution: two products with 1 and 9 sessions have a median of 5", () => {
  const d = computeDistribution([{ sessions: 1 }, { sessions: 9 }]);
  assert.equal(d.medianSessionsPerProduct, 5);
});

test("intensity: a session spanning two days puts each call on its own day", () => {
  const calls = (n) => Array.from({ length: n }, () => ({ name: "Edit" }));
  const msg = (ts, n) => ({ role: "assistant", ts, toolUses: calls(n) });
  const s = {
    firstTs: "2026-05-04T10:00:00.000Z", lastTs: "2026-05-05T10:00:00.000Z",
    messages: [msg("2026-05-04T10:00:00.000Z", 10), msg("2026-05-05T10:00:00.000Z", 10)],
  };
  assert.equal(computeIntensity({ sessions: [s] }, { tz: "UTC" }).peakDayToolCalls, 10);
});

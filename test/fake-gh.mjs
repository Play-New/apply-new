// Preloaded only in the fixture CLI process, including on Windows.
import child from "node:child_process";
import timers from "node:timers/promises";
import { syncBuiltinESMExports } from "node:module";
import { appendFileSync } from "node:fs";

globalThis.fetch = () => { throw new Error("Unexpected network request"); };
const record = (event) => appendFileSync("calls.jsonl", JSON.stringify(event) + "\n");
const answers = JSON.parse(process.env.FAKE_SEARCH);
child.execFileSync = () => ""; // Keep contact defaults independent of the local git config.
child.spawnSync = (command, args, options) => {
  record({ command, args, timeout: options.timeout });
  const reply = answers.shift();
  if (typeof reply === "string") return { status: 1, stderr: reply };
  if (typeof reply !== "number") return reply;
  return { status: 0, stdout: JSON.stringify({
    total_count: reply, incomplete_results: false,
    items: [{ repository: "phantom-orbit/phantom-fern", title: "phantom-title" }],
  }) };
};
let now = Date.UTC(2024, 0, 1 + Number(process.env.DAYS_LATER));
Date.now = () => now;
timers.setTimeout = async (ms) => {
  record({ delay: ms });
  now += ms;
};
syncBuiltinESMExports();

// The OpenCode JSON layout names folders after record ids. An id read from
// disk is used as a folder name only when it is one plain segment, so a "../"
// id cannot make the reader open files outside the storage tree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readOpencodeJson } from "../src/adapters/opencode.mjs";

test("a session id with ../ reads nothing outside the storage tree", () => {
  const base = mkdtempSync(join(tmpdir(), "oc-ids-"));
  const root = join(base, "storage");
  const w = (rel, obj) => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), JSON.stringify(obj));
  };
  try {
    // A message that lives outside storage/, reachable only through "../".
    mkdirSync(join(base, "outside"), { recursive: true });
    writeFileSync(join(base, "outside", "m.json"), JSON.stringify({ id: "mx", role: "user", time: { created: 1 } }));
    w("session/p/evil.json", { id: "../../outside", directory: "/x", time: { created: 1 } });
    w("session/p/good.json", { id: "ses_ok", directory: "/x", time: { created: 1 } });
    w("message/ses_ok/m.json", { id: "msg_1", role: "user", time: { created: 2 } });
    const parsed = readOpencodeJson(root);
    assert.deepEqual(parsed.sessions.map((s) => s.messages.length), [1]);
    assert.ok(!parsed.sessions.some((s) => s.messages.some((m) => m.uuid === "mx")));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a message id with ../ reads no parts outside the storage tree", () => {
  const base = mkdtempSync(join(tmpdir(), "oc-ids-"));
  const root = join(base, "storage");
  const w = (rel, obj) => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), JSON.stringify(obj));
  };
  try {
    mkdirSync(join(base, "outside"), { recursive: true });
    writeFileSync(join(base, "outside", "p.json"), JSON.stringify({ type: "text", text: "OUTSIDE SECRET" }));
    w("session/p/s.json", { id: "ses_ok", directory: "/x", time: { created: 1 } });
    w("message/ses_ok/m.json", { id: "../../outside", role: "user", time: { created: 2 } });
    const parsed = readOpencodeJson(root);
    assert.doesNotMatch(JSON.stringify(parsed.sessions), /OUTSIDE SECRET/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

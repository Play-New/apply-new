// Other machines the person works on are read over SSH: each machine reduces
// its own logs, and only redacted session records come back to be merged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { readClaudeCode } from "../src/adapters/claude-code.mjs";
import { buildDigest, productFacts, resolveProduct } from "../src/digest.mjs";
import { exportStream, readExport, mergeMachines, validTarget, remoteCommand, packTool, readMachine, readMachines, discoverMachines } from "../src/machines.mjs";
import { execFileSync } from "node:child_process";

const base = mkdtempSync(join(import.meta.dirname, ".tmp-machines-"));
test.after(() => rmSync(base, { recursive: true, force: true }));

function gitRepo(dir, origin) {
  mkdirSync(join(dir, ".git"), { recursive: true });
  if (origin) writeFileSync(join(dir, ".git", "config"), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${origin}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`);
}

function logs(dir, sessionId, cwd, prompt) {
  const d = join(dir, "-proj");
  mkdirSync(d, { recursive: true });
  const rec = (i, type, content) => ({
    type, sessionId, cwd, entrypoint: "cli", uuid: `${sessionId}-u${i}`, parentUuid: i ? `${sessionId}-u${i - 1}` : null,
    timestamp: `2026-05-01T10:00:0${i}.000Z`, message: { role: type, content },
  });
  writeFileSync(join(d, `${sessionId}.jsonl`), [
    rec(0, "user", prompt),
    rec(1, "assistant", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "git commit -m step" } }]),
    rec(2, "user", [{ type: "tool_result", tool_use_id: "t1", content: "ok" }]),
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");
  return readClaudeCode(dir);
}

async function roundTrip(parsed) {
  const pass = new PassThrough();
  const done = readExport(pass);
  await exportStream(parsed, pass);
  return done;
}

test("one repository is one product on every machine: identity is its origin, in any URL form", () => {
  const a = join(base, "id-a", "apply-new"), b = join(base, "id-b", "elsewhere");
  gitRepo(a, "git@github.com:Play-New/apply-new.git");
  gitRepo(b, "https://user:secret@github.com/play-new/apply-new");
  assert.equal(resolveProduct(a, a).id, resolveProduct(b, b).id);
  const c = join(base, "id-c", "apply-new");
  gitRepo(c, null);
  assert.equal(resolveProduct(c, c).id, `git:${c}`);
  assert.ok(!resolveProduct(b, b).id.includes("secret"), "credentials in an origin URL never become part of an id");
});

test("a repository known by its origin is still a repository, here or on another machine", async () => {
  const repo = join(base, "inrepo", "shop");
  gitRepo(repo, "git@github.com:acme/shop.git");
  const local = logs(join(base, "inrepo-logs"), "i1", repo, "add the coupon field to checkout");
  assert.equal(buildDigest(local).projects[0].inRepo, true);
  const remote = await roundTrip(logs(join(base, "inrepo-remote-logs"), "i2", repo, "add the coupon field to checkout"));
  const merged = mergeMachines(logs(join(base, "inrepo-empty"), "i3", join(base, "loose"), "look at these files here"), [remote]);
  const shop = buildDigest(merged).projects.find((p) => p.repo === "shop");
  assert.equal(shop.inRepo, true);
});

test("a machine's export carries what only its disk knows: product and declared stack", async () => {
  const repo = join(base, "remote-disk", "shop");
  gitRepo(repo, "git@github.com:acme/shop.git");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ dependencies: { next: "15", stripe: "1" } }));
  const parsed = logs(join(base, "remote-logs"), "r1", repo, "add the checkout page please");
  const got = await roundTrip(parsed);
  assert.equal(got.sessions.length, 1);
  assert.equal(got.sessions[0].messages[0].textRedacted, parsed.sessions[0].messages[0].textRedacted);
  const facts = got.products[repo];
  assert.equal(facts.id, "origin:github.com/acme/shop");
  assert.equal(facts.root, null, "a remote root is not a path on this disk");
  assert.ok(facts.depTech.includes("Next.js/React"));
  assert.deepEqual(facts, productFacts(repo, parsed.sessions[0].cwdRedacted));
  assert.equal(got.root, null, "the remote log root does not travel");
});

test("a session holding line or paragraph separators survives the export whole", async () => {
  const prompt = "split on \u2028 and \u2029 and \r but not here";
  const parsed = logs(join(base, "sep-logs"), "sep1", join(base, "sep"), prompt);
  const got = await roundTrip(parsed);
  assert.equal(got.sessions.length, 1);
  assert.equal(got.sessions[0].messages[0].textRedacted, parsed.sessions[0].messages[0].textRedacted);
});

test("merge: sessions tagged by machine, a session copied to two machines counted once, files kept apart", async () => {
  const repoL = join(base, "m-local", "shop"), repoR = join(base, "m-remote", "shop");
  gitRepo(repoL, "git@github.com:acme/shop.git");
  gitRepo(repoR, "https://github.com/acme/shop.git");
  writeFileSync(join(repoR, "package.json"), JSON.stringify({ dependencies: { stripe: "1" } }));
  const local = logs(join(base, "m-local-logs"), "l1", repoL, "fix the cart total rounding");
  const remote = await roundTrip(logs(join(base, "m-remote-logs"), "r1", repoR, "add the refund flow end to end"));
  const synced = await roundTrip(logs(join(base, "m-synced-logs"), "l1", repoL, "fix the cart total rounding"));

  const merged = mergeMachines(local, [remote, synced]);
  assert.equal(merged.machines, 3);
  assert.equal(merged.sessions.length, 2, "the synced copy of l1 is not counted twice");
  assert.equal(merged.sessions[1].machine, "m2");
  assert.equal(new Set(merged.files.map((f) => f.relPath)).size, merged.files.length);
  assert.equal(merged.files.length, 2, "an identical file synced to another machine is one file");

  const digest = buildDigest(merged);
  assert.equal(digest.projectCount, 1, "the same repository on two machines is one product");
  const [p] = digest.projects;
  assert.equal(p.sessions, 2);
  assert.equal(p.landing.commits, 2);
  assert.ok(p.tech.includes("Stripe"), "the remote machine's declared stack reaches the product");
});

test("merge with no other machine changes nothing but the machine count", () => {
  const local = logs(join(base, "solo-logs"), "s1", join(base, "solo"), "write the readme section");
  const merged = mergeMachines(local, []);
  assert.equal(merged.machines, 1);
  assert.deepEqual(buildDigest(merged), buildDigest(local));
});

test("only a plain SSH destination is accepted: no option, no shell text", () => {
  for (const ok of ["edgexpert-9902", "playnew@edgexpert-9902", "node2.tail1234.ts.net", "me@100.102.197.69"]) assert.ok(validTarget(ok), ok);
  for (const bad of ["-oProxyCommand=touch x", "a b", "me@host;rm -rf ~", "$(id)", "", "host:22", "@host", "me@", "a@b@c"]) assert.ok(!validTarget(bad), bad);
});

test("the remote command passes only known source switches and cleans up its folder", () => {
  const cmd = remoteCommand(["codex", "opencode-json"]);
  assert.match(cmd, /export --no-codex --opencode-json/);
  assert.match(cmd, /trap/);
  assert.throws(() => remoteCommand(["root /etc"]), /unknown source switch/);
});

test("the shipped tool is the CLI and its sources, nothing else", () => {
  const tar = packTool(join(import.meta.dirname, ".."));
  const names = [];
  for (let off = 0; off + 512 <= tar.length; ) {
    const name = tar.subarray(off, off + 100).toString("utf8").replace(/\0.*$/s, "");
    if (!name) break;
    names.push(name);
    const size = parseInt(tar.subarray(off + 124, off + 136).toString("utf8").replace(/\0.*$/s, "").trim(), 8);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  assert.ok(names.includes("bin/apply-new.mjs") && names.includes("package.json") && names.includes("src/machines.mjs"));
  assert.ok(names.every((n) => n === "package.json" || n.startsWith("bin/") || n.startsWith("src/")), names.join(","));
  assert.ok(!names.some((n) => n.startsWith("out/") || n.startsWith("test/")));
});

// A stand-in for ssh that runs the remote command on this machine, so the
// whole path (ship, unpack, export, clean up) is exercised without a network.
const posix = process.platform !== "win32";
test("read a machine end to end through ssh: only the export comes back, the folder is removed", { skip: !posix && "needs a POSIX shell" }, async () => {
  const home = join(base, "fake-home");
  const repo = join(home, "work", "shop");
  gitRepo(repo, "git@github.com:acme/shop.git");
  logs(join(home, ".claude", "projects"), "f1", repo, "add the invoice export to the admin");
  const tmp = join(base, "fake-tmp");
  mkdirSync(tmp, { recursive: true });
  const ssh = join(base, "fake-ssh.sh");
  writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\nHOME="${home}" TMPDIR="${tmp}" exec sh -c "$last"\n`);
  chmodSync(ssh, 0o755);

  const got = await readMachine("me@fake-host", { ssh, toolDir: join(import.meta.dirname, ".."), noSources: ["opencode", "codex", "pi", "cursor", "kimi", "antigravity", "gemini"] });
  assert.equal(got.sessions.length, 1);
  assert.equal(got.products[repo].id, "origin:github.com/acme/shop");
  assert.deepEqual(readdirSync(tmp), [], "the shipped copy is removed when the export ends");
});

test("an unreachable machine fails with its name and the ssh reason, after bounded retries", { skip: !posix && "needs a POSIX shell" }, async () => {
  const ssh = join(base, "down-ssh.sh");
  const calls = join(base, "down-calls");
  writeFileSync(ssh, `#!/bin/sh\necho x >> "${calls}"\necho "ssh: connect to host down port 22: Connection refused" >&2\nexit 255\n`);
  chmodSync(ssh, 0o755);
  await assert.rejects(
    readMachine("down", { ssh, toolDir: join(import.meta.dirname, ".."), attempts: 2, backoffMs: 1 }),
    /down: .*Connection refused/,
  );
  assert.equal(existsSync(calls) && readFileSync_(calls).trim().split("\n").length, 2);
});

test("a machine whose export breaks is not retried: the reason is not the network", { skip: !posix && "needs a POSIX shell" }, async () => {
  const ssh = join(base, "bad-ssh.sh");
  const calls = join(base, "bad-calls");
  writeFileSync(ssh, `#!/bin/sh\necho x >> "${calls}"\necho "node: command not found" >&2\nexit 127\n`);
  chmodSync(ssh, 0o755);
  await assert.rejects(readMachines(["bad"], { ssh, toolDir: join(import.meta.dirname, ".."), backoffMs: 1 }), /bad: .*node: command not found/);
  assert.equal(readFileSync_(calls).trim().split("\n").length, 1);
});

test("discovery lists online Tailscale computers and named ssh hosts, never a code host or a shell string", () => {
  const status = { Peer: {
    a: { HostName: "edgexpert-9902", OS: "linux", Online: true },
    b: { HostName: "Pixel 10 Pro", OS: "android", Online: true },
    c: { HostName: "omarchy", OS: "linux", Online: false },
    d: { HostName: "studio", OS: "macOS", Online: true },
  } };
  const cfg = join(base, "ssh-config");
  writeFileSync(cfg, "Host github.com\n  User git\nHost gpu-box\n  HostName 10.0.0.2\n  User root\nHost *.internal\nHost $(id)\n");
  const found = discoverMachines({ run: () => ({ status: 0, stdout: JSON.stringify(status) }), sshConfig: cfg });
  assert.deepEqual(found, [
    { name: "edgexpert-9902", user: null, via: "tailscale" },
    { name: "studio", user: null, via: "tailscale" },
    { name: "gpu-box", user: "root", via: "ssh config" },
  ]);
  assert.deepEqual(discoverMachines({ run: () => ({ status: 1, stdout: "" }), sshConfig: join(base, "none") }), []);
});

test("the machines command runs and exits cleanly", () => {
  const home = join(base, "cmd-home");
  mkdirSync(home, { recursive: true });
  const out = execFileSync(process.execPath, [join(import.meta.dirname, "..", "bin", "apply-new.mjs"), "machines"], {
    encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home, PATH: "" },
  });
  assert.match(out, /No other machine found|Machines this one can try to reach/);
});

import { readFileSync } from "node:fs";
function readFileSync_(p) { return readFileSync(p, "utf8"); }

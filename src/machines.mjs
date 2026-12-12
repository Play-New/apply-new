// Other machines the person works on, read over SSH. Each machine reduces its
// own logs: this copy of apply-new is shipped to a temporary folder there, runs
// `export`, and sends back redacted records, product facts and retention days. Raw logs never
// leave the machine that holds them, and the folder is removed when it ends.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip, createGunzip } from "node:zlib";
import { StringDecoder } from "node:string_decoder";
import { productFacts } from "./digest.mjs";
import { readLocal } from "./local-file.mjs";
import { redactText } from "./redact.mjs";

const FORMAT = "apply-new/machine/v2";
const DEFAULT_RETENTION_DAYS = 30;

export function claudeRetentionDays() {
  const dir = join(homedir(), ".claude");
  try {
    const days = JSON.parse(readLocal(dir, join(dir, "settings.json"), 1024 * 1024))?.cleanupPeriodDays;
    if (Number.isFinite(days) && days >= 0) return days;
  } catch {
    // A JSON parse error can quote unrelated settings.
  }
  return DEFAULT_RETENTION_DAYS;
}

// A destination the person names: [user@]host, nothing ssh could read as an
// option and nothing a shell could read as a command.
export function validTarget(t) {
  return typeof t === "string" && /^(?:[A-Za-z0-9._][A-Za-z0-9._-]*@)?[A-Za-z0-9][A-Za-z0-9.-]*$/.test(t);
}

const SWITCHES = new Set(["opencode", "codex", "pi", "cursor", "kimi", "antigravity", "gemini", "opencode-json"]);

// The command the other machine runs. Its source switches mirror this run's,
// so every machine reads the same sources; a root flag names a local path and
// is never passed. The temporary folder goes on any exit.
export function remoteCommand(switches = []) {
  for (const s of switches) if (!SWITCHES.has(s)) throw new Error(`unknown source switch: ${s}`);
  const flags = switches.map((s) => (s === "opencode-json" ? "--opencode-json" : `--no-${s}`)).join(" ");
  const script = [
    `d=$(mktemp -d) || exit 1`,
    `trap "rm -rf \\"$d\\"" EXIT`,
    `tar xf - -C "$d" || exit 1`,
    `PATH="$HOME/.local/bin:$HOME/.volta/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"`,
    `command -v node >/dev/null 2>&1 || { [ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1; }`,
    `node --max-old-space-size=16384 "$d/bin/apply-new.mjs" export ${flags}`.trimEnd(),
  ].join("; ");
  return `sh -c '${script}'`;
}

// The CLI and its sources as a tar archive, built here so no local tar is
// needed. Fixed mode and time: the same code gives the same bytes.
export function packTool(dir) {
  const files = ["package.json", "bin/apply-new.mjs", ...walk(dir, "src")];
  const blocks = [];
  for (const rel of files) {
    const body = readFileSync(join(dir, rel));
    blocks.push(tarHeader(rel, body.length), body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

function walk(dir, rel) {
  return readdirSync(join(dir, rel), { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((e) => (e.isDirectory() ? walk(dir, `${rel}/${e.name}`) : e.name.endsWith(".mjs") ? [`${rel}/${e.name}`] : []));
}

function tarHeader(name, size) {
  if (Buffer.byteLength(name) > 99) throw new Error(`path too long to ship: ${name}`);
  const h = Buffer.alloc(512);
  const put = (off, len, s) => h.write(s, off, len, "utf8");
  put(0, 100, name);
  put(100, 8, "0000644\0");
  put(108, 8, "0000000\0");
  put(116, 8, "0000000\0");
  put(124, 12, size.toString(8).padStart(11, "0") + "\0");
  put(136, 12, "00000000000\0");
  put(148, 8, "        ");
  put(156, 1, "0");
  put(257, 8, "ustar\u000000");
  let sum = 0;
  for (const b of h) sum += b;
  put(148, 8, sum.toString(8).padStart(6, "0") + "\0 ");
  return h;
}

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const folderKey = (s) => sha256(s.cwdRaw || s.cwdRedacted || "");

// Without an origin, Git identifies a repository by its main checkout path.
// An origin id stays as it is: it is the key that joins the same repository across machines.
function exportProduct(product) {
  const id = product.id.startsWith("git:") ? `git:${sha256(product.id)}` : product.id;
  return { ...product, id, label: redactText(product.label), checkout: redactText(product.checkout) };
}

function exportSession(session) {
  const { cwdRaw, ...s } = session;
  s.cwdKey = folderKey(session);
  if (s.files) s.files = s.files.map(sha256);
  // Some adapters keep a local model's path as its id in both places.
  const models = s.models?.map(redactText);
  if (models?.some((model, i) => model !== s.models[i])) {
    s.models = models;
    s.messages = s.messages.map((m) => m.model ? { ...m, model: redactText(m.model) } : m);
  }
  return s;
}

// Write this machine's parsed logs as gzipped lines: a header with everything
// but the sessions, then one session per line, so no side ever holds the
// whole export as one string. The log root is a path here and stays here.
export async function exportStream(parsed, out) {
  const products = {};
  const roots = new Map();
  for (const s of parsed.sessions) {
    const key = folderKey(s);
    if (!(key in products)) products[key] = exportProduct(productFacts(s.cwdRaw, s.cwdRedacted, roots));
  }
  const { sessions, root, files, headlessRuns, ...rest } = parsed;
  const meta = {
    ...rest, root: null,
    files: files?.map((f) => ({ ...f, relPath: sha256(f.relPath) })),
    headlessRuns: headlessRuns?.map((r) => r.product ? { ...r, product: exportProduct(r.product) } : r),
  };
  function* records() {
    yield JSON.stringify({ format: FORMAT, meta, products }) + "\n";
    for (const session of sessions) yield JSON.stringify({ s: exportSession(session) }) + "\n";
  }
  await pipeline(Readable.from(records()), createGzip(), out);
}

// Records are split on "\n" alone: JSON escapes it inside strings, but not
// U+2028 or U+2029, which readline would also take for line ends.
async function* lines(stream) {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  for await (const chunk of stream) {
    const parts = (rest + decoder.write(chunk)).split("\n");
    rest = parts.pop();
    yield* parts;
  }
  rest += decoder.end();
  if (rest) yield rest;
}

export async function readExport(stream) {
  let head = null;
  const sessions = [];
  for await (const line of lines(stream.pipe(createGunzip()))) {
    if (!line) continue;
    const rec = JSON.parse(line);
    if (!head) {
      if (rec.format !== FORMAT) throw new Error(`expected ${FORMAT}, got ${rec.format ?? "no format"}`);
      head = rec;
    } else sessions.push(rec.s);
  }
  if (!head) throw new Error("empty machine export");
  return { ...head.meta, sessions, products: head.products ?? {} };
}

const sessionKey = (s) => `${s.source || "claude-code"}:${s.sessionId ?? `${s.cwdRedacted}|${s.firstTs}`}`;
const runKey = (r) => r.sha256 ?? JSON.stringify([r.source, r.folder, r.from, r.to]);

// A path identifies a product only on its own machine. Origins and root commits can join machines.
function onMachine(product, tag) {
  if (!product || product.id.startsWith("origin:")) return product;
  return { ...product, id: `${product.id}\0${tag}` };
}

// This machine's logs plus each other machine's export. A session or headless
// run that a synced folder put on two machines counts once, and so does an
// identical log file; the rest stay apart, tagged m2, m3, ... in the order
// the machines were named.
export function mergeMachines(local, remotes) {
  const sessions = [...local.sessions];
  const seen = new Set(sessions.map(sessionKey));
  const files = [...(local.files ?? [])];
  const hashes = new Set(files.map((f) => f.sha256));
  const headlessRuns = [...(local.headlessRuns ?? [])];
  const runs = new Map(headlessRuns.map((run, i) => [runKey(run), i]));
  const headless = { ...(local.headless ?? {}) };
  const subagentIds = { ...(local.subagentIds ?? {}) };
  const redaction = { hits: local.redaction?.hits ?? 0, charsRemoved: local.redaction?.charsRemoved ?? 0 };
  const compactionSummaries = [...(local.compactionSummaries ?? [])];
  const backends = { ...(local.backends ?? {}) };
  remotes.forEach((r, i) => {
    const tag = `m${i + 2}`;
    for (const s of r.sessions) {
      const k = sessionKey(s);
      if (seen.has(k)) continue;
      seen.add(k);
      sessions.push({ ...s, machine: tag, product: onMachine(r.products?.[s.cwdKey], tag) ?? null });
    }
    for (const f of r.files ?? []) {
      if (f.sha256 && hashes.has(f.sha256)) continue;
      hashes.add(f.sha256);
      files.push({ ...f, relPath: `${tag}/${f.relPath}` });
    }
    for (const raw of r.headlessRuns ?? []) {
      const run = raw.product ? { ...raw, product: onMachine(raw.product, tag) } : raw;
      const key = runKey(run);
      if (runs.has(key)) {
        // A synced copy can be on a machine without the checkout.
        const index = runs.get(key);
        if (!headlessRuns[index].product && run.product) headlessRuns[index] = run;
        continue;
      }
      runs.set(key, headlessRuns.length);
      headlessRuns.push(run);
      headless[run.source] = (headless[run.source] ?? 0) + 1;
    }
    for (const [source, ids] of Object.entries(r.subagentIds ?? {})) {
      const children = new Map((subagentIds[source] ?? []).map((child) => [child.id, child]));
      for (const child of ids) {
        const previous = children.get(child.id);
        children.set(child.id, previous ? { id: child.id, times: [...previous.times, ...child.times] } : child);
      }
      subagentIds[source] = [...children.values()];
    }
    redaction.hits += r.redaction?.hits ?? 0;
    redaction.charsRemoved += r.redaction?.charsRemoved ?? 0;
    compactionSummaries.push(...(r.compactionSummaries ?? []));
    for (const [k, v] of Object.entries(r.backends ?? {})) backends[k] ??= v;
  });
  headlessRuns.sort((a, b) => `${a.from}|${a.folder}`.localeCompare(`${b.from}|${b.folder}`));
  const all = [local, ...remotes];
  const source = [...new Set(all.flatMap((p) => String(p.source ?? "").split("+")).filter(Boolean))].join("+");
  const shortRetentionMachines = all.filter(({ retentionDays }) =>
    Number.isFinite(retentionDays) && retentionDays >= 0 && retentionDays <= DEFAULT_RETENTION_DAYS).length;
  return { ...local, source, sessions, files, headless, headlessRuns, subagentIds, redaction, compactionSummaries, backends, machines: all.length, shortRetentionMachines };
}

// Read one machine. A failure to connect (ssh exits 255) is retried with
// backoff, since reading is idempotent; any other failure is the machine's
// answer and is reported at once. Every attempt has a deadline.
export async function readMachine(target, { ssh = "ssh", toolDir, noSources = [], attempts = 3, backoffMs = 3000, timeoutMs = 45 * 60_000 } = {}) {
  if (!validTarget(target)) throw new Error(`not an SSH destination: ${JSON.stringify(target)} (expected host or user@host)`);
  const archive = packTool(toolDir);
  const command = remoteCommand(noSources);
  for (let attempt = 1; ; attempt++) {
    try {
      return await readOnce(ssh, target, command, archive, timeoutMs);
    } catch (e) {
      if (!e.retryable || attempt >= attempts) throw new Error(`${target}: ${e.message}`);
      await new Promise((r) => setTimeout(r, backoffMs * 2 ** (attempt - 1)));
    }
  }
}

function readOnce(ssh, target, command, archive, timeoutMs) {
  return new Promise((resolveP, rejectP) => {
    const child = spawn(ssh, ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=30", target, command], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    let settled = false;
    const fail = (e) => { if (!settled) { settled = true; clearTimeout(timer); child.kill("SIGKILL"); rejectP(e); } };
    const timer = setTimeout(() => fail(Object.assign(new Error(`no answer within ${Math.round(timeoutMs / 60000)} min`), { retryable: true })), timeoutMs);
    child.stderr.on("data", (b) => { stderr = (stderr + b).slice(-2000); });
    child.on("error", (e) => fail(new Error(`cannot run ${ssh}: ${e.message}`)));
    child.stdin.on("error", () => {});
    child.stdin.end(archive);
    const result = readExport(child.stdout).catch((e) => e);
    child.on("close", async (code) => {
      if (settled) return;
      const reason = stderr.trim().split("\n").filter(Boolean).at(-1) ?? `exit ${code}`;
      if (code !== 0) return fail(Object.assign(new Error(reason), { retryable: code === 255 }));
      const r = await result;
      if (r instanceof Error) return fail(new Error(`unreadable export: ${r.message}`));
      settled = true;
      clearTimeout(timer);
      resolveP(r);
    });
  });
}

// Every named machine, at once. One that cannot be read stops the run: a
// profile that silently drops a machine would claim less than it says it read.
export async function readMachines(targets, opts) {
  return Promise.all(targets.map((t) => readMachine(t, opts)));
}

// Machines this one might reach: online Tailscale peers running Linux or
// macOS, then the named hosts of ~/.ssh/config. Names only, for the person to
// choose from; nothing here reaches the profile.
export function discoverMachines({ run = spawnSync, sshConfig = join(homedir(), ".ssh", "config") } = {}) {
  const found = [];
  const ts = run("tailscale", ["status", "--json"], { encoding: "utf8", timeout: 10_000 });
  if (ts.status === 0) {
    try {
      for (const p of Object.values(JSON.parse(ts.stdout).Peer ?? {})) {
        if (p.Online && /^(linux|macos)$/i.test(p.OS ?? "") && validTarget(p.HostName ?? "")) found.push({ name: p.HostName, user: null, via: "tailscale" });
      }
    } catch {
      // An unreadable status is no machine, not a failure.
    }
  }
  let text = "";
  try { text = readFileSync(sshConfig, "utf8"); } catch { /* no ssh config */ }
  let host = null;
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^(host|user)\s+(.+)$/i);
    if (!m) continue;
    if (m[1].toLowerCase() === "host") {
      const names = m[2].split(/\s+/).filter((n) => validTarget(n) && !/^github\.com$|^gitlab\.com$|^bitbucket\.org$/i.test(n));
      host = names[0] ? { name: names[0], user: null, via: "ssh config" } : null;
      if (host && !found.some((f) => f.name === host.name)) found.push(host);
    } else if (host && validTarget(m[2].trim())) host.user = m[2].trim();
  }
  return found.sort((a, b) => (a.via === b.via ? a.name.localeCompare(b.name) : a.via === "tailscale" ? -1 : 1));
}

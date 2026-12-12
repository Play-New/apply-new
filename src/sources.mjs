// Source resolution: which log sources get read for a run, and where they
// come from. Shared by `apply-new generate` (the producer) and `apply-new
// submit` (which re-derives ground truth from the same logs).
//
// Sources can be combined:
//   - claude-code: ~/.claude/projects, always read
//   - opencode:    ~/.local/share/opencode/{storage,opencode.db}, opt-out
//   - codex:       ~/.codex/sessions, opt-out
//   - pi:          ~/.pi/agent/sessions, opt-out
//   - cursor:      ~/.cursor/chats, opt-out (readCursor returns an EMPTY
//                  bundle with stats.backend: null on Node < 22.5 — no
//                  node:sqlite — so it just contributes zero sessions there)
//   - kimi:        ~/.kimi-code/sessions, opt-out
//   - antigravity: ~/.gemini/antigravity-cli, opt-out (working folders
//                  need node:sqlite; without it they stay unknown)
//   - gemini:      ~/.gemini/tmp/*/chats, opt-out
//
// Both opencode backends (sqlite and JSON) live in src/adapters/opencode.mjs;
// this file just decides *whether* to read each source at all and *which*
// backend, keyed by source name so future adapters slot in as another
// `sources.<name>` block below without touching the others.

import { createHash } from "node:crypto";
import { delegatedEvidence, isEphemeralSession, resolveProduct } from "./digest.mjs";
import { readClaudeCode } from "./adapters/claude-code.mjs";
import { readOpencode, readOpencodeJson, defaultOpencodeRoot, mergeSources } from "./adapters/opencode.mjs";
import { readCodex, defaultCodexRoot } from "./adapters/codex.mjs";
import { readPi, defaultPiRoot } from "./adapters/pi.mjs";
import { readCursor, defaultCursorRoot } from "./adapters/cursor.mjs";
import { readKimi, defaultKimiRoot } from "./adapters/kimi.mjs";
import { readAntigravity, defaultAntigravityRoot } from "./adapters/antigravity.mjs";
import { readGemini, defaultGeminiRoot } from "./adapters/gemini.mjs";

export function readAllSources({ claudeRoot, sources }) {
  const bundles = [readClaudeCode(claudeRoot)];

  const oc = sources?.opencode ?? {};
  if (!oc.disabled) {
    // `flag("opencode-root")` returns null when the flag is absent, so we
    // can't rely on a default parameter alone. Fall back to
    // defaultOpencodeRoot() when oc.root is null OR undefined.
    const root = oc.root ?? defaultOpencodeRoot();
    const parsed = oc.json ? readOpencodeJson(root) : readOpencode(root);
    if (parsed.sessions.length) bundles.push(parsed);
  }

  const cx = sources?.codex ?? {};
  if (!cx.disabled) {
    const root = cx.root ?? defaultCodexRoot();
    const parsed = readCodex(root);
    if (parsed.sessions.length) bundles.push(parsed);
  }

  const pi = sources?.pi ?? {};
  if (!pi.disabled) {
    const root = pi.root ?? defaultPiRoot();
    const parsed = readPi(root);
    if (parsed.sessions.length) bundles.push(parsed);
  }

  const cu = sources?.cursor ?? {};
  if (!cu.disabled) {
    const root = cu.root ?? defaultCursorRoot();
    const parsed = readCursor(root);
    if (parsed.sessions.length) bundles.push(parsed);
  }

  const k = sources?.kimi ?? {};
  if (!k.disabled) {
    const root = k.root ?? defaultKimiRoot();
    const parsed = readKimi(root);
    if (parsed.sessions.length) bundles.push(parsed);
  }

  const ag = sources?.antigravity ?? {};
  if (!ag.disabled) {
    const parsed = readAntigravity(ag.root ?? defaultAntigravityRoot());
    if (parsed.sessions.length) bundles.push(parsed);
  }

  const ge = sources?.gemini ?? {};
  if (!ge.disabled) {
    const parsed = readGemini(ge.root ?? defaultGeminiRoot());
    if (parsed.sessions.length) bundles.push(parsed);
  }

  // Set aside per source, before merging: file paths are relative to each
  // source's own root, so two sources can share one.
  // Generate and submit both read through here, so the profile and its
  // re-derivation set aside the same headless runs and sub-agent sessions.
  const headless = {};
  const runs = [];
  const children = new Map();
  const kept = bundles.map((parsed) => {
    const setAside = new Set();
    const batch = [];
    const sessions = parsed.sessions.filter((s) => {
      if (!s.subagent && !s.headless) return true;
      const source = s.source || "claude-code";
      if (s.subagent) {
        // Only hashed IDs and message times are needed for deduplication and windowing.
        if (!children.has(source)) children.set(source, new Map());
        const id = createHash("sha256").update(String(s.sessionId)).digest("hex");
        const times = (s.messageTimes ?? s.messages.map((m) => m.ts)).map(Date.parse).filter(Number.isFinite);
        children.get(source).set(id, { id, times });
      } else {
        headless[source] = (headless[source] ?? 0) + 1;
        batch.push(s);
      }
      for (const file of s.files ?? []) setAside.add(file);
      return false;
    });
    if (batch.length) {
      for (const run of headlessRunsOf(batch, parsed.files)) runs.push(run);
    }
    // Mixed files still belong to the person's log consistency screen.
    for (const s of sessions) for (const file of s.files ?? []) setAside.delete(file);
    const files = (parsed.files ?? []).filter((f) => !setAside.has(f.relPath));
    return { ...parsed, sessions, files };
  });
  const merged = kept.length > 1 ? mergeSources(...kept) : kept[0];
  const subagentIds = Object.fromEntries([...children].map(([source, ids]) => [source, [...ids.values()]]));
  return { ...merged, headless, headlessRuns: runs.sort(byStart), subagentIds };
}

const byStart = (a, b) => `${a.from}|${a.folder}`.localeCompare(`${b.from}|${b.folder}`);

// Resolve on the machine that owns the checkout, before discarding tool calls.
export function headlessRunsOf(sessions, files = []) {
  const hashes = new Map(files.map((f) => [f.relPath, f.sha256]));
  const products = new Map();
  return sessions.map((s) => {
    const ts = (s.messages ?? []).map((m) => Date.parse(m.ts)).filter(Number.isFinite).sort((a, b) => a - b);
    const source = s.source || "claude-code";
    const run = { source, folder: s.cwdRedacted || "",
      from: ts.length ? new Date(ts[0]).toISOString() : null, to: ts.length ? new Date(ts.at(-1)).toISOString() : null };
    const ids = (s.files ?? []).map((file) => hashes.get(file)).filter(Boolean).sort();
    // Claude can put several runs in one file, while Codex can derive its id from a renamed file.
    if (ids.length) run.sha256 = source === "codex" ? ids[0]
      : createHash("sha256").update(JSON.stringify([s.sessionId, ids])).digest("hex");
    if (isEphemeralSession(s) || !s.messages?.some((m) => m.toolUses?.length)) return run;
    const cwd = s.cwdRaw || s.cwdRedacted || "";
    if (!products.has(cwd)) products.set(cwd, s.product ?? resolveProduct(s.cwdRaw, s.cwdRedacted));
    const product = products.get(cwd);
    if (product.id.startsWith("path:")) return run;
    const prompt = s.messages.find((m) => m.role === "user" && m.textRedacted?.trim())?.textRedacted;
    if (prompt) {
      const normalized = prompt.replace(/\s+/g, " ").replace(/\d/g, "0").trim().slice(0, 2000);
      run.promptKey = createHash("sha256").update(normalized).digest("hex");
    }
    return { ...run, product: { id: product.id, label: product.label, ...(product.rootCommits?.length ? { rootCommits: product.rootCommits } : {}) }, ...delegatedEvidence(s, product) };
  });
}

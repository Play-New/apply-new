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
  const kept = bundles.map(setAsideHeadless);
  const merged = kept.length > 1 ? mergeSources(...kept) : kept[0];
  const headless = {};
  for (const b of kept) for (const [k, n] of Object.entries(b.headless)) headless[k] = (headless[k] ?? 0) + n;
  const headlessRuns = headlessRunsOf(bundles.flatMap((b) => b.sessions.filter((s) => s.headless)));
  return { ...merged, headless, headlessRuns };
}

// What orchestration evidence keeps of a headless run: where and when it ran.
// Its prompts were written by a script, so no text is kept.
export function headlessRunsOf(sessions) {
  return sessions
    .map((s) => {
      const ts = (s.messages ?? []).map((m) => m.ts).filter(Boolean).sort();
      return { source: s.source || "claude-code", folder: s.cwdRedacted || "", from: ts[0] ?? null, to: ts.at(-1) ?? null };
    })
    .sort((a, b) => `${a.from}|${a.folder}`.localeCompare(`${b.from}|${b.folder}`));
}

// Headless runs are pipelines, not a person at work: left in, a batch job
// becomes most of the profile and drags every lens toward it. Generate and
// submit both read through here, so the profile and its re-derivation see the
// same split. What is set aside stays disclosed as a count per source.
function setAsideHeadless(parsed) {
  const headless = {};
  const sessions = [];
  for (const s of parsed.sessions) {
    if (s.headless) {
      const key = s.source || "claude-code";
      headless[key] = (headless[key] ?? 0) + 1;
    } else {
      sessions.push(s);
    }
  }
  // A file read only for headless sessions leaves too: its malformed lines
  // would otherwise weigh on the human log screen.
  const human = new Set(sessions.flatMap((s) => s.files ?? []));
  const setAside = new Set(parsed.sessions.filter((s) => s.headless).flatMap((s) => s.files ?? []));
  const files = (parsed.files ?? []).filter((f) => human.has(f.relPath) || !setAside.has(f.relPath));
  return { ...parsed, sessions, files, headless };
}
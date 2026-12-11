// Gemini CLI adapter: reads ~/.gemini/tmp/<project>/chats/session-*.json and
// normalises them into the session model the other adapters produce.
//
// A project folder under tmp/ is named either by a short name, with a
// `.project_root` file holding the project path, or (older versions) by the
// sha256 of that path. The path is resolved from `.project_root`, or by
// hashing the keys of ~/.gemini/projects.json; only those keys are read from
// it. Unresolved, the cwd stays unknown. Nothing else under ~/.gemini is
// opened: credentials, accounts, settings and history stay closed.
//
// Each tool call carries its own status, recorded as a result, so a write that
// failed or was cancelled authors nothing. Tool output, thoughts and info or
// error notices are never kept; only the user's typed text and the model's
// reply text count as words.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { redactText, countRedactions } from "../redact.mjs";
import { toPosix } from "./claude-code.mjs";
import { fallbackToolName } from "./tool-vocab.mjs";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const shortHash = (s) => sha256(s).slice(0, 8);

export function defaultGeminiRoot() {
  return join(homedir(), ".gemini");
}

// Gemini CLI tool → canonical (Claude Code) name, with the argument that
// carries the path, command or query.
const TOOLS = {
  read_file: { name: "Read", path: "file_path" },
  read_many_files: { name: "Read" },
  write_file: { name: "Write", path: "file_path" },
  replace: { name: "Edit", path: "file_path" },
  run_shell_command: { name: "Bash", cmd: "command" },
  list_directory: { name: "LS", path: "dir_path" },
  glob: { name: "Glob" },
  search_file_content: { name: "Grep" },
  google_web_search: { name: "WebSearch", q: "query" },
  web_fetch: { name: "WebFetch", q: "prompt" },
  write_todos: { name: "TodoWrite" },
};

function toolUse(call) {
  const spec = TOOLS[call?.name];
  const args = call?.args && typeof call.args === "object" ? call.args : {};
  const pick = (k) => (k && typeof args[k] === "string" ? args[k] : "");
  return {
    id: typeof call?.id === "string" ? call.id : null,
    name: spec ? spec.name : fallbackToolName(call?.name),
    path: toPosix(redactText(pick(spec?.path))),
    cmd: spec?.name === "Bash" ? redactText(pick(spec.cmd).slice(0, 240)) : "",
    q: redactText(pick(spec?.q).slice(0, 200)),
  };
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((p) => (p && typeof p.text === "string" ? p.text : "")).join("\n");
}

function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

function dirNames(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch {
    return [];
  }
}

function projectPath(root, name, byHash) {
  const marker = join(root, "tmp", name, ".project_root");
  if (existsSync(marker)) {
    const p = readFileSync(marker, "utf8").trim();
    if (p) return p;
  }
  return byHash.get(name) ?? "";
}

const EMPTY = (root) => ({
  source: "gemini",
  root: root || null,
  files: [],
  sessions: [],
  compactionSummaries: [],
  redaction: { hits: 0, charsRemoved: 0 },
  stats: { malformedLines: 0 },
});

export function readGemini(root) {
  if (!root || !existsSync(join(root, "tmp"))) return EMPTY(root);
  const known = readJson(join(root, "projects.json"))?.projects;
  const byHash = new Map(Object.keys(known && typeof known === "object" ? known : {}).map((p) => [sha256(p), p]));
  const files = [];
  const sessions = [];
  let redactionHits = 0;
  let redactedChars = 0;
  let malformedFiles = 0;

  for (const name of dirNames(join(root, "tmp"))) {
    const chats = join(root, "tmp", name, "chats");
    let names;
    try { names = readdirSync(chats).filter((f) => /^session-.*\.json$/.test(f)).sort(); } catch { continue; }
    const cwd = projectPath(root, name, byHash);
    for (const f of names) {
      const path = join(chats, f);
      const buf = readFileSync(path);
      let doc = null;
      try { doc = JSON.parse(buf.toString("utf8")); } catch { /* counted below */ }
      const malformed = doc && Array.isArray(doc.messages) ? 0 : 1;
      malformedFiles += malformed;
      files.push({ relPath: relative(root, path), sha256: sha256(buf), bytes: statSync(path).size, lines: 1, malformed });
      if (malformed) continue;
      const id = typeof doc.sessionId === "string" ? doc.sessionId : f;
      const session = {
        source: "gemini",
        sessionId: id,
        projectLabel: cwd ? `project-${shortHash(cwd)}` : "project-unknown",
        cwdRaw: cwd,
        cwdRedacted: cwd ? toPosix(redactText(cwd)) : "",
        gitBranch: null,
        cliVersions: [],
        models: new Set(),
        messages: [],
        chain: [],
        files: [relative(root, path)],
      };
      let prev = null;
      for (const m of doc.messages) {
        const role = m?.type === "user" ? "user" : m?.type === "gemini" ? "assistant" : null;
        if (!role) continue;
        const text = textOf(m.content).trim();
        const calls = role === "assistant" && Array.isArray(m.toolCalls) ? m.toolCalls : [];
        if (!text && !calls.length) continue;
        redactionHits += countRedactions(text);
        const textRedacted = redactText(text);
        redactedChars += text.length - textRedacted.length;
        const model = role === "assistant" && typeof m.model === "string" ? redactText(m.model) : null;
        if (model) session.models.add(model);
        const uuid = `${id}-${typeof m.id === "string" ? m.id : session.messages.length}`;
        session.messages.push({
          role,
          ts: typeof m.timestamp === "string" ? m.timestamp : null,
          uuid,
          parentUuid: prev,
          model,
          textRedacted,
          textLen: text.length,
          thinkingChars: Array.isArray(m.thoughts) ? m.thoughts.reduce((n, t) => n + String(t?.description ?? "").length, 0) : 0,
          signatureChars: 0,
          toolUses: calls.map(toolUse),
          toolResults: calls.filter((c) => typeof c?.id === "string" && typeof c.status === "string").map((c) => ({ forId: c.id, isError: c.status !== "success", bytes: 0 })),
          usage: null,
        });
        prev = uuid;
      }
      if (!session.messages.length) continue;
      session.chain = session.messages.map((m) => ({ uuid: m.uuid, parentUuid: m.parentUuid, ts: m.ts }));
      const ts = session.messages.map((m) => m.ts).filter(Boolean).sort();
      sessions.push({ ...session, firstTs: ts[0] ?? null, lastTs: ts.at(-1) ?? null, models: [...session.models] });
    }
  }

  return {
    source: "gemini",
    root,
    files,
    sessions,
    compactionSummaries: [],
    redaction: { hits: redactionHits, charsRemoved: redactedChars },
    stats: { malformedLines: malformedFiles },
  };
}

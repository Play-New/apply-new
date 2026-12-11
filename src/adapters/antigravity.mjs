// Antigravity CLI (agy) adapter: reads ~/.gemini/antigravity-cli and
// normalises it into the session model the other adapters produce.
//
// Read, and nothing else under the root:
//   - brain/<conversationId>/.system_generated/logs/transcript_full.jsonl,
//     one JSON record per step (USER_INPUT, PLANNER_RESPONSE with tool_calls,
//     GENERIC tool output, SYSTEM_MESSAGE, CHECKPOINT, ERROR_MESSAGE);
//   - conversation_summaries.db, for one column only: workspace_uris, the
//     conversation's working folder. agy records it nowhere else. Read through
//     node:sqlite (Node >= 22.5); without it every cwd stays unknown.
// Titles, previews and raw summaries in that table are never selected.
//
// A user step wraps the typed request in <USER_REQUEST> and adds framework
// text (<ADDITIONAL_METADATA>, slash-command bodies, settings changes); only
// the request counts as the person's words. GENERIC steps are tool output and
// carry no link to the call that produced them, so no tool results are
// recorded: agentic literacy treats agy writes as it treats other sources
// without results.
//
// Headless runs (`agy -p`) carry no marker observed in either store, so none
// are set aside; a launch of `agy -p` from another agent still counts as a
// dispatch in the digest.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { redactText, countRedactions } from "../redact.mjs";
import { toPosix } from "./claude-code.mjs";
import { fallbackToolName } from "./tool-vocab.mjs";

const require = createRequire(import.meta.url);
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const shortHash = (s) => sha256(s).slice(0, 8);

export function defaultAntigravityRoot() {
  return join(homedir(), ".gemini", "antigravity-cli");
}

// agy tool → canonical (Claude Code) name, with the argument that carries the
// path, command or query. Names observed on real sessions.
const TOOLS = {
  read_file: { name: "Read", path: "Path" },
  write_file: { name: "Write", path: "Path" },
  edit_file: { name: "Edit", path: "Path" },
  run_command: { name: "Bash", cmd: "CommandLine" },
  search_web: { name: "WebSearch", q: "query" },
  update_steps: { name: "TodoWrite" },
};

function toolUse(call) {
  const spec = TOOLS[call?.name];
  const args = call?.args && typeof call.args === "object" ? call.args : {};
  const pick = (k) => (k && typeof args[k] === "string" ? args[k] : "");
  return {
    name: spec ? spec.name : fallbackToolName(call?.name),
    path: toPosix(redactText(pick(spec?.path))),
    cmd: spec?.name === "Bash" ? redactText(pick(spec.cmd).slice(0, 240)) : "",
    q: redactText(pick(spec?.q).slice(0, 200)),
  };
}

const REQUEST_RE = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/;
function userText(content) {
  if (typeof content !== "string") return "";
  const m = content.match(REQUEST_RE);
  return (m ? m[1] : content).trim();
}

function loadSqlite() {
  try { return require("node:sqlite"); } catch { return null; }
}

// conversationId → working folder, from the first workspace URI.
function workspaces(root) {
  const out = new Map();
  const dbPath = join(root, "conversation_summaries.db");
  const sqlite = loadSqlite();
  if (!sqlite || !existsSync(dbPath)) return out;
  let db;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    for (const row of db.prepare("SELECT conversation_id, workspace_uris FROM conversation_summaries ORDER BY conversation_id").all()) {
      let uris;
      try { uris = JSON.parse(row.workspace_uris); } catch { continue; }
      const first = Array.isArray(uris) ? uris.find((u) => typeof u === "string" && u.startsWith("file://")) : null;
      if (!first) continue;
      try { out.set(row.conversation_id, fileURLToPath(first)); } catch { /* not a local path */ }
    }
  } catch {
    return out;
  } finally {
    db?.close();
  }
  return out;
}

const EMPTY = (root) => ({
  source: "antigravity",
  root: root || null,
  files: [],
  sessions: [],
  compactionSummaries: [],
  redaction: { hits: 0, charsRemoved: 0 },
  stats: { malformedLines: 0 },
});

export function readAntigravity(root) {
  const brain = root ? join(root, "brain") : null;
  if (!brain || !existsSync(brain)) return EMPTY(root);
  const cwds = workspaces(root);
  const files = [];
  const sessions = [];
  let redactionHits = 0;
  let redactedChars = 0;
  let malformedLines = 0;

  const ids = readdirSync(brain, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  for (const id of ids) {
    const path = join(brain, id, ".system_generated", "logs", "transcript_full.jsonl");
    if (!existsSync(path)) continue;
    const buf = readFileSync(path);
    const lines = buf.toString("utf8").split("\n").filter((l) => l.trim());
    let malformed = 0;
    const cwd = cwds.get(id) ?? "";
    const session = {
      source: "antigravity",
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
    for (const line of lines) {
      let r;
      try { r = JSON.parse(line); } catch { malformed++; continue; }
      let role = null, text = "", toolUses = [];
      if (r.type === "USER_INPUT" && r.source === "USER_EXPLICIT") {
        role = "user";
        text = userText(r.content);
      } else if (r.type === "PLANNER_RESPONSE") {
        role = "assistant";
        text = typeof r.content === "string" ? r.content : "";
        toolUses = (Array.isArray(r.tool_calls) ? r.tool_calls : []).map(toolUse);
        if (typeof r.model === "string" && r.model) session.models.add(redactText(r.model));
      }
      if (!role || (!text && !toolUses.length)) continue;
      redactionHits += countRedactions(text);
      const textRedacted = redactText(text);
      redactedChars += text.length - textRedacted.length;
      const uuid = `${id}-step-${r.step_index ?? session.messages.length}`;
      session.messages.push({
        role,
        ts: typeof r.created_at === "string" ? r.created_at : null,
        uuid,
        parentUuid: prev,
        model: role === "assistant" && typeof r.model === "string" ? redactText(r.model) : null,
        textRedacted,
        textLen: text.length,
        thinkingChars: 0,
        signatureChars: 0,
        toolUses,
        toolResults: [],
        usage: null,
      });
      prev = uuid;
    }
    malformedLines += malformed;
    files.push({ relPath: relative(root, path), sha256: sha256(buf), bytes: statSync(path).size, lines: lines.length, malformed });
    if (!session.messages.length) continue;
    session.chain = session.messages.map((m) => ({ uuid: m.uuid, parentUuid: m.parentUuid, ts: m.ts }));
    const ts = session.messages.map((m) => m.ts).filter(Boolean).sort();
    sessions.push({ ...session, firstTs: ts[0] ?? null, lastTs: ts.at(-1) ?? null, models: [...session.models] });
  }

  return {
    source: "antigravity",
    root,
    files,
    sessions,
    compactionSummaries: [],
    redaction: { hits: redactionHits, charsRemoved: redactedChars },
    stats: { malformedLines },
  };
}

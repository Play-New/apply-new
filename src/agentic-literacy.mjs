// Agentic literacy: USES / BUILDS / DESIGNS — how comfortable the candidate is
// in the agentic stack, derived deterministically from their Claude Code logs.
//
// Privacy rule: NEVER expose names of custom skills, commands, or MCP servers.
// They can carry client / company / project information. We only export
// counts, with a binary classification built-in vs custom (whitelist-driven).
//
// Three axes:
//   - USES: tool surface — sub-agent delegations, MCP calls, slash commands,
//     skill/command invocations. Distinguishes "uses AI" from "barely uses AI".
//   - BUILDS: agent files the candidate has written (skills in any
//     skills/<name>/SKILL.md layout, commands, hooks, CLAUDE.md and
//     AGENTS.md). Distinguishes "uses AI" from "builds with AI".
//   - DESIGNS: structural patterns in how work is decomposed (ExitPlanMode,
//     TodoWrite, AskUserQuestion). Captures planning style.
import { posix } from "node:path";
import { primitiveOf } from "./adapters/tool-vocab.mjs";
import { shellExecutables } from "./digest.mjs";

// ── Whitelists (built-in / public) ────────────────────────────────────────

// Tools shipped with Claude Code or otherwise standard. Anything outside
// this list, if it doesn't start with `mcp__`, is treated as a candidate
// custom tool — but in practice non-MCP tools are all built-in, so this is
// here for completeness.
const BUILTIN_TOOLS = new Set([
  // file ops
  "Read", "Write", "Edit", "MultiEdit", "NotebookEdit",
  // shell
  "Bash", "BashOutput", "KillBash",
  // search
  "Grep", "Glob",
  // web
  "WebSearch", "WebFetch",
  // sub-agent
  "Task", "Agent",
  // planning / clarification
  "ExitPlanMode", "TodoWrite", "AskUserQuestion",
  // task system
  "TaskCreate", "TaskUpdate", "TaskStop", "TaskGet", "TaskList", "TaskOutput",
  // scheduling
  "ScheduleWakeup", "CronCreate", "CronDelete", "CronList",
  // worktrees / misc
  "ToolSearch", "Monitor", "EnterPlanMode", "EnterWorktree", "ExitWorktree",
  "ListMcpResourcesTool", "ReadMcpResourceTool", "RemoteTrigger", "SendMessage",
  "PushNotification", "TeamCreate", "TeamDelete",
]);

// Slash commands present in any vanilla Claude Code install.
const BUILTIN_SLASH = new Set([
  "/login", "/exit", "/quit", "/clear", "/help", "/status", "/config", "/init",
  "/mcp", "/memory", "/model", "/tokens", "/resume", "/compact", "/context",
  "/cost", "/tools", "/add-dir", "/add-mcp", "/add-slash-command",
  "/code-review", "/security-review", "/review", "/run", "/verify", "/loop",
  "/schedule", "/simplify",
]);

// MCP servers that ship publicly or are widely known integrations. The
// match is on the second segment of the tool name: `mcp__<server>__<tool>`.
const PUBLIC_MCP_SERVERS = new Set([
  // Anthropic-hosted Claude.ai MCPs
  "claude_ai_Linear", "claude_ai_Linear_2", "claude_ai_Notion", "claude_ai_Slack",
  "claude_ai_GitHub", "claude_ai_Figma", "claude_ai_Gmail",
  "claude_ai_Google_Calendar", "claude_ai_Google_Drive", "claude_ai_Canva",
  "claude_ai_Miro", "claude_ai_Zapier", "claude_ai_PostHog", "claude_ai_LumaMCP",
  "claude_ai_Windsor_ai",
  // Plugin-shipped public MCPs
  "plugin_supabase_supabase",
  "nanobanana",
  "ide",
]);

// Non-Claude sources name the same public servers by their bare config key —
// opencode emits "github", "gmail", "supabase" (lowercase) where Claude Code
// records "claude_ai_GitHub" / "plugin_supabase_supabase". Normalise both to a
// bare lowercase key so the SAME public integration is bucketed public no matter
// which CLI logged it; otherwise an opencode GitHub MCP reads as a custom /
// proprietary server (over-reporting, and a cross-source disagreement on the
// identical tool). This only ever WIDENS public matching — it cannot mislabel a
// private server as public unless that server is named exactly like a well-known
// public one.
const normalizeServer = (s) =>
  String(s).toLowerCase().replace(/^claude_ai_/, "").replace(/^plugin_[^_]+_/, "");
const PUBLIC_MCP_NORMALIZED = new Set([...PUBLIC_MCP_SERVERS].map(normalizeServer));
const isPublicServer = (server) =>
  PUBLIC_MCP_SERVERS.has(server) || PUBLIC_MCP_NORMALIZED.has(normalizeServer(server));

const READ = new Set(["get", "list", "search", "query", "fetch"]);
const WRITE = new Set(["create", "save", "update", "delete", "comment", "send", "merge"]);

function countAction(row, tool) {
  const verb = tool.replace(/([a-z])([A-Z])/g, "$1_$2").split(/[^a-zA-Z]/, 1)[0].toLowerCase();
  row.calls++;
  if (READ.has(verb)) row.reads++;
  if (WRITE.has(verb)) row.writes++;
}

const PUBLIC_CLIS = new Set([
  "gh", "glab", "supabase", "vercel", "netlify", "railway", "flyctl", "aws", "gcloud",
  "az", "kubectl", "helm", "docker", "terraform", "wrangler", "firebase", "heroku", "stripe",
]);
const GITHUB_COUNTS = ["opened", "merged", "reviewed", "commits", "agentCoauthored"];
const MCP_COUNTS = ["calls", "reads", "writes"];
const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

function* cliCounts(tools) {
  for (const name of PUBLIC_CLIS) {
    const n = tools?.cli?.[name];
    if (isCount(n)) yield [name, n];
  }
}

// Only complete rows with fixed public keys may leave the machine.
export function connectedCounts(tools) {
  const pick = (row, keys) => {
    if (!keys.every((k) => isCount(row?.[k]))) return null;
    return Object.fromEntries(keys.map((k) => [k, row[k]]));
  };
  const mcp = {};
  for (const server of PUBLIC_MCP_NORMALIZED) {
    const row = pick(tools?.mcp?.[server], MCP_COUNTS);
    if (row) mcp[server] = row;
  }
  const github = pick(tools?.github, GITHUB_COUNTS);
  const cli = Object.fromEntries(cliCounts(tools));
  return { mcp, ...pick(tools, ["customCalls"]), ...(github ? { github } : {}), ...(Object.keys(cli).length ? { cli } : {}) };
}

// A missing sibling in an edited file must not hide an inflated count.
export function* connectedEntries(tools) {
  if (!tools) return;
  if (isCount(tools.customCalls)) yield ["customCalls", tools.customCalls];
  for (const [name, n] of cliCounts(tools)) yield [`cli.${name}`, n];
  for (const k of GITHUB_COUNTS) {
    if (isCount(tools.github?.[k])) yield [`github.${k}`, tools.github[k]];
  }
  for (const server of PUBLIC_MCP_NORMALIZED) {
    const row = tools.mcp?.[server];
    if (!row) continue;
    for (const k of MCP_COUNTS) if (isCount(row[k])) yield [`mcp.${server}.${k}`, row[k]];
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────

// Plugin slash commands look like /plugin:command (e.g. /playbook:build).
// They aren't strictly built-in but they aren't proprietary either; the
// safest call is to count them as custom (they may reveal an internal plugin
// the candidate uses, but the prefix can also be a private one).
function classifySlash(name) {
  if (!name?.startsWith("/")) return "other";
  if (BUILTIN_SLASH.has(name)) return "builtin";
  return "custom";
}

const PROJECT_FILE_RE = /(?:^|\/)(?:CLAUDE|AGENTS)\.md$/;
// skills/<name>/SKILL.md is the Agent Skills layout wherever it sits:
// .claude, .codex, .agents, or the root of a plugin.
const SKILL_RE = /(?:^|\/)skills?\/[^/]+\/(SKILL|skill)\.md$/;
// Only a write is authoring; a Read or Grep of the same file is not.
const WRITES = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
// A patch may name files relative to the checkout: anchor them there, so the
// patterns match and two checkouts' AGENTS.md stay two files.
const absolute = (path, cwd) => {
  const full = path.startsWith("/") || /^[A-Za-z]:\//.test(path) || !cwd ? path : `${cwd.replace(/\/$/, "")}/${path}`;
  return posix.normalize(full);
};

// Sources that log a result for every tool call: there a write with no
// result (a turn cut off mid-call) did not happen.
const ALWAYS_RESULTS = new Set(["claude-code", "codex", "opencode", "kimi", "gemini"]);
const COMMAND_RE = /\/\.claude\/commands?\/[^/]+\.md$/;
const AGENT_RE = /\/\.claude\/agents?\/[^/]+\.md$/;
const HOOK_RE = /\/\.claude\/(hooks?|settings)\.?(json|md)?$/;

// Headless runs as orchestration: how many, from how many folders, and the
// most open at one moment. A run ending as another starts is not parallel.
function headlessOrchestration(runs = []) {
  const events = [];
  for (const r of runs) {
    const a = Date.parse(r.from), b = Date.parse(r.to);
    if (Number.isFinite(a) && Number.isFinite(b)) events.push([a, 1], [b, -1]);
  }
  events.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let open = 0, peakParallel = 0;
  for (const [, d] of events) peakParallel = Math.max(peakParallel, (open += d));
  return { runs: runs.length, folders: new Set(runs.map((r) => r.folder).filter(Boolean)).size, peakParallel };
}

// ── Main ──────────────────────────────────────────────────────────────────

export function computeAgenticLiteracy(parsed) {
  return computeAgentUsage(parsed).agenticLiteracy;
}

export function computeAgentUsage(parsed, github) {
  // USES
  let subagentCalls = 0;
  let taskTrackingEvents = 0;
  let askUserQuestion = 0;
  let exitPlanMode = 0;
  let todoWrite = 0;
  let agentMessages = 0;
  let skillInvocations = 0;
  let backgroundTasks = 0;
  let workflows = 0;
  let builtinSlashCount = 0;
  const customSlashSet = new Set();
  let customSlashInvocations = 0;
  const publicMcpServers = new Set();
  const mcp = {};
  const cli = {};
  const customMcpServers = new Set();
  const customMcpTools = new Set();
  let customMcpCalls = 0;
  let publicMcpCalls = 0;

  // BUILDS
  const skillsAuthored = new Set();
  const commandsAuthored = new Set();
  const agentsAuthored = new Set();
  const hooksEdited = new Set();
  const projectMemoryFiles = new Set();

  // Slash commands appear in user messages wrapped in <command-name>foo</command-name>.
  const SLASH_RE = /<command-name>(\/[\w:-]+)<\/command-name>/g;

  for (const s of parsed.sessions ?? []) {
    // Where the source records results, a write counts only with a successful
    // one: an error, or no result at all (an interrupted turn), authors nothing.
    const results = new Map();
    for (const m of s.messages ?? []) for (const r of m.toolResults ?? []) results.set(r.forId, !r.isError);
    for (const m of s.messages ?? []) {
      // Slash commands invoked
      // The Claude Code adapter reads commands before stripping their wrappers;
      // other sources still carry them in the text.
      const slash = m.role !== "user" ? [] : m.slashCommands ?? [...(m.textRedacted ?? "").matchAll(SLASH_RE)].map((x) => x[1]);
      for (const cmd of slash) {
        if (classifySlash(cmd) === "builtin") builtinSlashCount++;
        else {
          customSlashSet.add(cmd);
          customSlashInvocations++;
        }
      }

      for (const u of m.toolUses ?? []) {
        const name = u.name;
        if (!name) continue;

        // Primitives, read through one vocabulary for every coding agent.
        const prim = primitiveOf(name);
        if (prim === "delegation") subagentCalls++;
        else if (prim === "clarifying") askUserQuestion++;
        else if (prim === "planMode") exitPlanMode++;
        else if (name === "TodoWrite") todoWrite++;
        else if (prim === "taskTracking") taskTrackingEvents++;
        else if (prim === "agentMessage") agentMessages++;
        else if (prim === "skillInvocation") skillInvocations++;
        else if (prim === "background") backgroundTasks++;
        else if (prim === "workflow") workflows++;

        if (name === "Bash" && typeof u.cmd === "string") {
          for (const exe of shellExecutables(u.cmd)) {
            if (PUBLIC_CLIS.has(exe)) cli[exe] = (cli[exe] ?? 0) + 1;
          }
        }

        if (name.startsWith("mcp__")) {
          const [, server, tool] = name.split("__", 3);
          if (!server) continue;
          if (isPublicServer(server)) {
            publicMcpServers.add(server);
            publicMcpCalls++;
            const row = mcp[normalizeServer(server)] ??= { calls: 0, reads: 0, writes: 0 };
            countAction(row, tool ?? "");
          } else {
            customMcpServers.add(server);
            customMcpTools.add(name);
            customMcpCalls++;
          }
        }

        // File paths touched (BUILDS)
        const succeeded = results.size || ALWAYS_RESULTS.has(s.source) ? results.get(u.resultId ?? u.id) === true : true;
        const wrote = WRITES.has(name) && u.op !== "delete" && succeeded;
        const fp = u.path ? absolute(u.path, s.cwdRedacted) : "";
        if (fp && wrote) {
          if (SKILL_RE.test(fp)) skillsAuthored.add(fp);
          else if (COMMAND_RE.test(fp)) commandsAuthored.add(fp);
          else if (AGENT_RE.test(fp)) agentsAuthored.add(fp);
          else if (HOOK_RE.test(fp)) hooksEdited.add(fp);
          else if (PROJECT_FILE_RE.test(fp)) projectMemoryFiles.add(fp);
        }
      }
    }
  }

  const agenticLiteracy = {
    uses: {
      subagentDelegations: subagentCalls,
      taskTrackingEvents,
      builtinSlashInvocations: builtinSlashCount,
      customSkillsCommands: { distinct: customSlashSet.size, invocations: customSlashInvocations },
      publicMcp: { servers: publicMcpServers.size, calls: publicMcpCalls },
      customMcp: { servers: customMcpServers.size, tools: customMcpTools.size, calls: customMcpCalls },
      headlessRuns: headlessOrchestration(parsed.headlessRuns),
      agentMessages,
      skillInvocations,
      backgroundTasks,
      workflows,
    },
    builds: {
      skillsAuthored: skillsAuthored.size,
      commandsAuthored: commandsAuthored.size,
      agentsAuthored: agentsAuthored.size,
      hooksEdited: hooksEdited.size,
      projectMemoryFiles: projectMemoryFiles.size,
    },
    designs: {
      plansFirst: exitPlanMode,
      subtaskTracking: todoWrite,
      clarifies: askUserQuestion,
    },
  };
  return { agenticLiteracy, connectedTools: connectedCounts({ mcp, cli, customCalls: customMcpCalls, github }) };
}

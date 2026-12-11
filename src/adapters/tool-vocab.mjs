// Shared tool-name fallback: every adapter maps its own tool vocabulary onto
// the canonical Claude Code names (see opencode.mjs's TOOL_MAP), but names it
// doesn't recognise still need to land on the SAME "mcp__server__tool" shape.
// digest.mjs's MUTATION/RESEARCH/DELEGATION sets and agentic-literacy.mjs's
// MCP detection match exact canonical strings — if each adapter reinvented
// this rewrite, the string contract could fork source by source. One shared
// fallback keeps every adapter (opencode today; codex, pi tomorrow) honest.
// The query of a web search or fetch, the only calls that are research on the
// web. Adapters fill q for other tools too (a grep pattern, an MCP query):
// those are local and may name private identifiers, so they never count.
const WEB_TOOLS = new Set(["WebSearch", "WebFetch"]);
export const webQuery = (u) => (WEB_TOOLS.has(u.name) && u.q) || "";

// The agent primitive behind a native tool name, the same for every coding
// agent: a Codex spawn_agent is a delegation like a Claude Code Agent call.
// Names observed on real sessions; anything else is no primitive.
const PRIMITIVES = {
  Task: "delegation", Agent: "delegation", spawn_agent: "delegation",
  SendMessage: "agentMessage", send_message: "agentMessage",
  Skill: "skillInvocation", skill: "skillInvocation",
  TodoWrite: "taskTracking", TaskCreate: "taskTracking", TaskUpdate: "taskTracking",
  ExitPlanMode: "planMode",
  AskUserQuestion: "clarifying",
  Monitor: "background", TaskStop: "background", wait: "background",
  Workflow: "workflow",
};
export const primitiveOf = (name) => (Object.hasOwn(PRIMITIVES, name) ? PRIMITIVES[name] : null);

// A name is an MCP call only when its shape says so: already canonical
// (mcp__…), or server__tool. A single underscore proves nothing: native tools
// such as Codex's send_message and spawn_agent carry one.
export function fallbackToolName(name) {
  if (!name || name.startsWith("mcp__")) return name;
  const sep = name.indexOf("__");
  if (sep > 0) return `mcp__${name.slice(0, sep)}__${name.slice(sep + 2)}`;
  return name;
}

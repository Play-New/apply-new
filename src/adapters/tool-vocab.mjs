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

// A name is an MCP call only when its shape says so: already canonical
// (mcp__…), or server__tool. A single underscore proves nothing: native tools
// such as Codex's send_message and spawn_agent carry one.
export function fallbackToolName(name) {
  if (!name || name.startsWith("mcp__")) return name;
  const sep = name.indexOf("__");
  if (sep > 0) return `mcp__${name.slice(0, sep)}__${name.slice(sep + 2)}`;
  return name;
}

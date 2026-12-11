// A tool name becomes an MCP call only when the log says it is one. Real Codex
// logs carry native tools with underscores (send_message, spawn_agent) and MCP
// tools already in the canonical shape (mcp__cua_repl).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fallbackToolName } from "../src/adapters/tool-vocab.mjs";

test("a canonical MCP name is kept as is", () => {
  assert.equal(fallbackToolName("mcp__cua_repl"), "mcp__cua_repl");
  assert.equal(fallbackToolName("mcp__linear__list_issues"), "mcp__linear__list_issues");
});

test("server__tool is an MCP call", () => {
  assert.equal(fallbackToolName("myserver__mytool"), "mcp__myserver__mytool");
});

test("a native tool with an underscore stays native", () => {
  for (const n of ["send_message", "spawn_agent", "view_image", "wait", "js"]) assert.equal(fallbackToolName(n), n);
});

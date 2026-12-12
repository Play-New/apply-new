import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

// One search counts a commit once even if it credits two agents, within five ORs.
const AGENTS = ["Claude", "Codex", "Cursor", "Gemini", "Copilot", "opencode"];
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const NETWORK_CODES = new Set(["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "ENOTFOUND", "EAI_AGAIN"]);
const NETWORK = /dial tcp|no such host|network is unreachable|connection (?:reset|refused|timed out)|i\/o timeout|TLS handshake timeout|context deadline exceeded|error connecting to|unexpected EOF/i;

async function search(run, endpoint, query) {
  const args = ["api", "search/" + endpoint, "--method", "GET", "-f", "q=" + query, "-f", "per_page=1",
    "--jq", "{total_count, incomplete_results}"];
  for (let attempt = 0; ; attempt++) {
    const { status, error, stdout, stderr = "" } = run("gh", args, {
      encoding: "utf8", timeout: 15000, killSignal: "SIGKILL", windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    if (status === 0 && !error) {
      let result;
      try { result = JSON.parse(stdout); } catch { return "invalid search response"; }
      if (result?.incomplete_results !== false) return "incomplete search";
      const n = result.total_count;
      return Number.isSafeInteger(n) && n >= 0 ? n : "invalid search count";
    }
    // Never echo gh diagnostics: they may include private URLs or account details.
    if (error?.code === "ENOENT") return "gh not found";
    if (/gh auth login|HTTP 401|not logged in|bad credentials/i.test(stderr)) return "gh login required";
    const http = stderr.match(/HTTP (\d{3})\b/i)?.[1];
    const retry = http ? (http === "403" || http === "429") && /rate[- ]limit/i.test(stderr)
      : NETWORK_CODES.has(error?.code) || NETWORK.test(stderr);
    if (!retry || attempt === 2) return retry ? "gh failed after three attempts" : "gh search failed";
    await sleep(1000 * 2 ** attempt);
  }
}

export async function readGitHub(window, { run = spawnSync } = {}) {
  const skip = (reason) => {
    console.error(`Skipping GitHub: ${reason}.`);
    return null;
  };
  const { from, to } = window ?? {};
  if (typeof from !== "string" || typeof to !== "string" || !MONTH.test(from) || !MONTH.test(to) || from > to) {
    return skip("invalid or empty profile window");
  }
  const [year, month] = to.split("-").map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const range = `${from}-01..${to}-${last}`;
  const opened = `is:pr author:@me created:${range}`;
  const commits = `author:@me author-date:${range}`;
  const trailers = AGENTS.map((name) => `"Co-authored-by: ${name}"`).join(" OR ");
  const counts = {};
  for (const [field, endpoint, query] of [
    ["opened", "issues", opened],
    ["merged", "issues", `${opened} merged:${range}`],
    ["reviewed", "issues", `is:pr reviewed-by:@me created:${range}`],
    ["commits", "commits", commits],
    ["agentCoauthored", "commits", `${commits} ${trailers}`],
  ]) {
    const count = await search(run, endpoint, query);
    if (typeof count !== "number") return skip(count);
    counts[field] = count;
  }
  if (counts.merged > counts.opened || counts.agentCoauthored > counts.commits) return skip("inconsistent search totals");
  return counts;
}

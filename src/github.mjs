import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

// One search counts a commit once even if it credits two agents, within five ORs.
const AGENTS = ["Claude", "Codex", "Cursor", "Gemini", "Copilot", "opencode"];
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const NETWORK_CODES = new Set(["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "ENOTFOUND", "EAI_AGAIN"]);
const NETWORK = /dial tcp|no such host|network is unreachable|connection (?:reset|refused|timed out)|i\/o timeout|TLS handshake timeout|context deadline exceeded|error connecting to|unexpected EOF/i;

const MAX_WAIT_SECONDS = 5 * 60;
const WAIT_LIMIT = "rate limit would exceed the five-minute wait budget";

function rateLimitDelay(output, attempt) {
  const retry = output.match(/\bretry[-_ ]after"?[ \t:=]+"?(\d+\b(?!\.\d)|[a-z]{3}, \d{2} [a-z]{3} \d{4} \d\d:\d\d:\d\d GMT)/i)?.[1];
  if (Number(retry) > 0) return Number(retry);
  const now = Date.now();
  const date = Date.parse(retry);
  if (date > now) return Math.ceil((date - now) / 1000);
  const reset = output.match(/\breset\b"?\s*[:=]\s*"?(\d+)\b/i)?.[1];
  const seconds = Math.ceil(Number(reset) - now / 1000);
  return seconds > 0 ? seconds : 60 * 2 ** attempt;
}

async function search(run, endpoint, query, wait) {
  const args = ["api", "search/" + endpoint, "--method", "GET", "-f", "q=" + query, "-f", "per_page=1",
    "--jq", "{total_count, incomplete_results}"];
  for (let attempt = 0; ; attempt++) {
    const { status, error, stdout, stderr = "" } = run("gh", args, {
      encoding: "utf8", timeout: 15000, killSignal: "SIGKILL", windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    const lastAttempt = attempt === 2;
    let seconds = 2 ** attempt;
    let rateLimited = false;
    if (status === 0 && !error) {
      let result;
      try { result = JSON.parse(stdout); } catch { return "invalid search response"; }
      if (result?.incomplete_results === false) {
        const n = result.total_count;
        return Number.isSafeInteger(n) && n >= 0 ? n : "invalid search count";
      }
      if (result?.incomplete_results !== true || lastAttempt) return "incomplete search";
    } else {
      // Never echo gh diagnostics: they may include private URLs or account details.
      if (error?.code === "ENOENT") return "gh not found";
      if (/gh auth login|HTTP 401|not logged in|bad credentials/i.test(stderr)) return "gh login required";
      const output = `${stderr}\n${stdout ?? ""}`;
      const http = output.match(/HTTP (\d{3})\b/i)?.[1];
      if (http) {
        if (http !== "403" && http !== "429") return "gh search failed";
        if (!/rate[- ]limit|retry[-_]after|x-ratelimit-reset/i.test(output)) return "gh search failed";
        if (lastAttempt) return "rate limit after three attempts";
        rateLimited = true;
        seconds = rateLimitDelay(output, attempt);
      } else {
        if (!NETWORK_CODES.has(error?.code) && !NETWORK.test(stderr)) return "gh search failed";
        if (lastAttempt) return "gh failed after three attempts";
      }
    }
    if (!await wait(seconds, rateLimited)) return WAIT_LIMIT;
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
  let remaining = MAX_WAIT_SECONDS;
  const wait = async (seconds, rateLimited) => {
    if (seconds > remaining) return false;
    remaining -= seconds;
    if (rateLimited) console.error(`GitHub rate limit. Waiting ${seconds} seconds before retrying.`);
    await sleep(seconds * 1000);
    return true;
  };
  const counts = {};
  for (const [field, endpoint, query] of [
    ["opened", "issues", opened],
    ["merged", "issues", `${opened} merged:${range}`],
    ["reviewed", "issues", `is:pr reviewed-by:@me created:${range}`],
    ["commits", "commits", commits],
    ["agentCoauthored", "commits", `${commits} ${trailers}`],
  ]) {
    if (field !== "opened" && !await wait(2)) return skip(WAIT_LIMIT);
    const count = await search(run, endpoint, query, wait);
    if (typeof count !== "number") return skip(count);
    counts[field] = count;
  }
  if (counts.merged > counts.opened || counts.agentCoauthored > counts.commits) return skip("inconsistent search totals");
  return counts;
}

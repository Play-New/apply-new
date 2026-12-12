// Per-project digest: the deep, LLM-ready material the profile is written from.
//
// Beyond sampled prompts, this reconstructs project CONTEXT from the tool inputs
// (the files touched draw the domain), detects the stack, reads "landing"
// signals (did checks run, did work get committed vs reverted), and the
// learning trajectory (what was searched for). Everything stays redacted and
// keyed by repo, so worktrees of one product collapse into one project.

import { createHash } from "node:crypto";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve, relative, posix } from "node:path";
import { redactLocalPath, redactText } from "./redact.mjs";
import { readLocal } from "./local-file.mjs";
import { rootCommits, validRootCommits } from "./enrich.mjs";
import { webQuery, primitiveOf } from "./adapters/tool-vocab.mjs";

const ms = (iso) => (iso ? Date.parse(iso) : NaN);
const month = (iso) => (iso ? new Date(ms(iso)).toISOString().slice(0, 7) : null);


const MUTATION = new Set(["Edit", "Write", "NotebookEdit", "MultiEdit"]);
const RESEARCH = new Set(["Read", "Grep", "Glob", "WebSearch", "WebFetch"]);

// Ephemeral sandboxes (background tasks) are not real projects. Anchored to
// the scratch ROOTS (/tmp, /var/folders, with the macOS /private alias) —
// matching anywhere in the path silently dropped real projects under
// directories merely named tmp/ or private/ (e.g. ~/tmp/scratchpad-app).
export const isEphemeralSession = (s) => /^\/(?:private\/)?(?:tmp|var\/folders)\//.test(s.cwdRaw || s.cwdRedacted || "");

// Cluster sessions by product: the repo segment of the working dir.
function repoKey(cwd) {
  const m = cwd.match(/\/(?:Github|github|repos?|Projects|Desktop|src|code|dev|work)\/([^/]+)/);
  if (m) return m[1];
  const parts = cwd.split("/").filter((p) => p && p !== "⟨user⟩" && p !== "Users");
  return parts.at(-1) || "unknown";
}

// Reduce an absolute (redacted) path to a 2-3 level repo-relative "area".
function toArea(path, key) {
  const i = path.indexOf("/" + key + "/");
  if (i < 0) return null;
  return areaOf(path.slice(i + key.length + 2));
}

// The same cut for a session whose checkout is known. A relative path is read
// from the session's folder, then normalised, so "../x" and two spellings of
// one file resolve before the checkout test; anything outside is not this
// product's code.
function checkoutPath(path, checkout, cwd) {
  const abs = path.startsWith("/") || /^[A-Za-z]:\//.test(path) || !cwd ? path : `${cwd}/${path}`;
  const full = posix.normalize(abs);
  return full.startsWith(checkout + "/") ? full.slice(checkout.length + 1) : null;
}

function toAreaIn(path, checkout, cwd) {
  const rel = checkoutPath(path, checkout, cwd);
  return rel ? areaOf(rel) : null;
}

// An agent's own files (commands, skills, settings) are not product code, and
// their names are counts only: they never become an area the narrative reads.
const AGENT_FILE_RE = /^\.(?:claude|codex|agents|cursor|opencode|pi|kimi)\/|(?:^|\/)skills?\/[^/]+\/skill\.md$/i;

function areaOf(rel) {
  if (AGENT_FILE_RE.test(rel)) return null;
  let parts = rel.split("/").filter(Boolean);
  if (parts.length > 1 && /(-(app|web|api|server|client))$|^(apps|packages|src|web|app)$/.test(parts[0])) {
    parts = parts.slice(1);
  }
  return parts.slice(0, 3).join("/") || null;
}

// --- Stack detection -------------------------------------------------------
//
// Two evidence streams, merged. They answer different questions and both belong:
//   1. package.json DEPENDENCIES across workspaces — what the project *uses*.
//   2. The files and commands the sessions actually TOUCHED — what the candidate
//      *worked with*, anchored to evidence (file extensions + command text).
//
// We never read .env, not even key names (CONTRIBUTING: privacy — "the tool
// never opens your secrets file"). The cost is that services integrated only
// over REST (an API key, no npm package) are not auto-detected; that is a
// disclosed boundary (see the stack note in src/profile.mjs), not a silent miss.
//
// Path heuristics are NOT used for libraries: a route that contains the word
// "prisma" or a stray vite.config is not evidence the project depends on it.
// Libraries come from dependencies; languages/formats from touched extensions;
// runnable tools from command text.

// File extension -> language/format label. The "extension tally": a touched
// file is direct evidence the candidate worked with that language/format.
const EXT_LABELS = {
  py: "Python", rb: "Ruby", go: "Go", rs: "Rust", java: "Java", kt: "Kotlin",
  swift: "Swift", php: "PHP", sql: "SQL", sh: "Shell", vue: "Vue",
  svelte: "Svelte", mdx: "MDX", tf: "Terraform", proto: "Protobuf",
};

// Command-text evidence: tools that surface in what the candidate actually RAN
// and that dependency scanning can't see (Python-ecosystem tools, deploy CLIs).
// LIBRARIES are deliberately NOT detected here — they come from dependencies
// only, so a library merely mentioned in a command never becomes a false
// positive (this is what produced the spurious "Prisma" the issue flagged).
// Anchored to a whitespace-delimited token so `cat docs/fastapi-notes.md` does
// NOT match — only a tool in executable/argument position does.
const CMD_LABELS = [
  [/(?:^|\s)(?:uvicorn|fastapi|starlette)(?:\s|$)/im, "FastAPI"],
  [/(?:^|\s)pytest(?:\s|$)/im, "pytest"],
  [/(?:^|\s)wrangler(?:\s|$)/im, "Cloudflare"],
];

// Dependency name -> label. Authoritative for libraries.
const DEP_LABELS = [
  [/^next$|^react$/, "Next.js/React"], [/^typescript$/, "TypeScript"], [/^vite$/, "Vite"],
  [/supabase/, "Supabase"], [/^pg$|^postgres/, "Postgres"], [/^firebase/, "Firebase/Firestore"],
  [/inngest/, "Inngest (event-driven jobs)"], [/strapi/, "Strapi (headless CMS)"], [/cloudinary/, "Cloudinary"],
  [/^stripe$/, "Stripe"], [/next-auth/, "NextAuth"], [/resend/, "Resend (email)"],
  [/posthog/, "PostHog (analytics)"], [/anthropic/, "Anthropic SDK"], [/^openai$/, "OpenAI"],
  [/google\/gen|generative-ai/, "Google Gemini"], [/elevenlabs/, "ElevenLabs"], [/vercel/, "Vercel"],
  [/tailwind/, "Tailwind"], [/shadcn/, "shadcn/ui"], [/radix/, "Radix UI"],
  [/framer-motion/, "Framer Motion"], [/recharts/, "Recharts"], [/tiptap/, "TipTap (rich text)"],
  [/react-pdf|jspdf/, "React-PDF"], [/puppeteer|chromium/, "Puppeteer (PDF)"], [/^docx$|mammoth/, "docx/mammoth"],
  [/mdx/, "MDX"], [/react-hook-form/, "React Hook Form"], [/^zod$/, "Zod"],
  [/vitest/, "Vitest"], [/playwright/, "Playwright (E2E)"], [/^turbo$|turborepo/, "Turborepo (monorepo)"],
  [/^prisma$|@prisma/, "Prisma"], [/drizzle-orm/, "Drizzle"],
];

const readJSON = (root, p) => { try { return JSON.parse(readLocal(root, p, 1 << 20)); } catch { return null; } };

// Resolve a working dir to its repo root: the nearest ancestor holding a .git
// entry (the repo boundary). A session run in a subdir (e.g. apps/web) thus
// scans the whole repo, not just its corner. Falls back to the dir itself.
function findRepoRoot(cwd) {
  return gitRoot(cwd) ?? cwd;
}

function gitRoot(cwd) {
  let dir = cwd;
  for (let i = 0; i < 64 && dir; i++) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

// A linked worktree's .git is a file, "gitdir: <main>/.git/worktrees/<name>";
// the product is the main repository, whatever the worktree folder is called.
function mainRepoRoot(root) {
  const dotGit = join(root, ".git");
  if (!statSync(dotGit).isFile()) return root;
  const m = readFileSync(dotGit, "utf8").match(/^gitdir:\s*(.+?)\s*$/m);
  const gitdir = m && resolve(root, m[1]).replace(/\\/g, "/");
  const wt = gitdir?.match(/^(.*)\/\.git\/worktrees\/[^/]+\/?$/);
  // resolve() puts back native separators, so the id matches a direct visit.
  return wt ? resolve(wt[1]) : root;
}

// The repository's identity on every machine: its origin URL, scheme, user
// and credentials dropped, so one repository checked out on two machines is
// one product. Null without an origin.
function originOf(main) {
  let text;
  try { text = readLocal(main, join(main, ".git", "config"), 1 << 16); } catch { return null; }
  const m = text?.match(/\[remote "origin"\][^[]*?^\s*url\s*=\s*(\S+)/m);
  if (!m) return null;
  const origin = m[1].replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^@/]*@/, "").replace(/^([^/:]+):(?!\d)/, "$1/")
    .replace(/\.git\/?$/, "").replace(/\/+$/, "").toLowerCase();
  // A file URL or local clone path can contain the account name.
  if (/^"?(?:file:|[a-z]:[\\/])/i.test(m[1]) || !/^[^/\\:]+:/.test(m[1])) {
    return createHash("sha256").update(origin).digest("hex");
  }
  return origin;
}

// The product a session belongs to: the main repository it ran in, while its
// folder still exists on this machine; otherwise the path-based guess.
//   id       private clustering key (the origin, else the main repository's
//            path; never leaves the machines)
//   label    the local folder name. Two repositories may share one: they stay
//            two products with one label, and submit checks claims against their sum.
//   checkout the session's checkout as a redacted path, where file paths are
//            cut into code areas
//   root     the main repository's path, for local enrichment and stack
export function resolveProduct(cwdRaw, cwdRedacted, roots = new Map()) {
  const checkout = cwdRaw && existsSync(cwdRaw) ? gitRoot(cwdRaw) : null;
  if (checkout) {
    let main = checkout;
    try {
      main = mainRepoRoot(checkout);
    } catch {
      // An unreadable .git file: the worktree folder is still a fair name.
    }
    // cwdRedacted is cwdRaw redacted: drop as many trailing folders as the
    // session sat below its checkout.
    const below = relative(checkout, cwdRaw).split(/[\\/]/).filter(Boolean).length;
    const segs = (cwdRedacted || "").split("/");
    const origin = originOf(main);
    if (!roots.has(main)) roots.set(main, rootCommits(main));
    return {
      id: origin ? `origin:${origin}` : `git:${main}`,
      rootCommits: roots.get(main),
      label: posix.basename(redactLocalPath(main)) || "unknown",
      checkout: cwdRedacted ? segs.slice(0, segs.length - below).join("/") : null,
      root: main,
    };
  }
  const key = repoKey(cwdRedacted || cwdRaw || "");
  const label = cwdRaw ? repoKey(redactLocalPath(cwdRaw)) : key;
  return { id: `path:${key}`, label, checkout: null, root: null };
}

function listDirs(parent) {
  if (!existsSync(parent)) return [];
  try { return readdirSync(parent, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(parent, e.name)); }
  catch { return []; }
}

// Workspace package dirs: honor the root package.json "workspaces" globs when
// present (npm/yarn array, or { packages: [...] }); fall back to the common
// apps/* + packages/* layout otherwise.
function workspaceDirs(root, rootPkg) {
  const globs = Array.isArray(rootPkg?.workspaces) ? rootPkg.workspaces
    : Array.isArray(rootPkg?.workspaces?.packages) ? rootPkg.workspaces.packages : null;
  if (!globs) return [...listDirs(join(root, "apps")), ...listDirs(join(root, "packages"))];
  const dirs = [];
  for (const g of globs) {
    if (g.endsWith("/*")) dirs.push(...listDirs(join(root, g.slice(0, -2))));
    else dirs.push(join(root, g));
  }
  return dirs;
}

// Dependency names across the repo root and its workspaces. npm manifests only.
function workspaceDepNames(root) {
  const names = new Set();
  const rootPkgPath = join(root, "package.json");
  const rootPkg = readJSON(root, rootPkgPath);
  const pkgPaths = rootPkg ? [rootPkgPath] : [];
  for (const d of workspaceDirs(root, rootPkg)) {
    const pj = join(d, "package.json");
    if (existsSync(pj)) pkgPaths.push(pj);
  }
  for (const pj of pkgPaths) {
    const j = readJSON(root, pj);
    if (j) for (const k of Object.keys({ ...(j.dependencies || {}), ...(j.devDependencies || {}) })) names.add(k.toLowerCase());
  }
  return names;
}

// The stack a repository's npm manifests declare.
export function depTechOf(dir) {
  const labels = new Set();
  for (const name of workspaceDepNames(dir)) {
    for (const [re, l] of DEP_LABELS) if (re.test(name)) labels.add(l);
  }
  return [...labels];
}

// What only the machine that holds a working folder can answer: the product
// it belongs to and the stack its manifests declare. Another machine reads
// that folder's sessions through these facts.
export function productFacts(cwdRaw, cwdRedacted, roots) {
  const product = resolveProduct(cwdRaw, cwdRedacted, roots);
  const dir = product.root ?? (cwdRaw && existsSync(cwdRaw) ? findRepoRoot(cwdRaw) : null);
  return { ...product, root: null, depTech: dir ? depTechOf(dir) : [] };
}

// Merge the two evidence streams into one deduped stack list. Exported so it can
// be unit-tested against an on-disk fixture directly (buildDigest applies the
// ephemeral-path filter, which would drop a fixture created under /tmp).
export function detectStack({ cwdRaw, root = null, exts, cmdsText }) {
  const dir = root ?? (cwdRaw && existsSync(cwdRaw) ? findRepoRoot(cwdRaw) : null);
  const labels = new Set(dir ? depTechOf(dir) : []);
  for (const ext of Object.keys(exts || {})) if (EXT_LABELS[ext]) labels.add(EXT_LABELS[ext]);
  for (const [re, l] of CMD_LABELS) if (re.test(cmdsText || "")) labels.add(l);
  return [...labels];
}

// Every label the detector can emit. Exported so the groundedness verifier
// derives its tech lexicon from the SAME source as detection (tokenising these
// the same way it tokenises the stack), instead of a separate hardcoded list
// that silently drifts as the maps grow.
export function labelVocabulary() {
  return [...new Set([...Object.values(EXT_LABELS), ...CMD_LABELS.map(([, l]) => l), ...DEP_LABELS.map(([, l]) => l)])];
}

// The first cwd of a cluster, in name order, that still exists on disk (else
// the first in name order): never the first seen, which depends on file order.
function resolveCwd(cwds) {
  const sorted = [...cwds].sort();
  for (const c of sorted) if (c && existsSync(c)) return c;
  return sorted[0] || "";
}

// Extension of a (POSIX-normalised) file path, lowercased; null when none.
function fileExt(path) {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = base.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,5}$/.test(ext) ? ext : null;
}

const TYPE = {
  staticSite: "static-site", aiPlatform: "ai-platform", agentTooling: "agent-tooling", auditResearch: "audit-research",
  productBuild: "product-build", featureWork: "feature-work", dataMigration: "data-migration", testing: "testing",
  orchestrated: "orchestrated", designResearch: "design-research", exploration: "exploration",
};
export const PROJECT_TYPES = Object.freeze(Object.values(TYPE));

function classify(p) {
  const tags = [];
  const days = p.firstTs && p.lastTs ? (p.lastTs - p.firstTs) / 86400000 : 0;
  const areas = p.areasText;
  const htmlHeavy = (areas.match(/\.html/g) || []).length >= 3;

  if (htmlHeavy && p.mutations > 20) tags.push(TYPE.staticSite);
  if (/api\/agent|api\/chat|api\/connectors|\/agents?\//i.test(areas)) tags.push(TYPE.aiPlatform);
  if (/skills?\/[\w.-]+\/SKILL|\/SKILL\.md|commands?\/[\w.-]+\.md/i.test(areas)) tags.push(TYPE.agentTooling);
  if (p.researchToMutation != null && p.researchToMutation > 10) tags.push(TYPE.auditResearch);
  if (!tags.includes(TYPE.staticSite)) {
    if (p.mutations > 200 && days > 14) tags.push(TYPE.productBuild);
    else if (p.mutations > 30) tags.push(TYPE.featureWork);
  }
  if (/migration|schema|\.sql/i.test(areas)) tags.push(TYPE.dataMigration);
  if (/e2e|playwright|\.test\.|\.spec\./i.test(areas)) tags.push(TYPE.testing);
  if (p.delegation >= 8) tags.push(TYPE.orchestrated);
  if (p.designQueries >= 5) tags.push(TYPE.designResearch);
  return tags.length ? [...new Set(tags)] : [TYPE.exploration];
}

const CHURN = { unknown: "n/d", low: "low", medium: "med", high: "high" };
export const REVERT_CHURN = Object.freeze(Object.values(CHURN));

function revertChurn(commits, reverts) {
  if (!commits) return CHURN.unknown;
  if (reverts / commits > 0.3) return CHURN.high;
  return reverts > 0 ? CHURN.medium : CHURN.low;
}

const DESIGN_RE = /design|ui\b|typograph|layout|figma|css|color|grid|font|spacing|aesthet/i;

// Generic agent-launcher commands: a session that runs one of these dispatched
// work to another agent CLI — evidence of orchestration, independent of any one
// framework. Extend the list as new agent CLIs appear.
//
// A launcher only counts as a dispatch when it is the EXECUTABLE of a
// (sub)command, not a substring of an argument or path: anchored at `^` with a
// trailing `(?=\s|$)`, so `cd my-codex-tests` (codex inside a path) does not
// count while `cd x && opencode run ...` does. `\b` was wrong here precisely
// because `-` is a word boundary, so the old pattern fired inside hyphenated
// tokens. No /i flag: executables are case-sensitive, and case-insensitive
// matching re-admits sentence-initial prose ("Aider is my favorite tool") at
// a fragment start as a phantom dispatch.
//
// Interactive / housekeeping invocations are NOT dispatches — only the
// HEADLESS mode of each launcher is, uniformly: `claude -p`/`--print` (not
// bare `claude`, the REPL), `codex exec` (not `codex login`/`mcp`/`resume`),
// `aider -m`/`--msg`/`--message[-file]` (not bare `aider` or `aider --yes`),
// `cursor-agent -p`/`--print` (not `cursor-agent login`), `pi -p`/`--print`
// (not bare `pi`, the REPL), `kimi -p`/`--prompt` (not bare `kimi`, its own
// REPL), `agy -p`/`--print`/`--prompt` (not bare `agy`), `gemini -p`/
// `--prompt` (not bare `gemini`), and
// `opencode|crush|goose run`. LAUNCHER_FLAGS
// lets ordinary flags (with optional values, quoted or bare) sit between the
// executable and the headless marker, so `claude --model opus -p "x"` still
// counts. aider alone also skips POSITIONAL tokens (`aider app.py -m "fix"`
// is its canonical form, and aider has no subcommands to misread); the
// others stay flags-only so a subcommand's flag never reads as the top-level
// headless marker (`claude mcp add -p x` is not a dispatch).
//
// Every alternative in these fragments is first-char-disjoint on purpose:
// `--?\w` (not `--?[\w-]+`, which parses `--flag` two ways) and a bare value
// that cannot start a quote. Same-span ambiguity under the outer `*` is
// exponential backtracking, and one flag-heavy non-matching command in the
// logs would hang the whole digest.
const LAUNCHER_FLAGS = `(?:--?\\w[\\w-]*(?:=\\S*)?(?:\\s+(?:"[^"]*"|'[^']*'|[^-\\s"']\\S*))?\\s+)*`;
const LAUNCHER_TOKENS = `(?:(?:"[^"]*"|'[^']*'|[^\\s"'])+\\s+)*?`;
const AGENT_LAUNCHER_RE = new RegExp(
  "^(?:" +
    [
      `claude\\s+${LAUNCHER_FLAGS}(?:-p|--print)`,
      `(?:opencode|crush|goose)\\s+${LAUNCHER_FLAGS}run`,
      `codex\\s+${LAUNCHER_FLAGS}exec`,
      `aider\\s+${LAUNCHER_TOKENS}(?:-m|--msg|--message(?:-file)?)`,
      `cursor-agent\\s+${LAUNCHER_FLAGS}(?:-p|--print)`,
      `pi\\s+${LAUNCHER_FLAGS}(?:-p|--print)`,
      `kimi\\s+${LAUNCHER_FLAGS}(?:-p|--prompt)`,
      `agy\\s+${LAUNCHER_FLAGS}(?:-p|--print|--prompt)`,
      `gemini\\s+${LAUNCHER_FLAGS}(?:-p|--prompt)`,
    ].join("|") +
    ")(?=\\s|$)",
);

// Leading env assignments (`FOO=bar`, `FOO="two words"`, `FOO=a\ b`) before
// the executable. Value atoms are first-char-disjoint (quote, backslash,
// plain) — linear matching, and an escaped space stays part of the value so
// `FOO=a\ claude -p x` correctly leaves `-p` as the executable.
const ENV_ASSIGN_RE = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|[^\s"'\\])*\s+)+/;

// Drop heredoc bodies before splitting: `cat > run.sh <<'EOF' … EOF` carries
// arbitrary text (often agent-written scripts that themselves mention
// launchers) that never executes in this command. `<<<` here-strings are not
// heredocs; plain `<<` closes only at an unindented delimiter line, `<<-` also
// at a tab-indented one (shell semantics — an indented "EOF" inside a plain
// heredoc is still body, and counting its text would break the lower bound).
// A `<<` inside quoted or commented prose can over-strip the following lines —
// that errs toward undercount, which the lower-bound contract absorbs.
function stripHeredocs(text) {
  if (!text.includes("<<")) return text;
  const out = [];
  let term = null;
  let dashed = false;
  for (const line of text.split("\n")) {
    if (term) {
      if ((dashed ? line.replace(/^\t+/, "") : line) === term) term = null;
      continue;
    }
    out.push(line);
    const m = line.match(/(?<!<)<<(?!<)(-?)\s*(["']?)([A-Za-z_][\w.-]*)\2/);
    if (m) { term = m[3]; dashed = m[1] === "-"; }
  }
  return out.join("\n");
}

// Split a command at top-level shell separators (&&, ||, ;, |, single & and
// newline) with quote awareness: a separator inside '…' or "…" (or escaped)
// is argument text, not a boundary — `git commit -m "a; claude -p b"` is one
// sub-command whose executable is git. A `#` at word start opens a comment
// (skipped to end of line), so an apostrophe in `# can't wait` never opens a
// phantom quote that would swallow the next line's dispatch.
function splitTopLevel(text) {
  const parts = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      cur += c;
      if (c === "\\" && quote === '"' && i + 1 < text.length) cur += text[++i];
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; cur += c; continue; }
    if (c === "\\") { cur += c; if (i + 1 < text.length) cur += text[++i]; continue; }
    if (c === "#" && (cur === "" || /\s$/.test(cur))) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
      continue;
    }
    if (c === "&" || c === "|" || c === ";" || c === "\n") {
      parts.push(cur);
      cur = "";
      if ((c === "&" || c === "|") && text[i + 1] === c) i++;
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  return parts;
}

// Count agent-launcher invocations in a product's shell history. Heredoc
// bodies are dropped, then each command splits at top-level separators
// (quote-aware) and the matcher sees the executable position of each
// sub-command: leading subshell/brace openers and control-flow keywords
// (`(cd x && claude -p y)`, `do claude -p "$f"`) are transparent, as are env
// assignments. Launchers behind a wrapper (npx/sudo/time) or inside $()
// substitutions are still NOT counted — dispatchCommands is a lower bound,
// consistent with the toolCount note below.
function* subCommands(cmds) {
  for (const cmd of cmds) {
    for (const raw of splitTopLevel(stripHeredocs(String(cmd)))) {
      yield raw
        .trim()
        .replace(/^[({\s]+/, "")
        .replace(/^(?:do|then|else)\s+/, "")
        .replace(ENV_ASSIGN_RE, "");
    }
  }
}

export function* shellExecutables(cmd) {
  const wrapper = /^(?:sudo|env|timeout\s+\d+)\s+/;
  for (let part of subCommands([cmd])) {
    while (wrapper.test(part)) part = part.replace(wrapper, "").replace(ENV_ASSIGN_RE, "");
    const word = part.match(/^(?:"([^"]+)"|'([^']+)'|([^\s"'=]+))(?=\s|$)/);
    if (word) yield (word[1] ?? word[2] ?? word[3]).split(/[\\/]/).at(-1).replace(/\.exe$/i, "");
  }
}

function countDispatch(cmds) {
  let n = 0;
  for (const part of subCommands(cmds)) if (AGENT_LAUNCHER_RE.test(part)) n++;
  return n;
}

// Landing signals read at the executable of each sub-command, so a mention in
// echo, grep or a commit message is text, not a commit or a check. Whether a
// check passed is not in the logs: checksRun means one was run.
const GIT = String.raw`^git(?:\s+-[Cc]\s+\S+)*\s+`;
const COMMIT_RE = new RegExp(GIT + String.raw`commit\b`);
const REVERT_RE = new RegExp(GIT + String.raw`(?:revert\b|reset\s+--hard\b|checkout\s+--(?:\s|$))`);
const CHECK_RE = /^(?:npx\s+)?(?:eslint|tsc|playwright)\b|^(?:npm|pnpm)\s+(?:run\s+)?(?:build|test|typecheck)\b/;

function landingOf(cmds) {
  let commits = 0, reverts = 0, checksRun = false;
  for (const part of subCommands(cmds)) {
    if (COMMIT_RE.test(part)) commits++;
    if (REVERT_RE.test(part)) reverts++;
    if (CHECK_RE.test(part)) checksRun = true;
  }
  return { commits, reverts, checksRun };
}

// A later checkout can connect two earlier histories, so join ids before counting sessions.
function productKeys(products) {
  const parent = new Map();
  const first = new Map();
  function key(id) {
    let k = id;
    while (parent.has(k)) k = parent.get(k);
    if (k !== id) parent.set(id, k);
    return k;
  }
  for (const { id, rootCommits } of products) {
    if (!validRootCommits(rootCommits)) continue;
    for (const hash of rootCommits) {
      if (!first.has(hash)) {
        first.set(hash, id);
        continue;
      }
      const a = key(id), b = key(first.get(hash));
      if (a < b) parent.set(b, a);
      if (b < a) parent.set(a, b);
    }
  }
  return key;
}

export function delegatedEvidence(session, product) {
  const cmds = [];
  const edits = new Set();
  for (const m of session.messages ?? []) {
    for (const u of m.toolUses ?? []) {
      if (u.cmd) cmds.push(u.cmd);
      if (!u.path || !MUTATION.has(u.name)) continue;
      const path = checkoutPath(u.path, product.checkout, session.cwdRedacted) ?? posix.normalize(u.path);
      edits.add(createHash("sha256").update(path).digest("hex"));
    }
  }
  const { commits, checksRun } = landingOf(cmds);
  return { commits, checksRun, edits: [...edits] };
}

const AUTOMATION_MIN_RUNS = 10;

function headlessWork(runs) {
  const frequencies = new Map();
  let count = 0;
  for (const { promptKey } of runs) {
    if (!promptKey) continue;
    const n = (frequencies.get(promptKey) ?? 0) + 1;
    frequencies.set(promptKey, n);
    if (n === AUTOMATION_MIN_RUNS) count++;
  }
  const work = {};
  const edits = new Set();
  if (count) work.automations = { count, runs: 0, from: null, to: null };
  for (const run of runs) {
    let group = work.automations;
    if ((frequencies.get(run.promptKey) ?? 0) < AUTOMATION_MIN_RUNS) {
      group = work.delegated ??= { runs: 0, from: null, to: null, commits: 0, checksRun: false, editedFiles: 0 };
      group.commits += run.commits;
      group.checksRun ||= run.checksRun;
      for (const hash of run.edits) edits.add(hash);
      group.editedFiles = edits.size;
    }
    group.runs++;
    const from = month(run.from), to = month(run.to);
    if (from && (!group.from || from < group.from)) group.from = from;
    if (to && (!group.to || to > group.to)) group.to = to;
  }
  return work;
}

export function buildDigest(parsed) {
  const products = new Map();
  const roots = new Map();
  const at = (s) => `${s.machine ?? ""}\0${s.cwdKey || s.cwdRaw || s.cwdRedacted || ""}`;

  for (const s of parsed.sessions) {
    if (isEphemeralSession(s)) continue;
    // A session from another machine carries its product, resolved on the
    // disk that holds its folder; the same path on two machines is two folders.
    const folder = at(s);
    if (!products.has(folder)) products.set(folder, s.product ?? resolveProduct(s.cwdRaw, s.cwdRedacted, roots));
  }

  // Headless runs join the same product keys before counting recurring prompts.
  const runProducts = (parsed.headlessRuns ?? []).map((r) => r.product).filter(Boolean);
  const keyOf = productKeys([...products.values(), ...runProducts]);
  const byRepo = new Map();
  function projectFor(product) {
    const key = keyOf(product.id);
    if (!byRepo.has(key)) {
      byRepo.set(key, {
        repo: product.label, root: product.root ?? null, inRepo: !product.id.startsWith("path:"),
        labelTs: -Infinity, rootTs: -Infinity,
        cwds: [], sessions: 0, userMessages: 0, prompts: [],
        toolHist: {}, areas: {}, exts: {}, cmds: [], webQueries: [], sources: {}, sourceSpans: {},
        delegation: 0, planning: 0, firstTs: null, lastTs: null, depTech: new Set(),
      });
    }
    return byRepo.get(key);
  }
  for (const s of parsed.sessions) {
    const product = products.get(at(s));
    if (!product) continue;
    // Tool paths still contain the redacted folder name.
    const areaKey = !product.checkout && s.cwdRedacted ? repoKey(s.cwdRedacted) : product.label;
    const p = projectFor(product);
    for (const t of product.depTech ?? []) p.depTech.add(t);
    if (s.cwdRaw && !p.cwds.includes(s.cwdRaw)) p.cwds.push(s.cwdRaw);
    p.sessions++;
    // Which tool produced this session. mergeSources guarantees the tag for
    // everything the shipped adapters emit; "unknown" is the honest bucket for
    // hand-built bundles and never counts as a distinct CLI (see toolCount).
    const src = s.source || "unknown";
    p.sources[src] = (p.sources[src] || 0) + 1;
    let latest = ms(s.lastTs ?? s.firstTs);
    if (!Number.isFinite(latest)) latest = -Infinity;
    for (const m of s.messages) {
      const t = ms(m.ts);
      if (Number.isFinite(t)) {
        if (t > latest) latest = t;
        if (!p.firstTs || t < p.firstTs) p.firstTs = t;
        if (!p.lastTs || t > p.lastTs) p.lastTs = t;
        // Per-source activity span, to tell concurrent fan-out apart from a
        // sequential migration between tools (see toolOverlap below).
        const span = p.sourceSpans[src] || (p.sourceSpans[src] = { first: t, last: t });
        if (t < span.first) span.first = t;
        if (t > span.last) span.last = t;
      }
      if (m.role === "user" && m.textRedacted.trim()) {
        p.userMessages++;
        p.prompts.push({
          ts: Number.isFinite(t) ? t : Infinity, sessionId: String(s.sessionId ?? ""),
          text: m.textRedacted.trim().replace(/\s+/g, " "),
        });
      }
      for (const u of m.toolUses) {
        p.toolHist[u.name] = (p.toolHist[u.name] || 0) + 1;
        const prim = primitiveOf(u.name);
        if (prim === "delegation") p.delegation++;
        if (prim === "planMode" || u.name === "TodoWrite") p.planning++;
        const area = !u.path ? null : product.checkout ? toAreaIn(u.path, product.checkout, s.cwdRedacted) : toArea(u.path, areaKey);
        if (area) p.areas[area] = (p.areas[area] || 0) + 1;
        if (u.path) { const e = fileExt(u.path); if (e) p.exts[e] = (p.exts[e] || 0) + 1; }
        if (u.cmd) p.cmds.push(u.cmd);
        const wq = webQuery(u);
        if (wq) p.webQueries.push(wq);
      }
    }
    if (latest > p.labelTs || (latest === p.labelTs && product.label < p.repo)) {
      p.repo = product.label;
      p.labelTs = latest;
    }
    if (product.root && (latest > p.rootTs || (latest === p.rootTs && (!p.root || product.root < p.root)))) {
      p.root = product.root;
      p.rootTs = latest;
    }
  }

  for (const run of parsed.headlessRuns ?? []) {
    if (!run.product) continue;
    const p = projectFor(run.product);
    (p.runs ??= []).push(run);
    if (!p.sessions) {
      const latest = run.to ? ms(run.to) : -Infinity;
      if (latest > p.labelTs || (latest === p.labelTs && run.product.label < p.repo)) {
        p.repo = run.product.label;
        p.labelTs = latest;
      }
    }
  }

  // Ties broken by the product id, never by which session came first: the
  // representative pick takes the first of equal scores.
  const projects = [...byRepo.entries()]
    .sort(([ka, a], [kb, b]) => b.sessions - a.sessions || (ka < kb ? -1 : ka > kb ? 1 : 0))
    .map(([, p]) => p)
    .map((p) => {
      const mutations = Object.entries(p.toolHist).filter(([k]) => MUTATION.has(k)).reduce((n, [, v]) => n + v, 0);
      const research = Object.entries(p.toolHist).filter(([k]) => RESEARCH.has(k)).reduce((n, [, v]) => n + v, 0);
      const topAreas = Object.entries(p.areas).sort((a, b) => b[1] - a[1]).slice(0, 12);
      const cmdsText = p.cmds.join(" \n ");
      const { commits, reverts, checksRun } = landingOf(p.cmds);
      const designQueries = p.webQueries.filter((q) => DESIGN_RE.test(q)).length;
      // First cluster cwd that still exists — a deleted first worktree must not
      // disable dependency detection for the whole cluster.
      const cwdRaw = resolveCwd(p.cwds);
      const dispatchCommands = countDispatch(p.cmds);
      const knownTools = Object.keys(p.sources).filter((k) => k !== "unknown");
      const knownSpans = Object.entries(p.sourceSpans)
        .filter(([k]) => k !== "unknown")
        .map(([, v]) => v);
      let toolOverlap = null;
      if (knownTools.length >= 2 && knownSpans.length >= 2) {
        toolOverlap = knownSpans.some((a, i) =>
          knownSpans.slice(i + 1).some((b) => a.first <= b.last && b.first <= a.last));
      }
      const ctx = {
        mutations, designQueries,
        researchToMutation: mutations ? +(research / mutations).toFixed(2) : null,
        firstTs: p.firstTs, lastTs: p.lastTs,
        areasText: topAreas.map(([a]) => a).join(" "),
        delegation: p.delegation,
      };
      return {
        repo: p.repo,
        cwdRaw, // local-only; first existing cwd in the cluster
        root: p.root, // local-only; the main repository, for enrichment
        inRepo: p.inRepo, // local-only; a git repository, not a loose folder
        type: classify(ctx),
        // Null when no message carried a timestamp — never the epoch. A
        // fabricated "1970-01" is a claimed date the logs can't back.
        firstTs: p.firstTs, lastTs: p.lastTs,
        from: p.firstTs ? month(new Date(p.firstTs).toISOString()) : null,
        to: p.lastTs ? month(new Date(p.lastTs).toISOString()) : null,
        sessions: p.sessions,
        ...(p.runs ? headlessWork(p.runs) : {}),
        userMessages: p.userMessages,
        // Code-volume signal for representative selection (edits/writes landed).
        mutations,
        topAreas: Object.fromEntries(topAreas),
        tech: [...new Set([...detectStack({ cwdRaw, root: p.root, exts: p.exts, cmdsText }), ...p.depTech])],
        landing: {
          checksRun,
          commits, reverts,
          revertChurn: revertChurn(commits, reverts),
        },
        delegation: p.delegation,
        // Orchestration, three components together: delegating WITHIN a session
        // (sub-agent Task calls), fanning out ACROSS CLIs (distinct tools in one
        // product), and dispatching agent processes (launcher commands). Carried
        // as one object so the narrative input sees all three, not just fan-out.
        // Framework-agnostic. The counts DESCRIBE; nothing ranks (ADR-001).
        //
        // toolCount counts distinct KNOWN tools ("unknown" is honest bucketing
        // for an untagged session, not a distinct CLI — the rest of the
        // pipeline would call the same session claude-code, and a tag can't
        // manufacture fan-out). toolOverlap tells concurrent fan-out apart
        // from sequential migration: true when at least two known tools'
        // activity spans intersect, false when their eras are disjoint (the
        // candidate switched tools, nothing orchestrated anything), null when
        // fewer than two spans exist to compare.
        //
        // NOTE: every count is a LOWER BOUND. Under single-source capture
        // every session is tagged with the one tool that was ingested, so
        // toolCount is pinned at 1 until a second source lands — absence of
        // fan-out here is never evidence that no fan-out happened, only that
        // one tool was read.
        orchestration: p.sessions ? {
          delegation: p.delegation,
          tools: p.sources,
          toolCount: Math.max(knownTools.length, 1),
          toolOverlap,
          dispatchCommands,
        } : null,
        researchToMutation: ctx.researchToMutation,
        learningTopics: [...new Set(p.webQueries)].slice(0, 12),
        promptSamples: samplePrompts(p.prompts),
      };
    });

  return { source: parsed.source, projectCount: projects.length, projects };
}

function samplePrompts(prompts, max = 8, cap = 300) {
  const sub = prompts.filter(({ text }) => text.split(/\s+/).length >= 3 && !text.startsWith("<task-notification>") && !text.startsWith("Your task is to create a detailed summary"));
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  sub.sort((a, b) => compare(a.ts, b.ts) || compare(a.sessionId, b.sessionId) || compare(a.text, b.text));
  if (sub.length <= max) return sub.map((p) => p.text.slice(0, cap));
  const step = sub.length / max;
  return Array.from({ length: max }, (_, i) => sub[Math.floor(i * step)].text.slice(0, cap));
}

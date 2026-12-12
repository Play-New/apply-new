// Submission to the Play New intake endpoint.
//
// The candidate generates the profile FIRST (saved locally), then submits as a
// second, explicit step. We post the checked profile plus any artifact files
// the candidate attached. The endpoint URL is configurable so this works
// against staging/prod/local without recompiling.

import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import { BACKENDS } from "./adapters/opencode.mjs";
import { connectedCounts } from "./agentic-literacy.mjs";
import { AI_MODES } from "./ai-relationship.mjs";
import { STATUSES } from "./contact.mjs";
import { dayKeyFor } from "./days.mjs";
import { labelVocabulary, PROJECT_TYPES, REVERT_CHURN } from "./digest.mjs";
import { DISTRIBUTION_SHAPES } from "./distribution.mjs";
import { CADENCES, SESSION_SHAPES } from "./intensity.mjs";
import { CAPTURE_LEVELS, COGNITIVE_TAGS, INCLUDED_BY, logChecks, PROFILE_SCHEMA } from "./profile.mjs";
import { DELTA_DIRECTIONS, DELTA_FORMATS, DELTA_METRICS, THEME_NAMES } from "./trajectory.mjs";

// Play New intake lives inside the play-new-dashboard at /api/apply on the
// canonical host. Override via PLAYNEW_INTAKE_URL or --endpoint for staging/local.
const DEFAULT_ENDPOINT = "https://dashboard.playnew.com/api/apply";
const DEADLINE_MS = 60_000;
const MAX_ATTACHMENT = 10 * 1024 * 1024;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const number = (v) => Number.isFinite(v) ? v : undefined;
const boolean = (v) => typeof v === "boolean" ? v : undefined;
const text = (v) => typeof v === "string" ? v : undefined;
const oneOf = (values) => (v) => values.includes(v) ? v : undefined;
const matching = (re) => (v) => typeof v === "string" && re.test(v) ? v : undefined;
const nullable = (shape) => (v) => v === null ? null : applyShape(v, shape);

// Undefined drops a field or array entry because null can be a valid value.
function applyShape(value, shape, parent) {
  if (typeof shape === "function") return shape(value, parent);
  if (Array.isArray(shape)) {
    if (!Array.isArray(value)) return undefined;
    return value.map((item) => applyShape(item, shape[0])).filter((item) => item !== undefined);
  }
  if (!isObject(value)) return undefined;
  const out = {};
  for (const [key, child] of Object.entries(shape)) {
    if (!Object.hasOwn(value, key)) continue;
    const field = applyShape(value[key], child, value);
    if (field !== undefined) out[key] = field;
  }
  return out;
}

function timezone(v) {
  if (typeof v !== "string") return undefined;
  try {
    dayKeyFor(v);
    return v;
  } catch {
    return undefined;
  }
}

// A link artifact leaves as is; a file artifact leaves as its file name only,
// never its local path.
function artifactOut(a) {
  if (!isObject(a)) return null;
  const label = text(a.label) ?? null;
  if (a.type === "url" && text(a.url) && URL.canParse(a.url)) return { type: "url", url: a.url, label };
  if (a.type === "file" && text(a.path)) return { type: "file", name: basename(a.path.replaceAll("\\", "/")), label };
  return null;
}

// Per-source session counts: a new adapter adds its source name here, or its count is dropped.
const TOOLS = ["claude-code", "opencode", "codex", "pi", "cursor", "kimi", "antigravity", "gemini", "unknown"];
const timestamp = matching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
const month = nullable(matching(/^\d{4}-(0[1-9]|1[0-2])$/));
const span = { from: month, to: month };
const unattributed = { total: number, temporaryFolder: number };
const tech = [oneOf(labelVocabulary())];
const narrative = nullable(text);
const type = [oneOf(PROJECT_TYPES)];
const headless = {
  delegated: { runs: number, ...span, commits: number, checksRun: boolean, editedFiles: number },
  automations: { count: number, runs: number, ...span },
};
const half = {
  sessions: number, medianPromptWords: nullable(number), delegationRate: number,
  researchToMutation: nullable(number), verificationRate: number,
};

// The fields that may leave, level by level. Anything else in candidate.json,
// added by hand or by the model, stays on the machine.
const PAYLOAD = {
  schema: text, generatedAt: timestamp,
  contact: { name: text, email: text, city: text, status: oneOf(STATUSES) },
  window: { from: timestamp, to: timestamp, days: number },
  volume: {
    products: number, sessions: number, sessionsRead: number, unattributed, instructions: number,
    subagentSessions: number, machines: number,
  },
  sources: [{
    source: oneOf(TOOLS), captureLevel: oneOf(CAPTURE_LEVELS), sessions: number, attributed: number,
    unattributed, window: nullable(span), backend: oneOf(BACKENDS), headless: number, subagentSessions: number,
  }],
  summary: narrative,
  // Domain counts come from the model's grouping and cannot be re-derived.
  domains: [{ label: text, note: narrative }],
  projects: [{
    id: matching(/^p[1-9]\d*$/), selected: boolean, type, domain: narrative, span, sessions: number,
    did: narrative, whyRepresentative: narrative, tech,
    landing: { checksRun: boolean, commits: number, reverts: number, revertChurn: oneOf(REVERT_CHURN) },
    ...headless,
    metrics: {
      researchToMutation: nullable(number), delegation: number,
      orchestration: nullable({
        delegation: number, toolCount: number, toolOverlap: nullable(boolean), dispatchCommands: number,
        tools: Object.fromEntries(TOOLS.map((source) => [source, number])),
      }),
    },
    artifact: artifactOut,
  }],
  otherProjects: [{ type, span, sessions: number, includedBy: oneOf(INCLUDED_BY), ...headless }],
  cognitive: { tags: [oneOf(COGNITIVE_TAGS)], narrative },
  aiRelationship: nullable({
    mode: oneOf(AI_MODES), directing: number, coThinking: number, narrative,
  }),
  agenticLiteracy: nullable({
    uses: {
      subagentDelegations: number, taskTrackingEvents: number, builtinSlashInvocations: number,
      customSkillsCommands: { distinct: number, invocations: number },
      publicMcp: { servers: number, calls: number }, customMcp: { servers: number, tools: number, calls: number },
      headlessRuns: { runs: number, folders: number, peakParallel: number },
      agentMessages: number, skillInvocations: number, backgroundTasks: number, workflows: number,
    },
    builds: { skillsAuthored: number, commandsAuthored: number, agentsAuthored: number, hooksEdited: number, projectMemoryFiles: number },
    designs: { plansFirst: number, subtaskTracking: number, clarifies: number }, narrative,
  }),
  intensity: nullable({
    observedDays: number, activeDays: number, activeDaysRatio: number, medianSessionsPerActiveDay: number,
    medianSessionToolCalls: number, longestStreak: number, peakDayToolCalls: number,
    cadence: oneOf(CADENCES), sessionShape: oneOf(SESSION_SHAPES), timezone, narrative,
  }),
  distribution: nullable({
    products: number, sessions: number, meanSessionsPerProduct: number, medianSessionsPerProduct: number,
    top3Share: number, multiWeekProducts: number, multiWeekShare: number, shape: oneOf(DISTRIBUTION_SHAPES), narrative,
  }),
  trajectory: nullable({
    shifts: nullable({
      available: boolean, midpoint: matching(/^\d{4}-\d\d-\d\d$/), early: half, late: half,
      deltas: [{
        metric: oneOf(DELTA_METRICS), format: oneOf(DELTA_FORMATS), early: nullable(number), late: nullable(number),
        dir: oneOf(DELTA_DIRECTIONS),
      }],
    }),
    topics: [{
      quarter: matching(/^\d{4}-Q[1-4]$/),
      themes: [{ name: oneOf(THEME_NAMES), count: number }],
    }],
    newVocabulary: [text], narrative, principlesAdopted: [{ when: month, text }],
  }),
  stackAdopted: tech,
  groundedness: nullable({ score: nullable(number), supported: number, total: number }),
  authenticity: {
    score: nullable(number), manifestHash: nullable(matching(/^[a-f0-9]{64}$/)), note: text,
    checks: (checks, auth) => Array.isArray(checks) ? logChecks(auth) : undefined,
  },
  connectedTools: (tools) => isObject(tools) ? connectedCounts(tools) : undefined,
};

// The exact JSON that leaves the machine, as one pure step — shared by the
// real POST and `submit --dry-run`, so what the candidate inspects IS what is
// sent. Does not mutate its input. repoLabel never leaves: it is the
// candidate's own directory name, for local curation only.
export function buildPayload(profile) {
  if (profile.schema !== PROFILE_SCHEMA) throw new Error(`expected schema ${PROFILE_SCHEMA}, got ${profile.schema}`);
  if (!text(profile.contact?.email)) throw new Error("missing contact.email: regenerate the profile with all fields");
  return applyShape(profile, PAYLOAD);
}

// The bytes of an attached file, or a reason it will not be sent: only a
// regular file, not a dotfile (checked on the real path too, so a link to .env
// is refused), under the size cap.
export function readAttachment(path) {
  let real;
  try {
    real = realpathSync(path);
  } catch {
    return { error: `${path}: not found` };
  }
  if (basename(path).startsWith(".") || basename(real).startsWith(".")) return { error: `${path}: hidden files are never sent` };
  const st = statSync(real);
  if (!st.isFile()) return { error: `${path}: not a regular file` };
  if (st.size > MAX_ATTACHMENT) return { error: `${path}: larger than 10 MB` };
  return { bytes: readFileSync(real) };
}

export function endpointFor(endpoint) {
  return checkedEndpoint(new URL(endpoint || process.env.PLAYNEW_INTAKE_URL || DEFAULT_ENDPOINT));
}

function checkedEndpoint(url) {
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error(`refusing to send the profile to ${url.origin}: a remote endpoint must use https`);
  }
  return url;
}

export function destinationLabel(url) {
  return url.href === DEFAULT_ENDPOINT ? `Play New (${url.host})` : `${url.host} (not Play New's intake)`;
}

// profile: the object submit checked, never re-read from disk, so an edit
// made while the checks ran cannot leave unchecked.
export async function submitProfile(profile, { endpoint } = {}) {
  const url = endpoint instanceof URL ? checkedEndpoint(endpoint) : endpointFor(endpoint);
  const payload = buildPayload(profile);
  const form = new FormData();
  form.append("profile", new Blob([JSON.stringify(payload)], { type: "application/json" }), "candidate.json");

  for (const p of profile.projects || []) {
    const a = p.artifact;
    if (a?.type !== "file" || !a.path) continue;
    const { bytes, error } = readAttachment(a.path);
    if (error) throw new Error(`attachment for ${p.id}: ${error}`);
    form.append(`artifact_${p.id}`, new Blob([bytes]), basename(a.path));
  }

  const res = await fetch(url, { method: "POST", body: form, signal: AbortSignal.timeout(DEADLINE_MS) });
  if (!res.ok) throw new Error(`submit failed ${res.status}: ${await res.text()}`);
  return await res.json().catch(() => ({ status: "ok" }));
}

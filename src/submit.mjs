// Submission to the Play New intake endpoint.
//
// The candidate generates the profile FIRST (saved locally), then submits as a
// second, explicit step. We post the checked profile plus any artifact files
// the candidate attached. The endpoint URL is configurable so this works
// against staging/prod/local without recompiling.

import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import { connectedCounts } from "./agentic-literacy.mjs";
import { logChecks } from "./profile.mjs";

// Play New intake lives inside the play-new-dashboard at /api/apply on the
// canonical host. Override via PLAYNEW_INTAKE_URL or --endpoint for staging/local.
const DEFAULT_ENDPOINT = "https://dashboard.playnew.com/api/apply";
const DEADLINE_MS = 60_000;
const MAX_ATTACHMENT = 10 * 1024 * 1024;

// The fields that may leave, level by level. Anything else in candidate.json,
// added by hand or by the model, stays on the machine.
const TOP = ["schema", "generatedAt", "contact", "window", "volume", "sources", "summary", "domains", "projects",
  "otherProjects", "cognitive", "aiRelationship", "agenticLiteracy", "intensity", "distribution", "trajectory",
  "stackAdopted", "groundedness"];
const DISTRIBUTION = ["products", "sessions", "meanSessionsPerProduct", "medianSessionsPerProduct",
  "top3Share", "multiWeekProducts", "multiWeekShare", "shape", "narrative"];
const AUTHENTICITY = ["score", "manifestHash", "note"];
const CONTACT = ["name", "email", "city", "status"];
// Domain counts come from the model's grouping and cannot be re-derived.
const DOMAIN = ["label", "note"];
const PROJECT = ["id", "selected", "type", "domain", "span", "sessions", "did", "whyRepresentative", "tech", "landing"];
const METRICS = ["researchToMutation", "delegation"];
const ORCHESTRATION = ["delegation", "toolCount", "toolOverlap", "dispatchCommands"];
// Per-source session counts: a new adapter adds its source name here, or its count is dropped.
const TOOLS = ["claude-code", "opencode", "codex", "pi", "cursor", "kimi", "antigravity", "gemini", "unknown"];
const OTHER = ["type", "span", "sessions", "includedBy"];
const DELEGATED = ["runs", "from", "to", "commits", "checksRun", "editedFiles"];
const AUTOMATIONS = ["count", "runs", "from", "to"];

const pick = (o, keys, accept = () => true) => {
  if (!o || typeof o !== "object") return o ?? null;
  const out = {};
  for (const k of keys) if (k in o && accept(o[k])) out[k] = structuredClone(o[k]);
  return out;
};

function metricsOut(m) {
  const out = pick(m, METRICS, (v) => v === null || Number.isFinite(v));
  const o = m.orchestration;
  if (o === null) out.orchestration = null;
  else if (o && typeof o === "object") {
    out.orchestration = pick(o, ORCHESTRATION, (v) => v === null || typeof v === "boolean" || Number.isFinite(v));
    if (o.tools && typeof o.tools === "object") out.orchestration.tools = pick(o.tools, TOOLS, Number.isFinite);
  }
  return out;
}

function projectOut(p, fields) {
  const out = pick(p, fields);
  if (p.delegated && typeof p.delegated === "object") out.delegated = pick(p.delegated, DELEGATED);
  if (p.automations && typeof p.automations === "object") out.automations = pick(p.automations, AUTOMATIONS);
  return out;
}

// A link artifact leaves as is; a file artifact leaves as its file name only,
// never its local path.
function artifactOut(a) {
  if (!a || typeof a !== "object") return null;
  if (a.type === "url") return { type: "url", url: String(a.url ?? ""), label: a.label ?? null };
  if (a.type === "file" && a.path) return { type: "file", name: basename(String(a.path)), label: a.label ?? null };
  return null;
}

// The exact JSON that leaves the machine, as one pure step — shared by the
// real POST and `submit --dry-run`, so what the candidate inspects IS what is
// sent. Does not mutate its input. repoLabel never leaves: it is the
// candidate's own directory name, for local curation only.
export function buildPayload(profile) {
  if (profile.schema !== "playnew-profile/v1") throw new Error(`expected schema playnew-profile/v1, got ${profile.schema}`);
  if (!profile.contact?.email) throw new Error("missing contact.email: regenerate the profile with all fields");
  const payload = pick(profile, TOP);
  if (profile.window) payload.window = pick(profile.window, ["from", "to", "days"]);
  if (profile.distribution) payload.distribution = pick(profile.distribution, DISTRIBUTION);
  payload.contact = pick(profile.contact, CONTACT);
  if ("authenticity" in profile) {
    payload.authenticity = pick(profile.authenticity, AUTHENTICITY);
    if (profile.authenticity?.checks) payload.authenticity.checks = logChecks(profile.authenticity);
  }
  if (profile.connectedTools) payload.connectedTools = connectedCounts(profile.connectedTools);
  if (Array.isArray(profile.domains)) payload.domains = profile.domains.map((d) => pick(d, DOMAIN));
  if (Array.isArray(profile.projects)) {
    payload.projects = profile.projects.map((p) => {
      const out = projectOut(p, PROJECT);
      if (p.metrics && typeof p.metrics === "object") out.metrics = metricsOut(p.metrics);
      if ("artifact" in p) out.artifact = artifactOut(p.artifact);
      return out;
    });
  }
  if (Array.isArray(profile.otherProjects)) payload.otherProjects = profile.otherProjects.map((o) => projectOut(o, OTHER));
  return payload;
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

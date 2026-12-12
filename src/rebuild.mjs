// Submit sends numbers from code, never from the file: the profile is rebuilt
// from the logs as they are now, keeping only what the candidate authored —
// the prose, the choice of representative projects and the artifacts.
import { windowParsed } from "./window.mjs";
import { computeFingerprint } from "./fingerprint.mjs";
import { computeForensics } from "./forensics.mjs";
import { buildDigest } from "./digest.mjs";
import { assembleProfile, summarizeSources } from "./profile.mjs";
import { buildTrajectory } from "./trajectory.mjs";
import { assessGroundedness } from "./groundedness.mjs";
import { computeAiRelationship } from "./ai-relationship.mjs";
import { computeAgentUsage } from "./agentic-literacy.mjs";
import { computeIntensity } from "./intensity.mjs";
import { computeDistribution } from "./distribution.mjs";

// The prose of a profile, in the shape assembleProfile reads from a narrative.
// Project prose is keyed by repoLabel, since ids are reassigned on rebuild.
function proseOf(profile) {
  const t = profile.trajectory ?? {};
  return {
    summary: profile.summary ?? null,
    domains: profile.domains ?? [],
    cognitive: { narrative: profile.cognitive?.narrative ?? null },
    ai_relationship: { narrative: profile.aiRelationship?.narrative ?? null },
    agentic_literacy: { narrative: profile.agenticLiteracy?.narrative ?? null },
    intensity: { narrative: profile.intensity?.narrative ?? null },
    distribution: { narrative: profile.distribution?.narrative ?? null },
    trajectory: { narrative: t.narrative ?? null, principles_adopted: t.principlesAdopted ?? [], vocabulary_adopted: t.newVocabulary ?? [] },
  };
}

export function rebuildFromLogs(profile, parsed, { tz, github }) {
  parsed = windowParsed(parsed, profile.window);
  const rows = new Map((profile.projects ?? []).filter((p) => p.repoLabel).map((p) => [p.repoLabel, p]));
  const taken = new Set();
  const projects = buildDigest(parsed).projects.map((p) => {
    const selected = rows.has(p.repo) && !taken.has(p.repo);
    if (selected) taken.add(p.repo);
    return { ...p, selected };
  });
  const narrative = proseOf(profile);
  narrative.projects = projects.filter((p) => p.selected).map((p, i) => {
    const row = rows.get(p.repo);
    return { id: `p${i + 1}`, domain: row.domain, did: row.did, why_representative: row.whyRepresentative };
  });
  const fingerprint = computeFingerprint(parsed, { tz });
  const args = {
    window: parsed.window,
    contact: profile.contact,
    projects,
    narrative,
    fingerprint,
    forensics: computeForensics(parsed),
    manifestHash: fingerprint.manifest.bundleHash,
    trajectory: buildTrajectory(parsed),
    aiRelationship: computeAiRelationship(parsed),
    ...computeAgentUsage(parsed, github),
    intensity: computeIntensity(parsed, { tz }),
    distribution: computeDistribution(projects, parsed.window),
    sources: summarizeSources(parsed),
    machines: parsed.machines,
  };
  const draft = assembleProfile(args);
  const out = assembleProfile({ ...args, groundedness: assessGroundedness(draft) });
  for (const p of out.projects) p.artifact = rows.get(p.repoLabel)?.artifact ?? null;
  return out;
}

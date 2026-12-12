// Practice intensity: how deeply Claude is embedded in the candidate's daily
// workflow. Pure counts from session timestamps and message volumes — no PII.
//
// Five signals, all deterministic:
//   - activeDays / observedDays / activeDaysRatio
//   - medianSessionsPerActiveDay
//   - medianSessionToolCalls (proxy for session depth)
//   - longestStreak (consecutive active days)
//   - peakDayToolCalls
//
// A daily-driver candidate ends up around: ≥60% active days, ≥1 session/day
// median, ≥30 tool calls median session, ≥10 day streak. An occasional user
// looks the opposite on all five.
//
// activeDays uses the SHARED definition in src/days.mjs (message-activity days,
// no interpolation) so it can never diverge from the fingerprint. The timezone
// the days are bucketed in is recorded on the result so the count reproduces.

import { activeDayKeys, dayKeyFor, DEFAULT_TZ } from "./days.mjs";
import { median } from "./stats.mjs";
import { DAY_MS, WINDOW_DAYS } from "./window.mjs";

const CADENCE = { occasional: "occasional", weekly: "weekly", regular: "heavy regular", daily: "daily driver" };
const SESSION = { short: "short bursts", focused: "focused sessions", deep: "deep sessions", marathon: "marathon sessions" };
export const CADENCES = Object.freeze(Object.values(CADENCE));
export const SESSION_SHAPES = Object.freeze(Object.values(SESSION));

export function computeIntensity(parsed, { tz = DEFAULT_TZ } = {}) {
  const sessions = parsed?.sessions ?? [];
  if (sessions.length === 0) return null;

  const dayKey = dayKeyFor(tz);

  // Per-session aggregates
  const perSession = [];
  const perDaySessions = new Map(); // active day → # sessions active that day
  const perDayToolCalls = new Map(); // day of the message → tool calls
  const allMsgTs = []; // every message timestamp — the active-day source, shared with the fingerprint

  for (const s of sessions) {
    const start = s.firstTs ? Date.parse(s.firstTs) : null;
    if (!Number.isFinite(start)) continue;
    let toolCalls = 0;
    // A session is "active" on every day it actually had a message — this
    // recovers days spent only continuing an existing session, while leaving
    // genuinely idle days idle (no interpolation across a resume gap).
    const dayHits = new Set();
    for (const m of s.messages ?? []) {
      const n = m.toolUses?.length ?? 0;
      toolCalls += n;
      const mt = m.ts ? Date.parse(m.ts) : NaN;
      if (Number.isFinite(mt)) { allMsgTs.push(mt); dayHits.add(dayKey(mt)); }
      // Calls count on the day they ran; a message without a time falls back
      // to the day the session opened.
      const day = dayKey(Number.isFinite(mt) ? mt : start);
      if (n) perDayToolCalls.set(day, (perDayToolCalls.get(day) ?? 0) + n);
    }
    perSession.push(toolCalls);
    // NO session-open fallback. firstTs can come from a non-message record
    // (system row, file-history snapshot), but the fingerprint counts message
    // timestamps only — so a timestamped, message-empty session must contribute
    // zero active days here too, or the two diverge.
    for (const d of dayHits) perDaySessions.set(d, (perDaySessions.get(d) ?? 0) + 1);
  }
  if (!perSession.length) return null;

  // activeDays via the SHARED definition: the exact call the fingerprint makes,
  // over message timestamps. The two cannot diverge.
  const activeDayKeySet = activeDayKeys(allMsgTs, tz);
  const observedDays = WINDOW_DAYS;
  // Partial dates at both ends can add one calendar date to a rolling window.
  const activeDaysCount = Math.min(activeDayKeySet.size, observedDays);
  const activeDaysRatio = +(activeDaysCount / observedDays).toFixed(2);

  // Median sessions per active day (NOT per observed day — we want the cadence
  // on the days they actually showed up).
  const sessionsPerActiveDay = [...perDaySessions.values()];
  const medianSessionsPerActiveDay = (median(sessionsPerActiveDay) ?? 0);

  // Median session tool calls (proxy for session depth).
  const medianSessionToolCalls = (median(perSession) ?? 0);

  // Longest consecutive-active-days streak.
  const dayStamps = [...activeDayKeySet].sort();
  let longestStreak = 0;
  let currentStreak = 0;
  let prev = null;
  for (const d of dayStamps) {
    const t = Date.parse(d + "T00:00:00Z");
    if (prev != null && (t - prev) === DAY_MS) currentStreak++;
    else currentStreak = 1;
    if (currentStreak > longestStreak) longestStreak = currentStreak;
    prev = t;
  }

  // Peak day by tool calls.
  let peakDayToolCalls = 0;
  for (const v of perDayToolCalls.values()) if (v > peakDayToolCalls) peakDayToolCalls = v;

  // Cadence band — purely for the LLM narrative, not a grade.
  let cadence = CADENCE.occasional;
  if (activeDaysRatio >= 0.6) cadence = CADENCE.daily;
  else if (activeDaysRatio >= 0.3) cadence = CADENCE.regular;
  else if (activeDaysRatio >= 0.1) cadence = CADENCE.weekly;

  let sessionShape = SESSION.short;
  if (medianSessionToolCalls >= 200) sessionShape = SESSION.marathon;
  else if (medianSessionToolCalls >= 50) sessionShape = SESSION.deep;
  else if (medianSessionToolCalls >= 20) sessionShape = SESSION.focused;

  return {
    observedDays,
    activeDays: activeDaysCount,
    activeDaysRatio,
    medianSessionsPerActiveDay,
    medianSessionToolCalls,
    longestStreak: Math.min(longestStreak, observedDays),
    peakDayToolCalls,
    cadence,
    sessionShape,
    timezone: tz, // recorded so activeDays/streak reproduce on any machine
  };
}

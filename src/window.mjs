export const DAY_MS = 86_400_000;
export const WINDOW_DAYS = 28;
const iso = (ms) => new Date(ms).toISOString();

export function fixedWindow(now = Date.now()) {
  return { from: iso(now - WINDOW_DAYS * DAY_MS), to: iso(now), days: WINDOW_DAYS };
}

export function validWindow(window) {
  if (window?.days !== WINDOW_DAYS || typeof window.to !== "string" || !/^\d{4}-/.test(window.to)) return false;
  const end = Date.parse(window.to);
  if (!Number.isFinite(end)) return false;
  const expected = fixedWindow(end);
  return window.to === expected.to && window.from === expected.from;
}

// Apply once after deduplication, before any lens or log check reads the bundle.
export function windowParsed(parsed, window) {
  if (!validWindow(window)) throw new Error("Invalid profile window. Run apply-new prepare again.");
  if (parsed.window === window) return parsed;
  const from = Date.parse(window.from), to = Date.parse(window.to);
  const inside = (t) => t >= from && t <= to;
  const dated = (row) => inside(Date.parse(row.ts));
  const sessions = [];
  const paths = new Set();
  for (const s of parsed.sessions) {
    let first = Infinity, last = -Infinity;
    const messages = s.messages.filter((m) => {
      const t = Date.parse(m.ts);
      if (!inside(t)) return false;
      first = Math.min(first, t);
      last = Math.max(last, t);
      return true;
    });
    if (!messages.length) continue;
    // A known parent outside the window is a boundary, not a missing record.
    const excluded = new Set();
    const kept = [];
    for (const c of s.chain ?? []) {
      if (dated(c)) kept.push(c);
      else if (c.uuid) excluded.add(c.uuid);
    }
    const chain = kept.map((c) => excluded.has(c.parentUuid) ? { ...c, parentUuid: null } : c);
    sessions.push({ ...s, messages, chain, firstTs: iso(first), lastTs: iso(last) });
    for (const file of s.files ?? []) paths.add(s.machine ? `${s.machine}/${file}` : file);
  }
  const files = (parsed.files ?? []).filter((f) => paths.has(f.relPath));
  const headless = {}, headlessRuns = [];
  for (const run of parsed.headlessRuns ?? []) {
    const start = Math.max(from, Date.parse(run.from)), end = Math.min(to, Date.parse(run.to));
    if (!(start <= end)) continue;
    headlessRuns.push({ ...run, from: iso(start), to: iso(end) });
    headless[run.source] = (headless[run.source] ?? 0) + 1;
  }
  const subagentIds = {};
  for (const [source, children] of Object.entries(parsed.subagentIds ?? {})) {
    const ids = children.filter((child) => child.times?.some(inside)).map((child) => child.id);
    if (ids.length) subagentIds[source] = ids;
  }
  const compactionSummaries = (parsed.compactionSummaries ?? []).filter(dated);
  return { ...parsed, window, sessions, files, headless, headlessRuns, subagentIds, compactionSummaries };
}

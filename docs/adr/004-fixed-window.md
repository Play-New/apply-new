# ADR-004 — Every profile covers the same 28 days

- **Status:** Accepted
- **Date:** 2026-12-12
- **Deciders:** Owner
- **Issue:** PLA-2158

## Decision

Freeze the 28 days ending at the start of `prepare` or `generate`. Save the
UTC instants in `out/window.json` for `finalize` and in the profile for submit.
Both endpoints are inclusive. The end instant is also `generatedAt`.

## Context

Claude Code normally deletes transcripts after 30 days. Counting all available
history makes totals depend on retention settings. Four weeks give everyone
the same period and leave 48 hours before the oldest day can expire by default.

## Schema

```mermaid
flowchart LR
  P[prepare or generate] --> W[Save 28-day window]
  W --> F[finalize]
  M[Merge machine exports] --> B[Filter by stored window]
  W --> B
  F --> B
  B --> R[Profile with window]
  R --> S{Submit within 48 hours?}
  S -->|Yes| V[Rebuild with profile window]
  S -->|No or missing window| G[Regenerate]
```

## Consequences

- Keep timestamped messages and summaries in the window. Count a session
  once if it has a message there. Sub-agent hashes travel with message times.
  Keep whole headless runs that overlap and clip their reported spans.
- Compare two 14-day halves. Count continuity across four weeks starting at
  the first instant. Cap active days and streaks at 28 when both edge dates
  carry activity. Project spans still use months.
- GitHub searches use whole UTC dates, including both boundary dates.
  Submit and preview require regeneration for stale or pre-window profiles.

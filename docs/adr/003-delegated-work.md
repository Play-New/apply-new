# ADR-003 — Credit delegated headless work to its product

- **Status:** Accepted
- **Date:** 2026-12-12
- **Deciders:** Owner
- **Issue:** PLA-2147

## Decision

Keep headless runs out of personal sessions. Credit each run in a non-temporary
Git checkout to its product as delegated work. Keep the existing headless totals
for all runs, including those outside repositories and in temporary folders.

## Context

Setting headless runs aside entirely protected the report from treating scripted
prompts as a person's words. It also hid most of the work on a research product
built through `codex exec` in linked worktrees. A product can now appear with
zero personal sessions.

## Schema

```mermaid
flowchart TD
  A[Redacted logs on each machine] --> B[Personal sessions]
  A --> C[Headless runs]
  C --> D[Deduplicate by log hash]
  D --> E[Overall headless statistics]
  D --> F[Non-temporary Git checkouts only]
  F --> G[Delegated counts by product]
  B --> H[Personal evidence by product]
  H --> I[Select and report products]
  G --> I
```

## Consequences

- Each machine checks the working folder, reads the linked worktree's `.git`
  pointer when present and reads the main repository's `.git/config`. The
  product key is the normalized origin or, without one, the main Git root.
  No additional manifest or edited file is needed for delegated work.
- Exports carry run times, repository identity, landing counts and hashes of
  edited paths. A Claude log can contain several runs, so its matching hash
  includes the session ID. Checkout-relative path hashes let machines count
  the same edit once across clones.
- Both project lists can carry `delegated` with `runs`, UTC months `from` and
  `to`, `commits`, `checksRun` and `editedFiles`. A commit is an invocation.
  A check flag records an attempt. Neither implies success.
- For representative selection, two runs weigh as much as one session.
  Commit calls and distinct edited paths add to the selection evidence.
  Recency uses the latest activity in either group. Personal metrics and
  the personal session window stay separate.
- Only counts and the check flag reach the narrative for selected projects.
  Submit rebuilds the counts from the logs, checks that claims stay within
  the evidence and sends only the six fields above for delegated work.

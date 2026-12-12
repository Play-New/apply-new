# ADR-003 — Credit delegated headless work to its product

- **Status:** Accepted
- **Date:** 2026-12-12
- **Deciders:** Owner
- **Issue:** PLA-2147

## Decision

Keep headless runs out of personal sessions. Credit a run to its product only
if it calls a tool in a non-temporary Git checkout. Keep all runs in the
overall headless totals.

After merging machines and joining renamed repositories, count each opening
prompt repeated in at least 10 runs of one product as one scheduled automation
(PLA-2155). All other eligible runs, including those without user text, count
as delegated work. Repetition is a proxy for scheduling. We do not inspect
timers or infer what the agent does.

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
  D --> F[Runs with tool calls in non-temporary Git checkouts]
  F --> J{Same opening prompt in 10+ runs of the joined product?}
  J -->|Yes| K[Automation and run counts by product]
  J -->|No| G[Delegated counts by product]
  B --> H[Personal evidence by product]
  H --> I[Select and report products]
  G --> I
  K --> I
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
- Each machine collapses whitespace in the first redacted user text, replaces
  each digit with 0, trims it and hashes the first 2,000 characters with
  SHA-256. Only the hex digest (`promptKey`) travels between machines.
- Both project lists can carry `delegated` with `runs`, UTC months `from` and
  `to`, `commits`, `checksRun` and `editedFiles`. A commit is an invocation.
  A check flag records an attempt. Neither implies success.
- Both lists can also carry `automations` with `count`, `runs` and UTC months
  `from` and `to`. Each block is absent when it has no runs.
- For representative selection, one automation or two delegated runs weigh
  as much as one session. Only delegated runs add headless commit calls and
  distinct edited paths. Recency uses the latest activity across all three
  groups. Personal metrics and the personal session window stay separate.
- Only counts and the check flag reach the narrative for selected projects.
  Submit rebuilds the counts from the logs, checks that claims stay within
  the evidence and sends only the fields above. Reaching the threshold can
  reduce delegated counts, so an older profile may need regeneration.

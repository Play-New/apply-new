# ADR-002 — A profile from every machine the person works on, and from their GitHub

- **Status:** Proposed (open decisions below; nothing is built yet)
- **Date:** 2026-12-12
- **Deciders:** Rinaldo Festa (proposer)
- **Issue:** PLA-2120

## Decision

Apply New reads more than the machine it runs on. These are proposals; the open decisions
below must be settled before any of them is built.

1. **Many machines, one profile.** On each machine the person works on, `apply-new bundle`
   reads that machine's logs and writes a bundle: the same redacted, counts-only digest that
   `prepare` builds today, with no raw log text. The person copies the bundles to one
   machine. `prepare` and `submit` merge them with the local logs.
2. **Merge rules.** A session is counted once, by its id, even when two machines hold a copy
   (a synced home folder). Products merge by repository identity, not by folder path, so the
   same repository checked out on two machines is one product. The profile's `sources` block
   says how many machines were read and how many sessions each gave, with no host names.
3. **GitHub, opt in.** With `--github`, Apply New uses the person's own `gh` login to read
   counts over the profile's window: pull requests opened, merged and reviewed, and commits
   that carry an agent co-author trailer. Repository names, titles, bodies and diffs never
   reach the profile or the narrative input. Without the flag, no network call is made
   before submit, as today.
4. **Coverage is stated.** A profile read from one machine says so, next to the existing
   "lower bound" note, so a reader does not take one machine for the whole picture.

## Schema

```mermaid
flowchart LR
  subgraph M1[Machine A]
    L1[agent logs] --> B1[bundle: redacted counts]
  end
  subgraph M2[Machine B]
    L2[agent logs] --> B2[bundle: redacted counts]
  end
  GH[GitHub via gh, opt in] --> G[counts only]
  B1 --> MERGE[merge: dedupe sessions by id, products by repository]
  B2 --> MERGE
  G --> MERGE
  MERGE --> P[prepare / finalize]
  P --> S[submit: re-derive, then send]
```

## Context

Many people do not work on one machine. A common setup is a laptop for chat and review and
a remote development box, reached over SSH, where most agent sessions run. Their landed work
lives on GitHub, in personal and organization accounts. Apply New reads only the home folder
of the machine it runs on, so for these people the profile is partial and does not say so.

Seen on a real run on 2026-12-12: the profile came from a laptop while the person's main
development machine is a remote box. Most recent work was missing, and the repositories that
exist only on the remote box could not be resolved: `resolveProduct` finds a repository
through the local disk, so a remote working folder becomes a path-keyed product with no
stack and no landing data.

## Open decisions

These are product and privacy decisions for the owner, taken once on this ADR.

1. **Bundle or remote read.** A bundle keeps "raw logs never leave the machine" literally
   true, and the person can read it before moving it. A remote read over SSH
   (`--remote <host>`) is simpler to use but streams raw logs between the person's machines.
   This ADR proposes the bundle.
2. **Re-derivation at submit.** Rule 3 says every number re-derives from the logs at submit.
   The submitting machine cannot read a remote machine's logs. Options: run `submit` checks
   on each machine and carry a hash of the bundle's manifest; or accept bundle counts as
   claims checked by the remote machine's own consistency screen, and mark them so.
3. **GitHub and determinism.** GitHub data changes after the window ends (a pull request is
   merged later, a repository goes private). Either GitHub counts are pinned to the window
   and stay out of the groundedness pool, or they join it with a tolerance. Rule 4 asks that
   anything read besides the logs is named: this ADR names GitHub.
4. **Organization repositories.** Counts from a private organization's repositories can
   reveal work under contract. Options: personal and public repositories only; or
   organizations the person names, counts only.

## Consequences

- PRIVACY.md and README gain the bundle file, what it holds, and the `--github` read, before
  any code ships.
- `readAllSources` takes many roots per source, or `prepare` takes bundles; one mechanism,
  not both.
- The consistency and groundedness modules learn a source that is not local logs; until
  then, nothing from it reaches a number the profile claims.
- A profile from one machine keeps working exactly as today.

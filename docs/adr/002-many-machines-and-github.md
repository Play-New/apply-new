# ADR-002 — A profile from every machine the person works on, and from their GitHub

- **Status:** Accepted for other machines (owner, 2026-12-12); GitHub is the next step
- **Date:** 2026-12-12
- **Deciders:** Rinaldo Festa (proposer)
- **Issue:** PLA-2120

## Decision

Apply New reads more than the machine it runs on. One run, started on any machine, reads them
all: the person never builds a profile per machine.

1. **Many machines, one run.** At the start the person is shown the computers this one can
   reach (online Tailscale peers, hosts in `~/.ssh/config`) and chooses the ones they work on;
   each becomes `--machine user@host`. Over SSH, with the person's own access, apply-new copies
   itself to a temporary folder on that machine, runs `export` there, and gets back only the
   redacted session records plus, per working folder, the facts only that disk can answer:
   the repository identity and its declared stack. Raw logs never leave the machine that holds
   them, and the folder is removed when the read ends.
2. **Merge rules.** A session is counted once, by its source and id, even when two machines
   hold a copy (a synced home folder); so is an identical log file and a headless run. Products
   merge by repository identity, the `origin` URL with scheme, user and credentials removed,
   so the same repository on two machines is one product. The profile's `volume.machines` says
   how many machines were read, with no host names.
3. **GitHub, with the person's yes (next step, not built here).** With `--github`, Apply New uses the person's own `gh` login to read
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
    L1[agent logs] --> B1[export over SSH: redacted records]
  end
  subgraph M2[Machine B]
    L2[agent logs] --> B2[export over SSH: redacted records]
  end
  GH[GitHub via gh, opt in] --> G[counts only]
  B1 --> MERGE[merge: dedupe sessions by id, products by origin]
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

## Decisions taken

1. **Read over SSH from one run, reduced on each machine.** The owner asked for one run that
   reads every machine. Reducing on the remote machine keeps "raw logs never leave the
   machine" true without asking the person to move files by hand.
2. **Re-derivation at submit.** `prepare` saves the machine list in `out/machines.json`;
   `finalize` and `submit` read the same machines again, so every number still re-derives from
   the logs at submit (rule 3). A machine that cannot be read stops the run with its name and
   the SSH reason, rather than silently claiming less.

## Open decisions (GitHub step)

1. **GitHub and determinism.** GitHub data changes after the window ends (a pull request is
   merged later, a repository goes private). Either GitHub counts are pinned to the window
   and stay out of the groundedness pool, or they join it with a tolerance. Rule 4 asks that
   anything read besides the logs is named: this ADR names GitHub.
2. **Organization repositories.** Counts from a private organization's repositories can
   reveal work under contract. Options: personal and public repositories only; or
   organizations the person names, counts only.

## Consequences

- PRIVACY.md and README gain the bundle file, what it holds, and the `--github` read, before
  any code ships.
- One mechanism for other machines: `src/machines.mjs` (ship, export, merge). Files read besides
  the logs, named for rule 4: each repository's `.git/config` (origin), already-read
  `package.json` manifests, and, for `apply-new machines` only, `tailscale status` and
  `~/.ssh/config` host names.
- Same origin on one machine also merges: two clones of one repository are now one product.
- A profile from one machine keeps working exactly as today.

<!-- pnstack:begin profile sha256=694eaef28a39ab8be033cb37e83d19c3636ae94a0dd33838806632b372fb3ac9 -->
Profile playnew at 34d2174b8ea91f3fbda12647fd951a6deac46130

# Play New

The rules of Play New and its teams, for a repository that names this profile in `pnstack.toml`.
They refine the pnstack core; the repository's own `AGENTS.md` refines them.

## Tracker

- Issues live in Linear, team PlayNew (PLA-…) or CosmicoMavs (COS-…), whichever owns the
  repository. Use the `linear` MCP server: create and update with `save_issue`, read with
  `get_issue` and `list_issues`, comment with `save_comment`.
- A spec is one issue. Its tickets are sub-issues of the spec issue through `parentId`; a
  ticket's dependencies use `blocks` and `blockedBy`.
- Use states, not triage labels: a new spec and its tickets start in Backlog. The engineer who
  owns the feature moves the spec to Todo when they approve it; that is the meaning of
  "ready-for-agent".
- Branch names and pull request bodies name the issue id.
- When `setup-matt-pocock-skills` asks for the tracker, choose "Other" and give it this section.
- A repository that already has `.specify/` keeps Spec Kit for its features.

## Branches and releases

- `main` is production. `develop` integrates and deploys to staging on every push, with CI on
  every push, never cancelled there. All work lands on `develop` by a pull request; a repository
  without `develop` takes pull requests on `main`.
- Release `develop` to `main` every day. Any engineer on the repository releases, unless its
  `AGENTS.md` names who does.
- A pull request that cannot land within a day of being marked ready is folded into the change it
  waits on, or closed. A draft untouched for three days is closed, with a comment saying where its
  work went.
- Before asking for a person's approval, read what the base requires
  (`gh api repos/<owner>/<repo>/rules/branches/<base>`). Where it requires none, merge on green.

## Contributors

A contributor has Write access and no admin role on the repository:
`gh api repos/<owner>/<repo> --jq .permissions.admin` prints `false`. In a contributor's session
these rules replace the parts of the core and of this profile that they contradict. The
repository's `AGENTS.md` names its maintainer, who reviews and merges, and the paths a contributor
never changes. A contributor may not be technical: explain in plain words, one step at a time, and
do the technical work yourself.

- **No credentials.** A contributor holds no production, hosting, database or paid-API credentials,
  and never asks for or stores any. A local environment file holds placeholders only.
- **The loop.** Find or create the issue, branch from a fresh base, change the code, run
  `pnstack check`, push, open a pull request that names the issue. Every piece of work starts a
  new branch from the latest base. After the maintainer merges, the contributor tests on staging;
  a fix is a new pull request.
- **Checks without secrets.** `pnstack check` is the contributor's full local check. A suite that
  needs a secret is named in the pull request, not run.
- **Stop at the pull request.** Mark it ready and ask the maintainer for a review. Never merge,
  never push to the base or to `main`, never release, never run a workflow, never change CI
  files, migrations or deploy configuration.
- **Decisions go to the maintainer.** A human gate of the core, and any check removed or weakened,
  is written as a question in the pull request or the issue, and the work waits. The
  contributor's yes does not replace the maintainer's.
- **Tracker.** Only the contributor's own issues, up to In Review. Done is set after the merge.
<!-- pnstack:end profile -->

# apply-new

A local CLI that turns a candidate's coding-agent logs into a private work profile. Read
`README.md`, `PRIVACY.md`, `CONTRIBUTING.md` and `docs/adr/001-just-a-report.md` before changing
behaviour: they are the promises the code keeps.

## Rules

1. A report, never a score. Nothing grades, ranks or passes a person (ADR-001); a number about a
   person is an anchored count.
2. Privacy is the product. Raw logs never leave the machine; redaction runs first; `.env` is never
   opened; custom skill, command and MCP names are counts only, never paths or names, in the
   profile or in the narrative input; `repoLabel` never leaves at submit. A change to what reaches
   the narrative model or the payload names the fields in its pull request.
3. Every number the profile can claim re-derives from the logs at submit (`src/consistency.mjs`)
   and joins the groundedness pool (`src/groundedness.mjs`). The gate is one-directional: claims
   must not exceed the logs.
4. Determinism: the same logs give the same counts. Anything read from the filesystem besides the
   logs is named in the pull request.
5. No runtime dependencies. Node 20 or newer, Windows included: the CI matrix runs both.

## Work

- Tracker: Linear, team PlayNew. Base: `main`; merge on green with `pnstack merge`.
- `pnstack check` runs the suite (`npm test`). Security issues go through `SECURITY.md`, never a
  public issue.

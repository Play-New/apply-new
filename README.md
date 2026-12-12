# Apply New

> `apply-new`: apply to Play New by showing how you work.

A CV is a list of what you did, formatted for keyword scans. For work that happens inside agent logs, it's the wrong surface. The signal we care about (how you decompose, how you verify, what you do when the model misunderstands) already exists in your agent sessions, whichever CLI they happen to live in. A resume can't see it.

Apply New makes it visible. You run it on your laptop, you see the profile before anyone else does, and you decide whether to share it. There's no scoring or ranking. The profile describes how you work, and it opens a conversation.

## You'll need

Node 20 or newer, Claude Code installed, and a Claude subscription (Pro, Max, or Enterprise). No API key.

## How it goes

```
git clone https://github.com/Play-New/apply-new
cd apply-new
claude
> /apply-new
```

The slash command asks for four contact fields (name, email, city, status), reads your Claude Code history, and lets your own Claude write a short profile about you.

**Share `out/profile.share.md`** if you want to forward the report. It keeps your first name, status, narrative, domain labels and notes, stack and artifact labels. Like submission, it omits local repository labels and per-domain counts. It also omits your email and city.

Keep `out/profile.md` for your own review and `out/candidate.json` for the submission process. Both contain local project names. `generate` and `finalize` write all three files when they finish the profile. Submitting to Play New is a separate, optional step.

```
node bin/apply-new.mjs submit --yes
```

## The 28-day window

Every profile covers the 28 days ending when you run `prepare` or `generate`. Claude Code deletes transcripts after 30 days by default. Four weeks give everyone the same reporting period and leave two days to submit.

Apply New saves both UTC timestamps in `out/window.json`. `finalize` uses that same window, even if you keep working. A session counts once if at least one message falls between those instants, including both endpoints. Only those messages count. Headless runs count when they overlap the window. Project months describe activity within it.

`submit` checks the window in `out/candidate.json`. After 48 hours, or if you have an older profile without a 28-day window, regenerate before previewing or submitting. The oldest messages may have been deleted.

## Sources

The tool reads every supported agent CLI it finds on your machine and folds them into one profile. Each source is disclosed in the profile's `sources` block with its capture level: *full* means tamper-evident records the authenticity screen can verify, *structural* means well-formed data without a verification story.

| | Reads from | Skip with | Capture |
|---|---|---|---|
| [![Claude Code](https://img.shields.io/badge/Claude_Code-555?logo=claudecode&logoColor=white)](https://claude.com/claude-code) | `~/.claude/projects` | always read (`--root` points it elsewhere) | full |
| [![opencode](https://img.shields.io/badge/opencode-555?logo=opencode&logoColor=white)](https://opencode.ai) | `~/.local/share/opencode` (sqlite; JSON fallback via `--opencode-json`) | `--no-opencode` | structural |
| [![Codex CLI](https://img.shields.io/badge/Codex_CLI-555)](https://github.com/openai/codex) | `~/.codex/sessions` | `--no-codex` | structural |
| [![pi](https://img.shields.io/badge/pi-555?logo=pi&logoColor=white)](https://pi.dev) | `~/.pi/agent/sessions` | `--no-pi` | structural |
| [![cursor-agent](https://img.shields.io/badge/cursor--agent-555?logo=cursor&logoColor=white)](https://cursor.com/cli) | `~/.cursor/chats` (sqlite; needs Node 22.5+, otherwise read as empty and disclosed) | `--no-cursor` | structural |
| ![kimi-code](https://img.shields.io/badge/kimi--code-555?logo=moonshotai&logoColor=white) | `~/.kimi-code/sessions` | `--no-kimi` | structural |
| ![Antigravity CLI](https://img.shields.io/badge/Antigravity_CLI-555?logo=google&logoColor=white) | `~/.gemini/antigravity-cli` (working folders from its sqlite index; need Node 22.5+, otherwise unknown) | `--no-antigravity` | structural |
| ![Gemini CLI](https://img.shields.io/badge/Gemini_CLI-555?logo=googlegemini&logoColor=white) | `~/.gemini/tmp/*/chats` | `--no-gemini` | structural |

Every source uses the same session model. Apply New separates your sessions from headless runs started by code (the Agent SDK, `claude -p` or `codex exec`) and sub-agent sessions. The `sources` block counts each group per coding agent. The profile also shows the total number of sub-agent sessions. A delegation counts in the parent session. The sub-agent's prompts and tool calls stay out of your activity.

**Delegated work and scheduled automations.** A headless run counts toward a product when it calls a tool in a Git repository or linked worktree outside temporary folders. Other runs count only in the overall headless statistics. Headless runs contribute no prompts or personal activity to the report.

If at least 10 runs of one product share the same opening prompt after whitespace and digit normalization, the report groups them as one scheduled automation. It shows the number of automations, their total runs and their first and last months. Each automation weighs as much as one personal session when selecting representative projects, however often it runs.

The remaining runs count as delegated work. The report shows their count, first and last months, `git commit` invocations, whether checks ran and how many distinct paths the agent edited. Calls can fail. A product can become representative through headless work alone. See [ADR-003](docs/adr/003-delegated-work.md).

Each `--<source>-root <dir>` flag overrides the default location. What never gets opened per source (credential files, config, telemetry) is enumerated in [PRIVACY.md](PRIVACY.md). ChatGPT / Claude.ai exports are on the roadmap.

### Claude Code log retention

Claude Code deletes transcripts after 30 days by default. Apply New reads only `cleanupPeriodDays` from `~/.claude/settings.json` on each machine, even with a custom log root. If the file or key is missing, it assumes 30 days. At 30 days or less, `prepare` and `generate` warn you and both reports show how many machines are affected under “How this was measured”.

To keep future transcripts longer, set `cleanupPeriodDays` to a higher number such as `90` in that file on each affected machine. This cannot recover transcripts Claude Code has already deleted.

### Other machines

If you run agents on more than one computer, for example a laptop and a remote development box, name each other machine with `--machine user@host` (repeatable); `node bin/apply-new.mjs machines` lists the ones this computer can reach through Tailscale or `~/.ssh/config`. Over SSH, apply-new copies itself to a temporary folder on that machine, reads that machine's logs there with the same sources and the same redaction, and sends back the redacted session records, hashed sub-agent session IDs and their message times, the number of days Claude Code keeps transcripts, and the repository identity and declared stack for each working folder. It matches sessions to folders by hash and keeps the original folder and log file paths on the machine that read them. Raw logs never leave the machine that holds them, and the folder is removed when the read ends. The receiving machine applies the window after merging. A session synced to two machines counts once. For eligible headless runs each machine sends the repository identity, timing, counts and hashes for matching log files, edited paths and normalized opening prompts. Clones with the same `origin` or a shared root commit count as one project, even after a rename. The most recently active clone supplies the local label. The other machine needs Node 20 or newer and a POSIX shell. The list is saved in `out/machines.json`, so `finalize` and `submit` read the same machines; the profile says how many machines were read.

### Connected tools

The report counts MCP calls from the merged logs. For each recognized public integration, such as Linear or Slack, it shows total calls, reads and writes. The first verb in the action name determines the split. Reads use `get`, `list`, `search`, `query` or `fetch`. Writes use `create`, `save`, `update`, `delete`, `comment`, `send` or `merge`. Other verbs count only toward the total. These are calls, so a failed write still counts. Custom integrations share one call count. This step uses no credentials or tool APIs.

The report also counts calls to public CLIs in the redacted shell commands from your sessions across all machines read. It checks the executable in each command segment against a fixed list of tools such as `gh`, `aws`, `kubectl` and `docker`. A logged command can fail or be skipped in a chain, and the logs keep only the first 240 characters for this check. The counts measure recorded calls. Counting `gh` works without `--github` and makes no requests to GitHub.

**Optional GitHub searches.** Run `node bin/apply-new.mjs prepare --github` or `generate --github` to use your current GitHub CLI login. On the machine running the command, `gh api` searches across all organizations visible to that login, including private work. It searches both boundary dates in full, in UTC, and every date between them.

- Pull requests you opened, and how many of those merged in the same window.
- Pull requests created in the window that you reviewed. The review itself may be later.
- Commits you authored with a committer date in the window, and how many match a “Co-authored-by” phrase for Claude, Codex, Cursor, Gemini, Copilot or opencode. Search cannot confirm that the phrase is in the trailer section.

Only counts from GitHub enter the report, narrative input and submission. Search coverage depends on GitHub’s index and your access. A failed or incomplete search skips the whole GitHub block and prints a warning. Without opt-in, Apply New never contacts GitHub. `prepare` and `generate` save the choice in `out/github.json`. Run either without the flag to clear it. `finalize` and `submit` (including `--dry-run`) repeat enabled searches. Submit checks the original UTC dates again and flags claims above the fresh totals.

## What we look at

Six lenses, all built from your logs.

**What you work on.** Three to five fields of work, derived from the products with personal sessions in your logs (type of work, stack, code areas, research topics). Each domain carries a count of products and sessions, never a name: "talent operations, 8 products, 14 sessions".

**How you reason.** Cognitive tags derived from concrete signals: *research-first* if your read-to-edit ratio is above 2, *orchestrator* if you delegate to sub-agents 15+ times, *verification-heavy* if checks run in half your projects, *risk-calibrated* if your revert-to-commit ratio stays below 10%. A short paragraph from your Claude on decomposition, verification, error handling, calibrated trust.

**How you work with the model.** One continuous axis from *directing* (long structured prompts, file paths, acceptance criteria) to *co-thinking* (short conversational turns, open questions, the model as a partner). The midpoint is co-construction. Most people switch by context, and the narrative says when.

**How deeply Claude is your practice.** Active days over the observed window, median sessions per active day, session depth, longest streak, peak day. The difference between *daily driver, deep sessions* and *occasional, short bursts on specific tasks*.

**How you spread your work.** Sessions per product, concentration on your top products, products active in at least two of the four weeks. Two sessions each across twenty products reads as portfolio steering; nine sessions each across nine products reads as sustained building. Both are legitimate shapes, and they match different projects.

**How fluent you are in the agentic stack.** Three axes: what you use (sub-agents, MCP servers, slash commands you invoke), what you build (skills, commands, hooks, the `CLAUDE.md` and `AGENTS.md` files you write), and how you organise work (planning, subtask tracking, clarifying before assuming). All counts. Custom MCP servers and custom skills are counted but never named (they can carry client information).

Plus a trajectory block (how your first 14 days compare with your last 14), three to five representative projects (adaptive: flagships by significance, extra slots only for type diversity or comparable significance) — each carrying per-product orchestration counts: sessions per agent CLI (with overlapping vs disjoint activity periods), sub-agent delegations, and headless agent-dispatch commands (to the same tool or another; all lower bounds) — and a groundedness check (the prose has to track back to the data; below 60%, submission is blocked).

At submit time everything is re-checked, not trusted: groundedness is recomputed on the file as it is now, the structured numbers are re-derived from your logs and any enabled GitHub searches (the profile can't claim more sessions or commits than the logs contain), and the intake recomputes groundedness and the structural invariants server-side on what it receives. An incoherent hand-edit of `candidate.json` doesn't survive the trip; the log-level re-derivation runs only on your machine, since your logs never leave it.

The profile also discloses its own coverage: a `sources` block records which log sources were read, at what capture level (*full* = tamper-evident records the authenticity screen can verify; *structural* = well-formed data without a verification story), and how many sessions each contributed. The log counts are **lower bounds** of your real activity — logs rotate and old sessions are pruned, so what the tool can still see is never more than what you did. Like the authenticity score, this is a screen, not proof.

## What it isn't

It isn't a personality test, and the cognitive tags are descriptive: there's no "better" tag, only different patterns. The profile doesn't compare you with anyone else, and it doesn't predict performance.

It doesn't evaluate you, and nothing downstream does either. The only scores in the pipeline (authenticity, groundedness) measure the *report's* integrity — whether the logs are internally consistent and the prose tracks the data — never you. On our side, profiles reach humans unranked: nothing sorts, filters, or thresholds candidates on any profile field. A person reads the report and decides whether to invite you to a conversation. This is a recorded commitment ([ADR-001](docs/adr/001-just-a-report.md)), not marketing.

It doesn't replace a conversation, or a live task in our repo. The decision about humans stays with humans.

## What we collect, what we don't

We collect the four contact fields you typed, the profile JSON, and any artifact you explicitly chose to attach. We don't see client names, product names, person names, your code, or your raw logs. The redaction runs on your machine before anything leaves it.

Want it gone? Reach us via [playnew.com](https://playnew.com) and we delete your application and any attached artifacts. Locally, everything the tool generated lives in the `out/` folder — delete it and it's gone.

## Policy

Legal basis: explicit consent (GDPR Art. 6(1)(a)). You run `submit --yes` after seeing what's in the payload. Retention: while we're talking, or up to 12 months. Your rights (access, rectification, erasure, portability, objection) are exercised by writing to us via [playnew.com](https://playnew.com).

Under the EU AI Act (Regulation 2024/1689), systems that filter job applications and evaluate candidates are classified high-risk (Annex III §4(a)). We treat Apply New that way. Transparency: this README and the source on GitHub. Human oversight: no automated decision; a person reads each profile. Disclosure: you're interacting with an AI tool. Data governance: raw logs stay local, only a consented subset is transmitted, retention is declared. Full text in [PRIVACY.md](PRIVACY.md).

## Limits

You decide which projects we see, so the tool can't see what's missing. Logs of solo work mostly show execution, which means leadership, mentoring, and the work of being with humans is invisible from here. Our thresholds (read-to-edit above 2, ≥15 delegations) are empirical: we don't know yet how they hold across hundreds of candidates. The narrative is written by a model; the prompt constrains it, it doesn't make it neutral. We read each profile by hand, and we're still learning what to look for.

If you spot something we should change, [open an issue](https://github.com/Play-New/apply-new/issues).

## Commands

| | |
|---|---|
| `generate` *(default)* | full profile, locally |
| `prepare` | write `out/narrative-input.json` for a manual narrative and save source choices |
| `finalize --narrative-file out/narrative.json` | finalize after `prepare` |
| `submit --dry-run` | show the destination and write the exact outgoing payload to `out/payload-preview.json`; send nothing |
| `submit --yes` | send to Play New's intake, or to `--endpoint` / `PLAYNEW_INTAKE_URL` when set (the consent screen names the destination) |
| `machines` | list the other computers this one can reach (Tailscale, `~/.ssh/config`) |
| `export` | run by `--machine` over SSH: this machine's redacted session records on stdout |

All commands run as `node bin/apply-new.mjs <sub>` or as `apply-new <sub>` after `npm link`. Common flags: `--name`, `--email`, `--city`, `--status`, `--top N` (force the project count; default is adaptive 3–5), `--root <dir>`, the per-source roots and opt-outs from the Sources table above, `--tz <IANA zone>` (bucket the day-based counts — active days, streak — in your timezone instead of the UTC default; the zone you choose is recorded in the profile, which is also why UTC is the default: a zone names a place, and nothing location-shaped should leave your machine unless you opt in). Without Claude Code, set `ANTHROPIC_API_KEY` and the narrative goes through the API instead of your subscription — note that on this path the narrative input (usage and connected tool counts, project labels and types, stack names, sampled prompts; no README, commit or other project text) is sent to api.anthropic.com under your own key, before any name-stripping; the tool warns when this happens, and an explicit `--narrative-file` always takes precedence over the key. The subscription and manual paths send nothing to Play New until submit. Optional GitHub searches contact GitHub before submit. Details in [PRIVACY.md](PRIVACY.md).

## Tests

```
npm test
```

## Contributing

PRs and issues are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for the rules
that make this repo unusual (schema discipline, privacy boundaries, the
[ADR-001](docs/adr/001-just-a-report.md) frame, the log-source policy).
Security issues go privately via [SECURITY.md](SECURITY.md), never as public issues.

## License

MIT. See [LICENSE](LICENSE).

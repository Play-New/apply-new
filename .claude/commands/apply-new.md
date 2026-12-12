---
description: Apply New — build your agentic application profile using your Claude subscription
---

You are running the **narrative step** of `apply-new` for the human in front of you (the candidate). The deterministic pipeline (reading their Claude Code logs, redacting PII, clustering, scoring authenticity) is in `bin/apply-new.mjs`. Your job is to produce the qualitative prose so the candidate's own Claude subscription writes it — no API key needed.

The default is **save, don't submit**. Submitting is a separate, explicit action the candidate triggers later.

## Steps

1. **Collect contact info.** Ask the candidate, conversationally:
   - First name (`--name`)
   - Email (`--email`)
   - City (`--city`)
   - Status: `freelance` / `employed` / `student` / `looking` (`--status`)

   Defaults: read `git config user.name` and `git config user.email` first and propose them as defaults. Only ask for what's missing or needs confirmation. Keep the conversation short.

   While confirming, mention in ONE sentence: day-based counts (active days, longest streak) are bucketed in UTC by default so nothing location-shaped leaves the machine; if they'd rather have them in their local timezone, you'll pass `--tz <IANA zone>` (e.g. `--tz Europe/Rome`) and the zone gets recorded in the profile. Don't push either way — UTC is a fine default.

   **Other machines.** Many people run agents on more than one computer, for example a laptop and a remote development box. Run `node bin/apply-new.mjs machines`: it lists the computers this one can reach (online Tailscale peers, then hosts in `~/.ssh/config`). Show the list and ask which ones the candidate works on, and the SSH user for each when the list does not show one. Each chosen machine becomes `--machine <user@host>`. Explain in ONE sentence: apply-new is copied to a temporary folder on that machine over SSH, reduces that machine's logs there, and sends back only redacted records; raw logs stay where they are and the folder is removed. Read a machine only after the candidate says yes to it. Skipping is fine: the profile then says it was read from one machine.

   **GitHub.** Ask “May Apply New use your current `gh` login to search pull requests and commits across all visible organizations, including private ones, for the UTC dates in your 28-day profile?” Explain in one sentence that only GitHub counts go into the narrative input and submission, with no repository names, titles or code. Append `--github` to prepare only on an explicit yes. The choice is saved in `out/github.json` for finalize and submit, including dry runs.

2. **Run prepare.** Execute, substituting collected fields:
   ```
   node bin/apply-new.mjs prepare \
     --name "<name>" --email "<email>" --city "<city>" --status "<status>"
   ```
   If the candidate opted into a local timezone in step 1, append `--tz <zone>` here AND to the `finalize` call in step 5 (finalize re-reads the logs, so it needs the same zone).
   Append one `--machine <user@host>` per machine the candidate chose in step 1. prepare saves the list in `out/machines.json`, and finalize and submit read the same machines from it. If a machine cannot be read, prepare stops and names it with the SSH reason: tell the candidate, and run again without that machine if they prefer.
   Show the candidate the line `… representative: …` from the output. This is the auto-selection of representative projects — 3 to 5, adaptive: flagships by significance, plus a 4th/5th slot only when a project adds a new primary type or comparable significance. `--top N` forces a fixed count if the candidate asks.

3. **Read `out/narrative-input.json`.** It contains:
   - For each representative project: an id (`p1`, `p2`, …), a `repoLabel` (the candidate's own repo directory name when available), type tags, sessions, stack, landing signals, an `orchestration` block and sampled prompts. No project text (README, commits, dependencies, code areas, web topics) is included: the report is about how the person uses coding agents, not what they built.
   - Keep `delegated` separate from personal sessions and landing. It counts headless runs, git commit invocations, whether checks ran and distinct edited files. These counts cannot establish success, personal habits or the task itself.
   - The `orchestration` block per project: `delegation` (sub-agent Task calls), `tools` (per-CLI session split), `toolCount` (distinct agent CLIs; an `"unknown"` bucket never counts as one), `toolOverlap` (true = at least two CLIs active in overlapping periods, false = disjoint eras, null = nothing to compare), `dispatchCommands` (shell commands that launched an agent CLI headless — may target the same CLI, e.g. `claude -p` from a Claude Code session). Every count is a lower bound — under single-source capture `toolCount` is pinned at 1 — so never read `toolCount` 1 / `dispatchCommands` 0 as "did not orchestrate". `toolCount` >= 2 with `toolOverlap` false is tool adoption/migration across different periods, not concurrent fan-out: describe cross-CLI fan-out only when `toolOverlap` is true; `dispatchCommands` > 0 evidences programmatic agent dispatch, not cross-CLI fan-out by itself. Naming the agent CLIs themselves (Claude Code, opencode, …) is fine — they are tools, not client brands.
   - A `trajectory` block: behavioral shifts (numbers, early vs late half), when there is enough history.
   The local context contains real names and is for your eyes only.

   **Always refer to projects by `repoLabel` when talking to the candidate** (e.g. "for *acme-storefront* you'd want to..."), never by opaque `p1`/`p2`.

4. **Write `out/narrative.json`** with exactly this shape:
   ```json
   {
     "summary": "2-3 sentences: WHAT this person works on (top domains) and HOW they work with AI.",
     "domains": [
       { "label": "abstract field of work (no proper names), derived from the domainEvidence array covering products with personal sessions", "products": 1, "sessions": 1, "note": "1 short clause of evidence (optional)" }
     ],
     "cognitive": { "narrative": "4-6 sentences: decomposition, verification, error handling, orchestration, risk, calibrated trust in AI." },
     "agentic_literacy": { "narrative": "2-3 sentences on what the person does with their agent setup, with counts; no judgment of level. NO custom skill / MCP / project / client names. Describe in the abstract: 'has authored custom commands', 'integrates a custom MCP server', 'orchestrates extensively through sub-agents', etc." },
     "ai_relationship": { "narrative": "2-3 sentences on WHEN they pick directing vs co-thinking mode (from the AI_RELATIONSHIP block)." },
     "intensity": { "narrative": "1-2 sentences on how deeply Claude is embedded in their daily workflow (from the PRACTICE_INTENSITY block)." },
     "distribution": { "narrative": "1-2 sentences on how they spread work across products (from the WORK_DISTRIBUTION block): many products touched briefly (portfolio steering) vs few products returned to repeatedly (sustained building), and what it implies about how they engage. Neither pole is better. The summary should reflect this breadth-vs-depth shape in one clause too." },
     "trajectory": {
       "narrative": "3-5 sentences on how their way of working with agents changed over the window, from the shifts. Cite the data when it backs a claim. NO stack names here — those go in the separate stack section."
     },
     "projects": [
       { "id": "p1", "domain": "abstract domain description", "did": "2-3 sentences on what they did", "why_representative": "1 sentence" }
     ]
   }
   ```

   Every count covers the last 28 days. Compare the first 14 days with the last 14. Weekly continuity means activity in at least two of the four weeks.

   You may cite `connectedTools` counts in `agentic_literacy`. You may name the public executables in `connectedTools.cli` when citing their logged shell calls. Never infer success or service activity from these counts. Report MCP calls as attempts, with reads and writes inferred from action names. Count custom calls only in aggregate. For GitHub, `reviewed` covers PRs created in the window and reviewed at any time. `agentCoauthored` counts commit messages matching a co-author phrase. Never infer that all GitHub activity involved coding agents.

   **Hard rules (do not bend):**
   - **No proper names.** No companies, clients, people, products, brands, repositories. Describe each project ONLY by abstract domain and context.
   - Use only the data provided in `out/narrative-input.json`. No invention, no hyperbole.
   - Evidence-based: claims supported by signals (usage counts, stack, landing, orchestration, prompts).
   - English, dry, readable. No emojis, no em dashes.
   - Length: summary ≤ 60 words; cognitive narrative ≤ 130 words; learning summary ≤ 40 words; ai_relationship / intensity / distribution narratives ≤ 50 words each; per-project domain ≤ 60 words; per-project `did` ≤ 60 words.
   - Domains rollup: 3-5 entries. Assign every product in `domainEvidence` to exactly one domain; the summed `products` and `sessions` across domains must not exceed the profile totals (groundedness checks this). Labels abstract, counts only, never names.

5. **Run finalize.** Execute:
   ```
   node bin/apply-new.mjs finalize \
     --narrative-file out/narrative.json \
     --name "<name>" --email "<email>" --city "<city>" --status "<status>"
   ```
   This writes `out/candidate.json`, `out/profile.md` and `out/profile.share.md`.

6. **Show `out/profile.md` for private review.** Explain that it contains local project names. To forward the report, share only `out/profile.share.md`. It keeps your first name, status, narrative, domain labels and notes, stack and artifact labels. Like submission, it omits local repository labels and per-domain counts. It also omits your email and city.

   Ask the review questions below **ONE AT A TIME, in order**. Wait for an answer before moving to the next. **Do NOT enumerate them in a single block** — the goal is a conversation, not a survey.

   **Question 1 — Representative projects.** State the ones that were auto-selected (3 to 5) with their repoLabel ("acme-storefront — e-commerce storefront", etc.) and ask if any should be swapped for one from the inventory. After their answer, edit `out/candidate.json` if needed.

   **Question 2 — Artifacts (optional).** Artifacts MUST belong to the specific project they are attached to. Do NOT pick URLs from the candidate's `learningTopics` or recent web searches — those are research links, not artifacts. Go through the representative projects ONE BY ONE, repoLabel by repoLabel:

   - For each project, name it ("for *acme-storefront* — the e-commerce storefront — do you have a deploy URL, repo, PR or screenshot that shows THIS specific project?") and wait for the candidate's reply.
   - If they say no for that project, move on to the next. Skipping is fine.
   - If they offer a URL, sanity-check it against the project domain you described. If it doesn't seem to match (e.g. they give a personal site URL for a creator platform), ask before attaching.
   - Never invent or guess an artifact. Confidentiality boundary stays with the candidate — never push to attach.

   When updating `out/candidate.json`, write the artifact under the SAME project id:
   ```json
   { "id": "p1", "artifact": { "type": "url", "url": "...", "label": "..." } }
   ```

   **Question 3 — Narrative refinements.** Ask if anything in the summary, cognitive narrative, trajectory narrative, or per-project text reads off. If yes, rewrite `out/narrative.json` (same hard rules) and run finalize again.

7. **Clean up.** Delete `out/narrative-input.json` once the candidate is satisfied (it contains your real project labels). Keep `out/narrative.json`, `out/candidate.json`, `out/profile.md` and `out/profile.share.md`.

8. **Mention the groundedness score.** The `assembleProfile` step writes `profile.groundedness.score` — show it to the candidate, e.g. "Groundedness: 92% of the verifiable anchors in the prose match your logs." If anomalies are interesting, glance at them (they're surfaced again at submit).

9. **Tell them how to share or submit, when ready.** Do NOT submit yourself. Say:
   > "To share the report with someone, send only `out/profile.share.md`. Keep `out/profile.md` and `out/candidate.json` private."
   >
   > "The profile stays on your machine until you send it. You can also keep it just for yourself. The destination is Play New's intake unless you pass `--endpoint` or set `PLAYNEW_INTAKE_URL`. To check the destination and preview the profile with repository names stripped, run `node bin/apply-new.mjs submit --dry-run` from this folder. It writes `out/payload-preview.json` without submitting the profile. If you opted into GitHub, the preview repeats those searches. When you're ready to submit, close this session and run `node bin/apply-new.mjs submit --yes` with the same destination settings. If more than 48 hours have passed since preparation, regenerate before previewing or submitting."

   (If the candidate prefers the shorter `apply-new submit --yes`, they can `npm link` once from the repo — but `node bin/apply-new.mjs` works without any setup.)

## Notes

- The candidate's Claude Code subscription is doing the LLM work here. No API key required.
- If the candidate hasn't approved running shell commands, ask permission for the `node bin/apply-new.mjs …` invocations before executing.
- Iteration is free: re-read `out/narrative-input.json`, rewrite `out/narrative.json`, re-run `finalize`. The deterministic pipeline doesn't need to re-run unless they change `--top` or contact fields.

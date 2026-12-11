# ADR-002 — Selection runs on a Practical Trial, judged by the founders

- **Status:** Proposed (needs Matteo Roversi's co-sign and a legal review before any data is processed)
- **Date:** 2026-12-11
- **Deciders:** Rinaldo Festa · Matteo Roversi (pending)
- **Supersedes:** ADR-001, once accepted

## Decision

Play New selects people who master AI coding agents through a **Practical Trial**: a
time-boxed exercise the candidate solves with their own agent and customizations. The
session is recorded as a **Trace** through a Play New proxy. Code prepares a readable
**Trace Digest**; no model reads or judges it. The founders read it blind and decide a
**Placement**: **Top Profile**, **Super Player**, **Not Engaged**, or **Insufficient
Evidence** when the Trace cannot support a judgment.

1. **The founders' own trials are the Baseline.** A Top Profile reaches at least one
   founder's whole Baseline, across the four **Dimensions** and the trial result, and is
   confirmed in a short **Live Check**. Being below it is never a reason to discard
   anyone: a person may still be placed as a Super Player for simpler work.
2. **A human decides every Placement.** Automated checks flag and order; they never
   exclude. Every rejection-like outcome is confirmed by a founder, and the candidate can
   ask once for a re-review by the other founder.
3. **Historical logs take no part in selection.** The candidate's past agent logs are not
   collected for selection.
4. **Data minimisation.** Only the trial's own Trace, its delivery and the customizations
   the candidate used leave the candidate's machine, after consent given before the first
   request. Withdrawal deletes them.

## Context

ADR-001 framed apply-new as a report that evaluates nobody. Play New's need is different:
find the few people who direct and orchestrate coding agents at the founders' level or
beyond. Historical logs could not carry that decision: they live on the candidate's
machine and can be fabricated, they depend on which tools and employers a person had, and
they mostly describe projects Play New does not need to see. A common exercise, recorded
on Play New's side and compared with the founders' own runs, measures the skill directly
and keeps project content out.

## Considered Options

- **Keep ADR-001 (report only).** Rejected: it cannot tell a top profile from a capable
  one, which is the purpose of the tool.
- **Filter on historical logs against the founders' baseline.** Rejected: it excludes on
  forgeable data, hides its own false negatives, and carries the highest legal risk.
- **Let a model judge prompting or orchestration.** Rejected: a model would need project
  context to judge, and the founders' judgment is the standard being applied.

## Consequences

- Play New becomes the operator of an assessment process: a legal review covers the AI
  Act qualification and dates, GDPR basis, DPIA and notice, the Decreto Trasparenza, the
  trial's duration and IP, and Trace retention, before any data is processed.
- README, PRIVACY, the CLI consent text and the intake change together when v2 launches;
  until then apply-new v1 keeps its current promises and its submissions are never used
  for comparison or calibration.
- Rubric details, hidden tests and Variants are private; this public record describes the
  process, not the means to game it.

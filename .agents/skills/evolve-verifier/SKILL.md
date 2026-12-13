---
name: evolve-verifier
description: Mine agent transcripts for verifier friction and Playwright fallbacks, filter against an anti-bloat bar, and ship approved improvements to scripts/verify/.
disable-model-invocation: true
---

# Evolve Verifier

Audit one or more coding sessions for places where an agent struggled with `bun run verify` or fell back to raw Playwright / scratch scripts, separate reusable primitives from niche one-offs, and implement only approved verifier improvements.

## Scope

Edit only verifier and skill files: `scripts/verify/`, `.agents/skills/verify-tubesize/`, `src/tests/verify/`, and config entries required by them (such as `.dependency-cruiser.cjs`). Keep extension product code (`src/entrypoints/`, `src/pages/`, `src/components/`, `src/shared/`) untouched; record product bugs separately.

## 1. Mine friction evidence

Inspect the session(s) the user specified, including tool calls and command outputs (not only final replies), since raw Playwright scripts and retries live in tool activity. Default to the current conversation transcript (`transcript.jsonl`, reading specific lines from `transcript_full.jsonl` only when truncated) or local session logs for the requested scope. When T3 Code thread tools are available in the environment, list project threads with `t3_thread_list` (`includeSubagents: true`) for multi-session sweeps and read them with `t3_thread_read` (`view: "activity"`).

Extract every concrete verifier friction event:

- Abandoning `bun run verify` to write a raw Playwright script or scratch harness
- Missing inspection fields in `state`, `snapshot`, `frames`, or `network` output
- Repeated retries, timeouts, or workarounds against an interactive `verify` command
- Wrong flags or recipes guessed because documentation was unclear

Every extracted event must cite its concrete symptom and what workaround the agent used. If no friction events exist, stop and report **clean**.

## 2. Ground against the live verifier

Check the live source of truth in [scripts/verify/](../../../scripts/verify/) and [verify-tubesize/SKILL.md](../verify-tubesize/SKILL.md) for each event before classifying. Confirm whether the capability is genuinely absent, broken, or already present under another flag or command.

## 3. Classify against the anti-bloat bar

Assign every finding exactly one verdict — skip none:

- **Doc / help fix** — The capability already exists in `scripts/verify/`; fix [verify-tubesize/SKILL.md](../verify-tubesize/SKILL.md) or Commander `--help` text only (zero behavior code).
- **Promote** — Fixes a bug in an existing command or adds a composable primitive that unlocks a whole class of TubeSize verifications. Require either recurrence across **2+ sessions** or an orthogonal browser/extension axis (for example, a shared flag across existing commands or a core inspection surface). Prefer an orthogonal flag on existing commands over a new subcommand, and keep runtime hooks lightweight (avoid decoding large/binary response bodies).
- **Reject (keep as scratch)** — Site-specific, bespoke, or external-bug isolation (for example, launching a second extension-less browser to isolate an upstream CDN fault, or parsing one site's custom payload). One-off experiments belong in scratch scripts, not in the CLI.

## 4. Present shortlist and wait for sign-off

Present one compact decision table covering **every** finding (including every rejected item, ordered by impact):

| Finding | Evidence | Verdict | Proposed surface | Why |
| ------- | -------- | ------- | ---------------- | --- |

Wait for the user to approve or trim the shortlist before writing code. Stop here if the user asked for an audit only or if nothing qualifies for promotion or doc fixes.

## 5. Implement approved items and prove them

For the approved items only:

1. Keep `scripts/verify/server.ts` thin by placing focused logic in sibling helper modules and validating every request/response with Zod in `scripts/verify/protocol.ts`.
2. Update [verify-tubesize/SKILL.md](../verify-tubesize/SKILL.md) (and `features/README.md` when relevant) so future agents discover the change without reading source.
3. Add or update unit tests in `src/tests/verify/` covering new schemas, helpers, and edge cases.
4. Run `bun run all` and resolve all typecheck, lint, `knip`, `depcruise`, test, and build issues.
5. Exercise every new or changed CLI command live against offline `fixture:*` targets (such as `fixture:generic-hls`, `fixture:embed-youtube`, or `fixture:usage-site`), then run `bun run verify stop`. Keep `bun run verify live` off unless explicitly requested.

Report the files changed, the live fixture proof, and the rejected items kept out of the CLI.

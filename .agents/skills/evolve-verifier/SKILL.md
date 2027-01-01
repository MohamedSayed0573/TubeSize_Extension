---
name: evolve-verifier
description: Mine agent transcripts for verifier friction and recent bug fixes for escapes our checks missed, filter both against an anti-bloat bar, and ship the approved verifier improvements and guards.
disable-model-invocation: true
---

# Evolve Verifier

Improve the repo's checks from two kinds of evidence, and implement only what the user approves:

- **Friction:** an agent struggled with `bun run verify` or fell back to raw Playwright / scratch scripts.
- **Escape:** a bug reached `main` because no check caught it.

Run both unless the user asks for one.

## Scope

Edit only checks and their docs: `scripts/verify/`, `.agents/skills/verify-tubesize/`, `src/tests/`, lint and boundary config (`.oxlintrc.json`, `.dependency-cruiser.cjs`), and the `AGENTS.md` enforcement table. Keep extension product code (`src/entrypoints/`, `src/pages/`, `src/components/`, `src/shared/`) untouched; record product bugs separately.

## 1. Mine evidence

### Friction

Inspect the session(s) the user specified, including tool calls and command outputs (not only final replies), since raw Playwright scripts and retries live in tool activity. Default to the current conversation transcript (`transcript.jsonl`, reading specific lines from `transcript_full.jsonl` only when truncated) or local session logs for the requested scope. When T3 Code thread tools are available in the environment, list project threads with `t3_thread_list` (`includeSubagents: true`) for multi-session sweeps and read them with `t3_thread_read` (`view: "activity"`).

Extract every concrete verifier friction event:

- Abandoning `bun run verify` to write a raw Playwright script or scratch harness
- Missing inspection fields in `state`, `snapshot`, `frames`, or `network` output
- Repeated retries, timeouts, or workarounds against an interactive `verify` command
- Wrong flags or recipes guessed because documentation was unclear

Every extracted event must cite its concrete symptom and what workaround the agent used.

### Escapes

Default to fixes that landed on `main` in the last 14 days:

```bash
git log origin/main --since="14 days ago" --no-merges -i -E --grep='^fix' --format='%h %ad %s' --date=short -- src ':!src/tests'
```

Account for every commit listed. Drop one only when it is not an escape, and say why: it fixes code from its own unmerged PR, or it changes a design choice rather than a defect.

For each escape, read the diff and its PR, then record:

1. **Cause:** what was wrong, and since which commit or upstream change.
2. **Gap:** the cheapest check that could have caught it (type, lint rule, unit test, smoke flow, `verify live` check, or a step in a feature recipe), and why it didn't: missing, not run, or ran and passed.
3. **Red check:** whether the fix's own tests go red without the fix. Run this in a throwaway worktree, never in the user's checkout:

    ```bash
    REPO=$(git rev-parse --show-toplevel); TREE=$(mktemp -d)/tree
    git worktree add --detach "$TREE" <sha>
    ln -s "$REPO/node_modules" "$TREE/node_modules"; cp -r "$REPO/.wxt" "$TREE/.wxt"
    cd "$TREE"
    bun test <test files the fix changed>        # green with the fix
    git diff --binary <sha>^ <sha> -- src ':!src/tests' | git apply -R
    bun test <the same files>                    # red without it
    cd "$REPO" && git worktree remove --force "$TREE"
    ```

    Red counts only when an assertion about the bug fails, not an import or setup error. A test that stays green guards nothing. Layout bugs often do this, because the test DOM has no layout, so they need a real-browser check.

If there is no friction and no escape, stop and report **clean**.

## 2. Ground against the live verifier

Check the live source of truth in [scripts/verify/](../../../scripts/verify/) and [verify-tubesize/SKILL.md](../verify-tubesize/SKILL.md) for each finding before classifying. Confirm whether the capability is genuinely absent, broken, or already present under another flag or command. For an escape, also check whether a later commit already added the missing check.

## 3. Classify against the anti-bloat bar

Assign every finding exactly one verdict — skip none:

- **Doc / help fix** — The capability already exists in `scripts/verify/`; fix [verify-tubesize/SKILL.md](../verify-tubesize/SKILL.md) or Commander `--help` text only (zero behavior code).
- **Promote** — Fixes a bug in an existing command or adds a composable primitive that unlocks a whole class of TubeSize verifications. Require either recurrence across **2+ sessions** or an orthogonal browser/extension axis (for example, a shared flag across existing commands or a core inspection surface). Prefer an orthogonal flag on existing commands over a new subcommand, and keep runtime hooks lightweight (avoid decoding large/binary response bodies).
- **Guard** — Adds the missing check for an escape. Require a red check that stayed green or had no test, or a cause that can recur elsewhere (for example, two escapes sharing it, or the same pattern still in `src/`). Guard the whole class of bug with the cheapest check that goes red on it, in this order: type, lint rule, unit test, smoke flow, `verify live` check, recipe step.
- **Covered** — The fix's own test goes red without it and the cause is specific to that code. Nothing to add.
- **Reject (keep as scratch)** — Site-specific, bespoke, or external-bug isolation (for example, launching a second extension-less browser to isolate an upstream CDN fault, or parsing one site's custom payload). One-off experiments belong in scratch scripts, not in the CLI.

## 4. Present shortlist and wait for sign-off

Present one compact decision table covering **every** finding (including every covered or rejected item, ordered by impact). Evidence for an escape is its commit, its gap, and its red check result:

| Finding | Evidence | Verdict | Proposed surface | Why |
| ------- | -------- | ------- | ---------------- | --- |

Wait for the user to approve or trim the shortlist before writing code. Stop here if the user asked for an audit only or if nothing qualifies for a promotion, guard, or doc fix.

## 5. Implement approved items and prove them

For the approved items only:

1. Keep `scripts/verify/server.ts` thin by placing focused logic in sibling helper modules and validating every request/response with Zod in `scripts/verify/protocol.ts`.
2. Update [verify-tubesize/SKILL.md](../verify-tubesize/SKILL.md) (and `features/README.md` when relevant) so future agents discover the change without reading source.
3. Add or update unit tests in `src/tests/verify/` covering new schemas, helpers, and edge cases.
4. Prove each guard red on the original bug, by undoing the fix as in step 1, and green on `main`. If it also finds a live bug in product code, report that bug and leave the guard out until it is fixed.
5. Run `bun run all` and resolve all typecheck, lint, `knip`, `depcruise`, test, and build issues.
6. Exercise every new or changed CLI command live against offline `fixture:*` targets (such as `fixture:generic-hls`, `fixture:embed-youtube`, or `fixture:usage-site`), then run `bun run verify stop`. Keep `bun run verify live` off unless explicitly requested.

Report the files changed, the live fixture proof, each guard's red and green runs, and the rejected items.

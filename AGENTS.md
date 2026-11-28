# AGENTS.md

| Scope | Rule |
|---|---|
| Code | hooks, scripts, agents and skills only |
| Data | never organisation data, secrets or identifiers |

## Rules

1. Each fact has one home. Do not duplicate facts between files.
2. Never send, publish, pay or submit. Exception: `improve`, started by a code owner, runs stages on Actions, reruns them with the improvement branch, pushes that branch, opens the pull request and gives `spec-ok`, `tests-ok` and change requests for that owner, and merges its serio-focus pull requests and the task's pull request.
3. Use deterministic scripts first. Let the host and user select native roles.
4. Write in tables and short imperative sentences. Continue until the requested result is verified or the user explicitly authorizes stopping. Use interactivity for blockers and necessary questions; continue independent work while waiting.
5. No comments in code. No runtime dependencies. The fewest lines and branches that pass the suite.
6. Nothing price- or plan-specific in shipped files. Model names live only in the dispatch table of `deliver` and in workflow inputs.
7. Max 300 lines per file in `plugins/`. Must-ship helpers live in `plugins/serio-focus/scripts/lib/`. Analysis-only code lives in `tooling/`.
8. The suite is one file, `tooling/test/guard.test.mjs`, core quality checks only. Do not add a test file or a test helper. Assertions are blocking and failure cases only. A lifecycle script carries its own `--self-test`; `npm test` runs them all.
9. Prove every fix: a lifecycle task's new case fails on `git archive HEAD` and passes on the tree (`npm run prove`); a pull request outside a lifecycle task adds no suite case, and a script fix there proves itself with a self-test row.
10. Before working with host identifiers (hooks, permissions, plugin layout, skills), read the host's current docs: <https://code.claude.com/docs/en/> and the Codex docs.
11. Docs carry data, not prose. `README.md` is the only exception. Public text written by AI is minimal: keep a line only when its reader and what breaks without it are named; otherwise delete it.

> Every other `*.md`: tables, lists, commands, data-comment lines only.
> No paragraphs. No history. No decision narratives. No elaboration.
> Keep names self-explanatory; one short comment per section max.

Layout, commands, releases: [CONTRIBUTING.md](CONTRIBUTING.md).

## Code Review Rules

- Trace changed guards and lifecycle scripts through their callers, the workflows and native host payloads.
- Block permission bypasses, a weakened gate, missing failure proof and unsupported host claims.
- Report a finding only with proven harm: the concrete cases where it fails and what each costs in time, money or data. Prefer no change; a fix adds the fewest lines.
- Preserve explicit model/role choices and complete instruction access.
- Keep the plugin's agents and skills generic: no repository paths, descriptions under 300 characters, model names only in the dispatch table of `deliver`.
- Verify the current PR head; retain unresolved findings and failed checks.

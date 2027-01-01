# Changelog

<!-- one row per version; `npm run release` updates -->

## Unreleased

## 2.2.0 (2026-12-29)

- Agents write no counts of the repository's lines, files, tests, pages or runs into documents, changelogs, logs and pull requests, and no expected total of them, such as a sitemap's page count, into a script, config or test: the architect and the coder report no added and removed lines, the acceptance report has no size, and the self-tests print `pass` instead of a total raised by hand. Every limit stays, and `npm run upkeep:check` now fails when a file in `plugins/` has more than 300 lines (owner, 28 December 2026).
- The label `local-dev` marks a pull request developed by hand outside a lifecycle task: the gate reports the test limits instead of failing on them, a repeated route still fails, and an `agent/<N>-…` task ignores the label (21 December 2026).
- The lifecycle has two paths: a change to login, permissions, payments, personal data, deletion of data, a migration, `.github/` or a gate script runs as a task with `spec-ok` and `tests-ok`; every other change takes the short path, one attended `deliver` run and the merge (owner, 22 December 2026).
- With `local-dev` the gate also names each new test that passes with the production change reverted, or with no production change at all, so a hand-made pull request shows whether its tests prove anything.
- Only a push cancels the `tests` job of the gate still running for an older head of the same pull request, and a cancelled gate archives nothing (serio-focus#174).
- A dropped GitHub API read retries twice, after 2 and 4 seconds, also on `wsarecv`, 502, 503 and 504; a write and a 4xx never retry.
- The brief says when the acceptance report it shows is from an older head.
- The guard no longer scans a command whose only `gh` calls read (`view`, `list`, `status`, `diff`, `checks`, `watch`, `search`) for chat words (part of serio-focus#180).
- Codex gives the final review: when deliver marks a pull request ready, or opens one ready, it comments `@codex review`, since Codex skips a draft and a draft the bot marks ready (meme-protocol PR 63, owner, 19 December 2026).
- The acceptance report shows each e2e criterion's screenshot inline: the gate commits the picked screenshots to `serio-ngo/lifecycle-runs` under `proof/` and embeds them, instead of linking an Actions artifact a comment cannot show; a screenshot is optional, so the line lists only criteria whose test left one, and a change with no UI test has no line (meme-protocol PR 63, owner, 19 December 2026).
- An all-repository `ready.mjs` sweep without `CROSS_TOKEN` now fails with the missing `AGENT_APP_ID` and `AGENT_APP_KEY` secrets named, instead of sweeping only its own repository and passing (ops schedule, 16 December 2026).
- A spec review criterion is the assertion its test makes, `Given …, When …, Then <observable> <exact value>`: the schema holds the pattern and publish refuses a Then with works, properly, correctly, as expected, should or etc. (owner, 14 December 2026).
- A task is one whole feature of up to 8 criteria; a run of more than 4 criteria gets twice the turns and minutes, and deliver always plans a feature into parallel tasks (owner, 14 December 2026).
- A review check names `like`, the `file:line` or exact owner text its change is compared with; a task of review checks only gets no tests run: a code owner's `spec-ok` starts `deliver`, which opens a ready pull request, the lock passes without `tests-ok` and acceptance fails any added test case (owner, 14 December 2026).
- An e2e criterion may add 80 test lines, a unit criterion 40 (meme-protocol PR 53).
- write-tests runs the e2e command only when it added or changed an e2e test file, so a task that only deletes e2e files no longer runs the whole suite (Codex finding on PR 178).
- `ready.mjs` and `lifecycle-ready.yml` label each pull request that is ready to merge, and the issues it closes, `ready-to-merge`, take the label off when that stops, and close the original of an issue a member opened whose body says `Moved from <owner>/<repo>#<N>`; every agent run runs it, and on a review event a pull request that is not yet clean only loses labels (owner, 14 December 2026).
- improve starts one model run at a time per seat, since parallel runs share one usage limit (meme-protocol #50 and #51, 13 December).

- The acceptance report has one `Visual proof` line that links each e2e criterion to its screenshot (up to 4, from `$PROOF_DIR` of the tests job) or names it `no image`; every gate artifact expires after 7 days, and a spec review carries at most 4 criteria (serio-focus#173).
- The gate and agent workflows install chromium without `--with-deps`, so the e2e setup never runs apt: on ubuntu-26.04 image 20261207.23.1 some AWS runners boot with an empty Ubuntu apt source (actions/runner-images#15501), and the preinstalled Google Chrome already brings the libraries chromium needs.
- The acceptance limits count a test case whose name the pull request also removes as an existing test, and count each test file's growth with or without criteria, so rewrapped, moved or trimmed tests no longer fail them; the tester's rules name both limits (serio-focus#168).
- Each archived run record keeps `trace.failures`: the tool and the first 200 characters of each failed call's result text, next to the per-tool counts (serio-focus#169).
- write-tests runs the unit and e2e commands after `mkdir -p junit`, as the gate does, so a JUnit reporter no longer fails on a missing folder (serio-focus#169 write-tests run 47780665597).
- improve proves a `spec-review` edit with one run, and a second only when its verdict differs from the last run before the edit; `deliver` keeps three runs in a row (owner, 7 December 2026).

- The session card fetches with prune, deletes local branches whose work is already on the default branch and names them, and tells the agent to report what each leftover holds before it finishes or rejects it (ops#187).

- No file or name in the repository says manifest any more: `plugin.json` is called the plugin file (owner, 29 November 2026).

- `docs/MANIFEST.md` and its generator are removed; nothing counts startup context any more (owner, 29 November 2026).
- A pull request without a lifecycle task counts only how much each test file grows, so editing or trimming tests no longer fails the 40-lines-per-criterion limit; adding a test case still fails.
- The suite no longer fails on the size of the startup card (1950 characters) or of an agent or skill description (300 characters) (owner, 29 November 2026).
- A local session runs every step itself until the result is verified and ends its turn only while a run it watches is going, at a gate a person owns such as a merge, for a critical issue, or for information it cannot get from the repository, the conversation or its tools (owner, 29 November 2026).
- The deliver card has one `Fixes <owner>/<repo>#N` line for every issue the pull request finishes, also on a local pull request for an ops issue, so merging it closes the issue; before, local pull requests only mentioned ops issues and none closed.
- For a ready review with no criteria, the acceptance report counts the net lines each test file grows by, so a removal task that trims test files no longer fails the 40-lines-per-criterion limit (audioblog#172); every other pull request still counts every added test line.
- The tester finds a page element inside the region the behaviour names and matches its text exactly, so a word elsewhere on the page cannot make a locked test fail on correct code (poludzku#12: a page-wide substring match hit body text).
- A stage runs its shell commands without the `CLAUDECODE` marker, as the gate does (`CLAUDE_ENV_FILE`), so a tool that detects an agent behaves as in CI: Astro 7 no longer starts `astro dev` and `astro preview` as detached background servers, and Playwright's web server no longer exits early and keeps its port.
- A removal task proves itself with review checks: the tests run deletes or trims the tests, cases and skills those checks name before the lock, so no criterion has to name the removed feature.
- A spec review's check names the owner criteria it covers (`checks` of `{ from?, text }`), so a ready review that sends layout or config outcomes to checks publishes instead of parking as no valid result; an owner e2e criterion is never only a check.
- The guard denies a local `gh`, `git commit`, `git tag`, `git notes` or lifecycle `act` call whose command or any file it names carries eight words in a row the owner typed in this session's chat (Claude Code or Codex), so chat words never reach GitHub; commands, paths and URLs the owner pasted do not count.
- A lifecycle pull request carries every closing line of its task (`Fixes <owner>/<repo>#N`), so merging it also closes the issue the task fixes in another repository, such as the ops draft it came from.
- improve writes only its serio-focus branch and pull request and the task's issue, never waits for a person before End, and treats a step that needs one as a lifecycle defect; spec-review no longer recommends a person-merged setup pull request, and the tester's Load row names no runtime API.
- A `pr-loop` run that pushed nothing parks the pull request and a red CI does not start it again on that head; `write-tests` starts again from `spec-ok` only when the spec text changed since the last tests run that pushed (the spec hash taken at its start); a tests run counts once it pushed its own head or parked, on the issue or its draft, never for a fork pull request; the no-push and write-tests park lines stay in the 20-line status log; and the third tests run of a task parks with one decision.
- A read-only `gh api` call retries twice on a network timeout or reset, so one dropped connection no longer aborts a whole snapshot.
- In a local attended session deliver runs `/ship`'s steps itself: push, pull request, `/code-review` in place of its own review, then the desktop app's Auto-fix with `pr-loop` on each event; pr-loop never runs while a `/ship` or `/steward` watch runs.
- Unattended spec-review reads with Read, Glob and Grep only and opens each skill and named file in full; write-tests runs each repository command on its own with output to the terminal, reads the deliver agent table before dispatching, and takes the e2e command from the lifecycle gate inputs; write-tests and deliver name a command that fails for a cause outside the task instead of stopping a process or changing the environment.
- A review bot whose reply says its usage limit is reached (Codex) never blocks pr-loop: the reviewer's `ready` on the whole diff at the head stands in; findings the bot already posted still need an answer.
- The session card lists local leftovers (uncommitted work, branches, worktrees, stashes) with one action each; git only, no network call.
- The tester tests only behaviour a caller sees and extends the test that covers the boundary; versions, sizes, layout, documents and config get no test.
- One status comment per issue is edited in place: step, result, next action, log.
- A code owner's `spec-ok` without a ready review accepts the latest reviewed criteria and is logged; a missing review stops it.
- `tests-ok` as an issue label answers with the exact action.
- A finished result is kept whatever the turn count; turn caps (40/80/160/60) are a runaway guard.
- One schema file holds the spec-review limits; long text is shortened, not dropped.
- Spec review never asks consent for content the issue supplies.
- Unrouted labels start no runner.
- Ponytail 5.3.3 runs in cloud runs.
- Each run uploads an eval record.
- The spec review names the test of each criterion, an existing one or a new behaviour name; the acceptance report checks that test by name, not `#<issue> AC<n>` titles.
- Tests read content from where it is stored; skills hold no content, ticket numbers or plugin rules; a content-only task adds no test and leaves the skills unchanged.
- The tests run reviews its tests before it publishes them: every assertion can pass once its behaviour exists; a change to the tests themselves needs a criterion of its own.

| Version | Date | Change |
|---|---|---|
| 2.2.0 | 2026-12-29 | Two lifecycle paths with a local-dev label; tasks of up to 8 assertion criteria; Codex gives the final review and ready-to-merge marks what a person may merge; chat words never reach GitHub; no hand-kept counts, line limits stay and are checked |
| 2.1.0 | 2026-11-17 | Tests run passes the repository's checks; spec review knows the agent's limits; the model session holds no write token, so private repositories run; no fix run from the draft's red CI; one note per run; pr-loop ends at its push; a reply says what an issue or decision is, never its number alone; the spec form asks for a criterion on the built page |
| 2.0.0 | 2026-11-13 | Lifecycle 2.0: every stage starts from one brief and leaves a note with turns and cost; a trigger that cannot start answers; the acceptance report lists size and gate files; the guard keeps model choice, the unattended edit rule and the mail deny; the shell judge, holds, fan-out hook and guard benchmark are removed |
| 1.32.1 | 2026-11-13 | A pruning push stops once; a run that ends without a note posts a fallback step note |
| 1.32.0 | 2026-11-13 | Pushes and worktrees run, force and delete pushes stop once; fit-first coding rules; the repository skill is the specification; one model and effort table for agents; a step note on every lifecycle run; npm run verify |
| 1.31.0 | 2026-11-12 | Repository skills are written and locked with the tests; lifecycle runs allow every shell form and log the full transcript; a pushed retry clears needs-human on the pull request; people merge through an exempt ruleset entry |
| 1.30.0 | 2026-11-11 | One lifecycle flow for manual and automatic runs; push stops once again locally; lifecycle workflows default to main, accept a SHA and keep the host model |
| 1.29.0 | 2026-11-01 | Preserve native permissions and owned Codex roles; make upkeep checks read-only; deny repeated email sends; fix shell substitution and PowerShell guard bypasses |
| 1.28.0 | 2026-10-28 | guard denies once with a note, never asks; the identical retry within 10 minutes runs and is audited; commit runs; push, worktrees, gh issue create and MCP sends stop once; named workflows run |
| 1.27.0 | 2026-10-27 | neurodivergent wording; pr-loop works with any reviewer, bot or CI; suite cut to 300 lines of core checks; subagent calls must name model and effort; commit and push ask first |
| 1.26.0 | 2026-10-27 | Committed permission baseline, state root ~/.serio-focus, architect read-only, doctor checks, OpenCode adapter removed, empty Codex receipts skipped, CI actions pinned |
| 1.25.0 | 2026-10-14 | Stop hook receipt.mjs writes one session row per turn to audit/: project, branch, title, API calls, tokens, edited files; read from the transcript, no agent action |
| 1.24.0 | 2026-10-13 | Tester agent on and deliver ships the branch; commit and push run; deletes ask only when git cannot restore the data (Claude asks, Codex and OpenCode hold); neurodivergent reply rules in the session card; audit and wave state move to the plugin data dir; tiles, flood figure and score badges removed |
| 1.23.0 | 2026-10-13 | Close shell guard bypasses, preserve wave claims, redact denial logs and restore required CI coverage |
| 1.22.0 | 2026-10-12 | Agents architect, coder and reviewer with deliver and pr-loop skills; tester draft disabled; Codex role agents written by setup; guards cut to git lock, delete lock, fan-out cap and audit; read budget, web cap, receipt, quota note and rescue removed as native duplicates or unprovable; Git Bash temp deletes pass; one hooks file serves Claude and Codex; corpus scored in the suite and published for the README badges |
| 1.20.1 | 2026-09-27 | Send the 80% usage note to each parallel session |
| 1.20.0 | 2026-09-27 | Disable stall hold |
| 1.19.1 | 2026-09-27 | limit note main-only after two hits; delegate nudges for reads, web and journal polls; per-call review routing; marketplace install via claude plugin |
| 1.19.0 | 2026-09-26 | marketplace-only installs: install drops the manual registry pin instead of copying the checkout into the cache, doctor checks the marketplace wiring |
| 1.18.0 | 2026-09-26 | a note at 80% of a usage window, learned from the last limit hit: main documents all work, subagents return; a subagent or workflow agent() with no type runs as serio-focus:worker; re-reads pass after a cd, a write in the same command, a truncated shell output or a denied call |
| 1.17.0 | 2026-09-24 | dispatch with no or a denied tier runs as sonnet instead of being refused; effort high and fixed agent() lists pass; temp and build deletes via variables, cd, .wrangler and dist-* pass, .. held; commands after if, then, do or while are judged; settings lock only commit, push and history rewrites; audit adds version, agent and call ids, a session outcome line and settings denials |
| 1.16.0 | 2026-09-24 | serio namespace: SERIO_* env, serio CLI, runtime home, no handoff compat |
| 1.15.0 | 2026-09-23 | stall hold: dispatch and web held after 1M fresh tokens with no repo change, subagents told to return; receipt shows only what the guard did; missing model and agent count reported together with the fix; effort text in prompts, 3+1 waves, image reads and to-do tools no longer blocked |
| 1.14.0 | 2026-09-23 | web cap per subagent raised to 60 so it stops runaways only; CLAUDE.md renamed AGENTS.md with behaviour rules only, layout and commands moved to CONTRIBUTING |
| 1.13.0 | 2026-09-23 | workflow agent() calls name a model, read ledger keyed per agent_id, 10 web calls per subagent, StopFailure copies files written outside the repo into .claude/rescue, receipt shows spend per message id, agents, top-tier agents and repo edits, comments removed |
| 1.12.7 | 2026-09-16 | docs match the 1.12.6 guard: replay says Read and Bash only, SECURITY names Write/Edit/Grep/Glob as uncovered, README splits the 24KB trim from the shell hold, receipt described as conditional, flood figure 17 held not 40 |
| 1.12.6 | 2026-09-16 | slim pass: cut task-loop, query budget, shell rewrite, AB and flood runners, lifetime ledger, frozen results; receipt reports only what the guard kept out and stays silent otherwise; audit gains session and rule; keywords drop the solo-founder framing |
| 1.12.4 | 2026-09-15 | Blocked-only audit log, Wilson eval intervals, full-only guard |
| 1.12.3 | 2026-09-15 | final-state flow, card memory trim, bridge to opencode, nonprofit hero |
| 1.12.2 | 2026-09-14 | demo blocks render red again (deny read from stdout), svg loop resets clean; readme carries the serio logo and neurodivergent quality-of-life framing |
| 1.12.1 | 2026-09-14 | rename handoff-os to serio-focus: plugin id, paths, agent references, docs and URLs; HANDOFF_* env and generic handoff wording unchanged |
| 1.12.0 | 2026-09-14 | action-first guard verdicts, OpenCode reply sync, suite cut 39 to 28 |
| 1.11.0 | 2026-09-14 | ask-first holds, bridge restored, bare dispatch held |
| 1.10.3 | 2026-09-13 | delegate nudge on by default (HANDOFF_DELEGATE=0 to silence): read refusals and the session card point at serio-focus:scout/runner, agent descriptions route proactively, model-less workflow waves warn they inherit the parent model |
| 1.10.2 | 2026-09-12 | scripts split into entry points and lib; A/B run 4 |
| 1.10.1 | 2026-09-12 | remove shell tricks parser |
| 1.10.0 | 2026-09-11 | Guard messages report what happened and stop. HANDOFF_GIT_WRITE gates branch, commit and push, 0 by default; a pull request and every read stay open. Stop receipt is one line in tokens, and all-time folds every session in the root. demo.svg is captured from a live guard run. A benchmark run that produced no turn no longer overwrites committed results. |
| 1.9.2 | 2026-09-11 | No rule bounds a long session: whole-file count rule and session read ceiling removed. Every guard message is one line. No dollar value anywhere. Stop receipt reports tokens kept out of context, session and all-time. Figures carry the headline only, demo shows a wave of 100 |
| 1.9.1 | 2026-09-10 | read bookings rolled back on a refused shell command, capped workflow frees its wave, verify gate scoped to sessions that wrote since the last proving run, runner root named, stand-down counter reset, compact resets query dedup, notebook and multi edits audited |
| 1.9.0 | 2026-09-10 | restored live-ledger and what-ships render targets |
| 1.8.0 | 2026-09-10 | three-line Stop receipt, readme hero and collapsibles, dead tests dropped |
| 1.7.0 | 2026-09-10 | rewrite instead of refuse, every read shape booked, enforced delegation, waves and redirects counted, per-session receipt, claims audit |
| 1.6.0 | 2026-09-10 | version bump so the installed hook updates; gated counter for verify gate and citation contract; 1.6 plan, comparables, Track B protocol |
| 1.5.42 | 2026-09-09 | cowork workspace bash payloads judged, readme states cowork/opencode support |
| 1.5.41 | 2026-09-09 | gitleaks out, dependabot watches actions, opencode install and update notes |
| 1.5.40 | 2026-09-09 | opencode reads and writes judged via arg aliases, denials land in audit, user-facing opencode notes |
| 1.5.39 | 2026-09-09 | legacy ledger lines purged, opencode dispatches model-agnostic, post-merge opencode install notes |
| 1.5.38 | 2026-09-09 | opencode bridge always on with install notes, params reviewed unchanged |
| 1.5.37 | 2026-09-09 | core judges exported for reuse, opencode bridge feeds session data, actionlint and gitleaks gates, multi-repo benchmark, tax in doctor |
| 1.5.36 | 2026-09-09 | README intro states what the plugin does and why it is unique, chips grouped, prose framed as quotes |
| 1.5.35 | 2026-09-09 | one markdown writer so upkeep is a no-op after release, upkeep:check gate shared with CI, README rewritten for humans |
| 1.5.34 | 2026-09-09 | cost reframed as context tax: footprint vs kept-out net per window, spawn ms demoted to footnote |
| 1.5.33 | 2026-09-09 | stats on by default (HANDOFF_STATS=0 to silence), verify gate prints lifetime totals, upkeep stops auto-bumping versions |
| 1.5.32 | 2026-09-09 | changelog generator emits a table row, matching the file it writes; README states which surfaces run hooks; CONNECTOR_ALLOW covered by two corpus allow-cases (68 cases, 29 negatives); covers 1.5.22-1.5.31, bumped without a release row |
| 1.5.21 | 2026-09-08 | dedup credits byte-identical re-reads only; cap and ceiling book `deferred`; cache telemetry and transcript reader removed; benchmark reads the audit ledger only; per-agent dedup key `<agent>\|<target>`; runner returns verdicts; manifest lists agents; unwrap single-dash `-Command` |
| 1.5.12 | 2026-09-07 | narrowed guard false positives; shell-call audit; one test file; subagent gate plus `HANDOFF_DENY_SUBAGENT_MODELS` (default `opus,fable`); main model stays free choice |
| 1.5.1 | 2026-09-06 | benchmark report on release; removed dependabot, funding, issue-template clutter; guard-actions savings line with `HANDOFF_STATS=1`; nested-shell unwrap; shell-delete, `gh api` mutation, interpreter-egress, destructive-SQL, protected-redirect blocks; egress lock; git open except merge and delete; read, query, dispatch budgets; fan-out cap; whole-file limit; session ceiling; verify gate; scout citation contract; audit ledger; three skills; one scout; zero-input setup |

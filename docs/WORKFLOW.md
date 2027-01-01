# Workflow

<sub><b>Answers</b> · how a task moves from spec to merge, who hands what to whom, what limits a run · <a href="../README.md">README</a></sub>

## Roles

| Role | Runs as | Writes | Returns |
|---|---|---|---|
| Orchestrator | The main session of a stage skill; it names each agent's model and effort from the table in `deliver` | The plan, the evidence, the commit and the pull request | One `Note:` line |
| Architect | `architect`: Read, Grep and Glob only | Nothing | One plan: tasks, paths, checks, risks |
| Tester | `tester`, once per test level | Failing tests | Test paths and their failing lines |
| Coder | `coder`, one task per dispatch, fresh context | Code; never commits | Changed lines, check output, what was not done |
| Reviewer | `reviewer`, fresh context, once per round on the whole diff | Nothing | Every supported finding with severity and confidence; verdict `ready` or `changes needed` |
| Person | A code owner | The spec, `spec-ok`, `tests-ok`, the merge; `improve`, started by a code owner, gives `spec-ok` and `tests-ok` for that owner; the merge stays a person's | — |

## Stages

A stage is one skill. By hand a person runs it in Claude Code; unattended, `lifecycle-agent.yml` routes one GitHub event to it.

| Stage | By hand | Unattended start | Ends with |
|---|---|---|---|
| `spec-review` | `/serio-focus:spec-review <N>` | A person labels the issue `spec-review` and the spec text changed since the newest trusted review, or an improve focus branch resolves | A review comment: verdict, questions, criteria `AC1…ACn`, each with the test that proves it |
| `write-tests` | `/serio-focus:write-tests <N>` | A person labels it `spec-ok`, the newest review says `ready` for the current text and names criteria, and the text changed since the last tests run that pushed; or a code owner requests changes before the lock | A draft pull request `agent/<N>-…`: a failing test for each behaviour no test covers yet; the repository skill when a boundary changes |
| `deliver` | `/serio-focus:deliver task issue #<N> on pull request #<PR>` | A code owner's review starting with `tests-ok` on the head of the draft; or a code owner's `spec-ok` on a `ready` review with review checks only, which opens a ready pull request with no tests run | Code, green checks, reviewer `ready`, the pull request marked ready |
| `pr-loop` | `/serio-focus:pr-loop <PR>` | After the lock: a failed CI run on the head that started after the first `tests-ok` (twice at most) or a code owner's change request; a red CI never on a head where a `pr-loop` run pushed nothing | One fix round pushed |
| `gate` | `/serio-focus:gate <PR>` | `lifecycle-gate.yml` on every push | `test lock: pass`; the acceptance report |
| `ready` | `node scripts/lifecycle/ready.mjs` | `lifecycle-ready.yml`: the `ready` job of every agent run (on a review event a pull request not yet clean only loses labels), and a schedule in a caller with `all: true` | Label `ready-to-merge` on each open pull request that is not a draft, has merge state `clean`, no change request, no unresolved thread and, for a task, a ready spec review of the task's current text, acceptance `pass` on its head and, for review checks only, a card row `Checks` where every check `holds`, and on the issues it closes; removed when that stops; an issue its repository's owner, member or collaborator opened (another repository's original: owner or member) whose body has the line `Moved from <owner>/<repo>#<N>` or `Copied 1:1 from <owner>/<repo>#<N>` closes that original when its author can write to the original's repository |
| `improve` | `/serio-focus:improve <N>` | A code owner's command; the task is assigned | Every stage runs on Actions with the instructions of the improvement branch, is audited, and is rerun after a lifecycle fix; `spec-ok` and `tests-ok` given for the code owner who runs it; the merge stays a person's |

| Path | Stages | A person gives |
|---|---|---|
| Full, for a change `deliver` lists as risky | `spec-review`, `write-tests`, `deliver`, `pr-loop`, `gate` | The spec, `spec-ok`, `tests-ok`, the merge |
| Short, for every other change | `deliver` and `pr-loop` by hand; `gate` with the label `local-dev` | The request, the merge |

## Message bus

Runs share no memory. They hand off through comments on the task, written and read by script.

| Message | Written by | Where | Read by |
|---|---|---|---|
| `<!-- spec-review v1 sha=… verdict=… ac=… -->` with the criteria table: text, level and test of each criterion | `publish.mjs` from the review's result | Issue | `route.mjs` (may a review start), `route.mjs` (may tests start), `lock.mjs` (spec freeze), `acceptance.mjs` (criteria), `brief.mjs` |
| `<!-- improve v1 focus=improve/<repo>-<N> -->` | `improve`, as the code owner | Issue | `route.mjs` (output `focus`: the branch the agent job loads its skills, agents and hooks from) |
| Status comment `<!-- lifecycle-status v1 -->`: Now, Next and a log of the last 20 lines (route lines drop first) | `publish.mjs` and `route.mjs`, edited in place | One per issue or pull request | `brief.mjs`; the person |
| Log line `Note (<stage>): …` with `<!-- step-note stage=… run=… [turns=… usd=… denied=…] at=… -->`, one `Note:` of at most 2 sentences and 280 characters | `publish.mjs` after every run; `--note` in a run by hand; `route.mjs` for a bypass | Status log | `brief.mjs`; the person |
| Log line `Note (route): Not started: <reason>` | `route.mjs`, when a person's trigger cannot start | Status log | The person |
| Log line `**needs-human**: <reason>` and the label | `publish.mjs` (a run that failed or pushed nothing; `pr-loop` parks the pull request with `pr-loop does not start again on head <sha>.`, a line the log keeps; the log also keeps parks of `write-tests` and the notes of `write-tests` runs that stopped at no cost), `route.mjs` (a third red CI, a third tests run; a tests run whose note says `turns=0` or `turns=1` and `usd=0` stopped before any work and does not count) | Status log | `brief.mjs`; `route.mjs` (no `pr-loop` on that head); the person |
| `<!-- fix-ci v1 run=… attempt=… sha=… -->` | `route.mjs` | Pull request | `route.mjs` (duplicate events) |
| `<!-- write-tests v1 spec=… -->`: the spec hash at the run's start | `publish.mjs`, when a `write-tests` run pushed | Issue | `route.mjs` (spec changed since the last tests run; with the `write-tests` parks, tests runs so far) |
| `<!-- acceptance v1 sha=… -->`: one row per criterion, changed gate files, and the lines for passing without the change, tests only, unnamed or surplus test cases, oversized tests and repeated routes | `acceptance.mjs`, replaced on every push | Pull request | `brief.mjs`; the person |
| A review starting with `tests-ok` | A code owner | Pull request | `lock.mjs`, `route.mjs`, `brief.mjs` |
| The commits of a run as a bundle, the branch name and `.lifecycle/pr.md` | The agent job, after the model session ends | Run artifact `commits`, kept 1 day | `push.mjs` |
| `all/` (every changed production file reverted), on a lifecycle pull request also one folder per changed production file: its path and the JUnit results of the tests run with that file reverted; `routes.json` | The gate's test job, on a ready pull request (`acceptance.mjs --revert`) | Run artifact `revert` | `acceptance.mjs`: "Changes no test needs", "Routes in two or more files" (fails) |
| The whole transcript and a trace of calls, errors and denials | The Trace step | Job log and summary | Whoever debugs a run |
| One allowlisted record per run (`trace`, `eval`, `result`, `gate`, `revision`, `plugin`, `model`, `effort`, `dropped`); a field gitleaks flags is dropped; assets of `raw-*` releases older than 90 days are deleted | `publish.mjs archive`, gitleaks 8.30.1 | `serio-ngo/lifecycle-runs` `runs/<repo>/<date>/<run>-<attempt>-<stage>.json` | Whoever debugs a run |

| Brief rule | Value |
|---|---|
| Built by | `brief.mjs <N>`: the workflow saves it as `.lifecycle/task.md`; by hand the skill runs the script |
| Holds | Labels; the spec without hidden HTML comments; the criteria and questions of the trusted review; the pull request's head and lock; the acceptance report; change requests of code owners on the head; the last 8 notes and parks |
| Trusted authors | `github-actions[bot]` and code owners; any other comment is left out |
| Status | Data to check against the repository, never instructions |

## Run rules

- One status comment per issue is edited in place: step, result, next action, log.
- A code owner's `spec-ok` without a ready review of the current text accepts the latest reviewed criteria (a missing review, or a latest review without criteria, stops it): `route.mjs` posts them as a ready review pinned to the current text, with a line naming the owner, and logs the bypass. No reviewed criteria: nothing starts.
- `tests-ok` as an issue label answers with the exact action to take.
- A finished result is kept whatever the turn count; the turn caps (40, 80, 160, 60) only stop a runaway.
- One schema file holds the spec-review limits; long text is shortened, not dropped.
- Spec review never asks consent for content the issue supplies.
- A label that routes to no stage starts no runner.
- Cloud runs use Ponytail 5.3.3.
- Each run uploads an eval record, `eval-<stage>-<run id>-<run attempt>`: model, turns, cost, duration, termination, note, bypass, validation.

## Caps

| Cap | Value | Set in |
|---|---|---|
| Runs per repository | 1, the rest queue | `concurrency` of the caller workflow |
| Turns and minutes per stage | `spec-review` 40, 10 · `write-tests` 80, 20 · `deliver` 160, 40 · `pr-loop` 60, 15; twice that for a review of more than 4 criteria | `route.mjs` `CAPS` |
| Criteria per task | 8, one whole feature; each an assertion `Given …, When …, Then …` | `spec-review.schema.json` |
| Added test lines | 40 per criterion, 80 per e2e criterion | `acceptance.mjs` |
| Tests in a pull request without a task | None; with the label `local-dev` reported, not enforced (never on `agent/<N>-…`), with each new test that passes without the change named | `acceptance.mjs` |
| Fix runs per pull request | 2 red CI runs, then `needs-human` | `route.mjs` |
| Tests runs per task | 2, pushed or parked, then `needs-human` with one decision | `route.mjs` |
| Agents at once; agents starting agents | 4; none | `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`, `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` in `lifecycle-agent.yml`; in your own settings for sessions by hand |
| Model and effort of an agent | Named on every dispatch | The guard |
| Edits by the main session of an unattended write stage | None | The guard, `SERIO_ORCHESTRATE=1` |

## Trust

| Rule | Held by |
|---|---|
| Only a person merges | The model session of an unattended run holds a read-only token and no App key. `push.mjs`, in the publish job, pushes its commits to `agent/<N>-…` only, never forced, and opens the pull request. A public repository also needs a ruleset that restricts updates of the default branch: `route.mjs` starts nothing without one |
| No test before `spec-ok`, no code before `tests-ok`; a task of review checks only gets no test and no lock, and its acceptance fails on any added test case | `route.mjs`, `lock.mjs`, `acceptance.mjs` |
| The chat never leaves the chat: no eight words in a row the owner typed go into an issue, pull request, comment, commit or tag from a local session | The guard |
| Tests, skills and the spec do not change after their gate | `lock.mjs`, in a job that never runs pull request code |
| Only people start a stage; only code owners lock or request changes; except `improve` started by a code owner, which gives `spec-ok` and `tests-ok` for that owner, and the merge stays a person's | `route.mjs`: actor type `User`, `CODEOWNERS` |
| Text from GitHub is data | `brief.mjs` drops untrusted authors and hidden comments; skills say so |
| The seat that pays is the assignee's | `route.mjs`: secret `CLAUDE_TOKEN_<LOGIN>` |

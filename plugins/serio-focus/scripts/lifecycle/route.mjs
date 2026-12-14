#!/usr/bin/env node
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { check } from './lock.mjs';
import { comment, note, ownerLevels } from './publish.mjs';
import { all, fixMarkers, isStatus, issueOf, lockOf, lockReview, NO_PUSH, one, owners, ownersOf, owns, park, person, robot, send, specComment, specMarker, status, specSha, statusLog, taskOf, TESTS_PARK, FREE_TESTS, testsOk } from '../lib/lifecycle.mjs';

const FOCUS = new URL(JSON.parse(readFileSync(new URL('../../.claude-plugin/plugin.json', import.meta.url))).repository).pathname.slice(1);
const CAPS = { 'spec-review': [40, 10], 'write-tests': [80, 20], deliver: [160, 40], 'pr-loop': [60, 15] };
export const caps = (stage, size = 0) => (CAPS[stage] || [0, 1]).map((v) => (size > 4 ? v * 2 : v));

export function route(name, ev, s) {
  const stop = (why, tell) => ({ stop: why, tell });
  const focus = (n) => {
    const named = (s.comments?.(n) || []).filter((c) => owns(c.user, s.own)).map((c) => /^<!-- improve v1 focus=(\S+) -->\s*$/m.exec(c.body)?.[1]).filter(Boolean).pop();
    return /^improve\/[a-z0-9-]+$/.test(named) && s.branch(named) ? named : '';
  };
  const run = (stage, issue, extra = {}) => {
    const tell = extra.bot ? undefined : extra.pr || issue, login = s.issue(issue).assignees?.[0]?.login;
    if (!s.guarded && !s.private) return stop('the default branch has no ruleset that restricts updates', tell);
    if (!s.own.size) return stop('CODEOWNERS names no person; team owners are not resolved', tell);
    if (!login) return stop('the issue has no assignee', tell);
    return { stage, issue, assignee: login, ...extra, focus: focus(issue), size: stage === 'spec-review' ? ownerLevels(s.issue(issue).body).length : specMarker(s.comments?.(issue) || [], s.own)?.ac.length || 0 };
  };
  const optedIn = (n) => (s.issue(n).labels || []).some((l) => (l.name || l) === 'spec-ok');
  const checksOnly = (n) => { const m = specMarker(s.comments(n), s.own); return m?.verdict === 'ready' && m.sha === specSha(s.issue(n)) && !m.ac.length; };
  const tests = (n, extra = {}) => {
    const wrote = s.comments(n).filter((c) => robot(c.user)).map((c) => /^<!-- write-tests v1 spec=([0-9a-f]{12}) -->$/.exec(c.body || '')?.[1]).filter(Boolean);
    const draft = s.openPulls().find((p) => taskOf(p) === n), spec = specSha(s.issue(n));
    if (!extra.accept && checksOnly(n) && !optedIn(n)) return stop('the review holds review checks only: a code owner adds spec-ok to start deliver', n);
    if (extra.accept ? !/^\| AC\d+ \|/m.test(extra.accept) : checksOnly(n)) return draft && !draft.draft ? stop(`pull request #${draft.number} delivers this task; request changes on it`, n) : run('deliver', n, { spec, ...extra, ...(draft ? { pr: draft.number, ref: draft.head.ref, sha: draft.head.sha } : {}) });
    const log = [n, draft?.number].filter(Boolean).flatMap((k) => s.comments(k)).filter((c) => isStatus(c, s.own)).flatMap((c) => statusLog(c.body));
    const free = new Set(log.map((l) => FREE_TESTS.exec(l)?.[1]).filter(Boolean));
    const runs = wrote.length + log.filter((l) => TESTS_PARK.test(l) && !free.has(/\/actions\/runs\/(\d+)/.exec(l)?.[1])).length;
    if (runs > 1) return { park: n, stop: `write-tests ran ${runs} times. Decide: write the tests by hand with /serio-focus:write-tests ${n}, or close the task` };
    if (!extra.pr && wrote.at(-1) === spec) return stop('the tests were written for this spec text; edit the spec to write them again, or request changes on the draft', n);
    return run('write-tests', n, { sha: draft?.head.sha, spec, ...extra });
  };
  const idle = (pr) => s.comments(pr.number).some((c) => isStatus(c, s.own) && statusLog(c.body).some((l) => NO_PUSH.exec(l)?.[1] === pr.head.sha));
  if (name === 'issues' && ev.action === 'labeled') {
    const n = ev.issue.number;
    if (!person(ev.sender) || ev.issue.pull_request) return stop('label is not from a person on an issue');
    if (ev.label?.name === 'spec-review') {
      const seen = specMarker(s.comments?.(n) || [], s.own)?.sha;
      if (seen === specSha(s.issue(n)) && !focus(n)) return stop(`the spec text is unchanged since the last spec review (${seen}): edit the spec to review it again`, n);
      return run('spec-review', n, { spec: specSha(s.issue(n)) });
    }
    if (ev.label?.name === 'tests-ok') {
      const draft = s.openPulls().find((p) => p.draft && taskOf(p) === n);
      return stop(draft ? `tests-ok is a review on draft pull request #${draft.number}: Review changes, Comment, text tests-ok` : 'tests-ok needs the draft pull request from the tests run first', n);
    }
    if (ev.label?.name !== 'spec-ok') return stop('label is not routed');
    const mark = specMarker(s.comments(n), s.own);
    if (mark?.verdict !== 'ready' || mark.sha !== specSha(s.issue(n))) {
      const earlier = specComment(s.comments(n), s.own), has = /^\| AC\d+ \|/m.test(earlier?.body || '');
      if (!owns(ev.sender, s.own)) return stop(`no ready spec review of the current issue text; ${has ? 'a code owner can accept the reviewed criteria by adding spec-ok' : 'add spec-review first'}`, n);
      const criteria = [...(earlier?.body || '').matchAll(/^\| AC(\d+) \| (.*) \| (unit|e2e) \| `([^`]+)` \|$/gm)].map(([, , text, level, test]) => ({ text: text.replace(/\\\|/g, '|'), level, test }));
      const kept = /^Review checks: (.+)$/m.exec(earlier?.body || '')?.[1];
      const accept = comment({ verdict: 'ready', criteria, checks: kept ? kept.split(/(?<=\)); /).map((k) => /^(?<text>.+) \(like (?<like>.+)\)$/.exec(k)?.groups || { text: k }) : [] }, specSha(s.issue(n)), `Accepted by ${ev.sender.login} without a ready review; open questions stay on the earlier review.`, s.issue(n).body);
      return accept ? tests(n, { bypass: ev.sender.login, accept }) : stop('no reviewed criteria to accept yet: add spec-review first', n);
    }
    if (checksOnly(n) && !owns(ev.sender, s.own)) return stop('a review with review checks only has no test lock, so only a code owner\'s spec-ok starts deliver', n);
    return tests(n);
  }
  if (name === 'pull_request_review' && ev.action === 'submitted') {
    const pr = s.pull(ev.pull_request.number), n = issueOf(pr.head.ref);
    if (!n || pr.head.repo?.full_name !== s.repo || pr.state !== 'open') return stop('not an open lifecycle pull request');
    if (!s.own.size && person(ev.review.user)) return stop('CODEOWNERS names no person; team owners are not resolved', pr.number);
    if (!owns(ev.review.user, s.own)) return stop('review is not from a code owner');
    const at = { pr: pr.number, ref: pr.head.ref, sha: pr.head.sha };
    if (testsOk(ev.review.body) && ev.review.state !== 'changes_requested') return !pr.draft ? stop('tests-ok on a ready pull request', pr.number) : ev.review.commit_id === pr.head.sha ? run('deliver', n, at) : stop('tests-ok is not on the current head', pr.number);
    if (ev.review.state !== 'changes_requested') return stop('review is not routed');
    if (!lockOf(s.reviews(pr.number), s.own) && !(checksOnly(n) && optedIn(n))) return tests(n, at);
    return run('pr-loop', n, at);
  }
  if (name === 'workflow_run' && ev.action === 'completed') {
    const w = ev.workflow_run;
    if (w.conclusion !== 'failure') return stop('CI did not fail');
    if (w.head_repository?.full_name !== s.repo || !issueOf(w.head_branch)) return stop('not a lifecycle branch of this repository');
    const pr = s.pulls(w.head_branch).find((p) => p.head.sha === w.head_sha);
    if (!pr) return stop('stale head or no open pull request');
    const reviews = s.reviews(pr.number), lock = lockReview(reviews, s.own);
    if (!lock && !(checksOnly(issueOf(pr.head.ref)) && optedIn(issueOf(pr.head.ref)))) return stop('no test lock yet');
    if (lock && w.created_at < reviews.find((r) => owns(r.user, s.own) && testsOk(r.body)).submitted_at) return stop('CI started before the first test lock');
    if (fixMarkers(s.comments(pr.number)).some((f) => f.run === w.id && f.attempt === w.run_attempt)) return stop('duplicate CI event');
    if (idle(pr)) return stop('a pr-loop run pushed nothing on this head');
    const jobs = s.jobs?.(w) || [], job = (name) => jobs.find((j) => j.name.endsWith(name));
    if (lock && job('tests')?.conclusion === 'success' && job('lock and acceptance')?.steps?.some((st) => st.name === 'Test lock' && st.conclusion === 'failure')) return stop(`tests pass and only the test lock fails; a person reads its "test lock:" line. Locked paths changed: review https://github.com/${s.repo}/compare/${lock.commit_id}...${pr.head.sha} and accept with a tests-ok review on the head. Any other cause: fix the spec review or spec-ok it names. Then gh run rerun ${w.id} --failed -R ${s.repo}`, pr.number);
    const red = new Set(s.failures(w).filter((f) => f.created_at > (lock?.submitted_at || '')).map((f) => f.id)).add(w.id);
    if (red.size > 2) return { park: pr.number, stop: `CI failed after 2 fix runs: ${w.html_url}` };
    return run('pr-loop', issueOf(pr.head.ref), { pr: pr.number, ref: pr.head.ref, sha: pr.head.sha, bot: true, marker: `<!-- fix-ci v1 run=${w.id} attempt=${w.run_attempt} sha=${w.head_sha} -->` });
  }
  return stop('event is not routed');
}

function selfTest() {
  const user = (login, type = 'User') => ({ login, type });
  const ada = user('ada'), eve = user('eve'), app = user('serio-agent[bot]', 'Bot'), actions = user('github-actions[bot]', 'Bot');
  const issue = { number: 7, title: 'Sum', body: 'AC1', assignees: [ada] };
  const sha = specSha(issue);
  const ready = { user: actions, body: `<!-- spec-review v1 sha=${sha} verdict=ready ac=1 -->` }, none = { user: actions, body: `<!-- spec-review v1 sha=${sha} verdict=ready ac= -->` };
  const checksEarlier = { user: actions, body: comment({ verdict: 'questions', criteria: [], checks: [{ text: 'Colour is #fff; border is none', from: [1], like: 'a.css:1' }, { text: 'Gap is 4px', from: [1], like: 'b.css:2' }], questions: [{ question: 'Which shade?', recommended: '#fff' }] }, '000000000000') };
  const earlier = { user: actions, body: comment({ verdict: 'questions', criteria: [{ text: 'Given a | b, When x, Then y', level: 'unit', test: 'x gives y' }, { text: 'Given 2, When Add, Then 3', level: 'e2e', test: 'Add shows the sum' }], questions: [{ question: 'Which locale?', recommended: 'pl-PL' }] }, '000000000000') };
  const lock = { user: ada, body: 'tests-ok', commit_id: 'h1', state: 'COMMENTED', submitted_at: '2026-01-02' };
  const fail = (id, created_at = '2026-01-03') => ({ id, created_at });
  const lockOnly = [{ name: 'gate / tests', conclusion: 'success' }, { name: 'gate / lock and acceptance', conclusion: 'failure', steps: [{ name: 'Test lock', conclusion: 'failure' }] }];
  const fix = (run) => ({ user: actions, body: `<!-- fix-ci v1 run=${run} attempt=1 sha=abc -->` });
  const wrote = (spec, who = actions, created_at = '2026-01-02T00:00:00Z') => ({ user: who, created_at, body: `<!-- write-tests v1 spec=${spec} -->` });
  const stopped = (usd, turns = 1) => ({ user: actions, body: `<!-- lifecycle-status v1 -->

**Log**
- Note (write-tests): The write-tests run ended without a note. <!-- step-note stage=write-tests run=123 turns=${turns} usd=${usd} denied=0 at=2026-01-03T00:00:00Z -->
- **needs-human**: the write-tests run did not finish: https://github.com/o/r/actions/runs/123. The agent said: limit reached <!-- park at=2026-01-03T00:00:01Z -->` });
  const parked = (why) => ({ user: actions, body: `<!-- lifecycle-status v1 -->\n\n**Log**\n- **needs-human**: ${why} <!-- park at=2026-01-03T00:00:00Z -->` });
  const idle = (head) => parked(`the run ended without a new push: u (pr-loop). pr-loop does not start again on head ${head}.`);
  const okIssue = { ...issue, labels: [{ name: 'spec-ok' }] }, edited = { ...issue, body: 'AC1 edited' }, readyEdited = { user: actions, body: `<!-- spec-review v1 sha=${specSha(edited)} verdict=ready ac=1 -->` };
  const pr = { number: 9, state: 'open', draft: true, head: { ref: 'agent/7-sum', sha: 'h1', repo: { full_name: 'o/r' } }, base: { repo: { full_name: 'o/r' } } };
  const state = (over = {}) => ({ repo: 'o/r', guarded: true, failures: () => [], own: owners('* @ada\n'), issue: () => issue, comments: () => [ready], reviews: () => [lock], pulls: () => [pr], openPulls: () => [pr], pull: () => pr, ...over });
  const label = (name, sender = ada) => ({ action: 'labeled', label: { name }, sender, issue: { number: 7 } });
  const review = (body, state_, who = ada, commit = 'h1') => ({ action: 'submitted', pull_request: pr, review: { user: who, body, state: state_, commit_id: commit } });
  const ci = (over = {}) => ({ action: 'completed', workflow_run: { id: 5, run_attempt: 1, conclusion: 'failure', head_branch: 'agent/7-sum', head_sha: 'h1', head_repository: { full_name: 'o/r' }, html_url: 'u', ...over } });
  const cases = [
    ['spec-review label', 'issues', label('spec-review'), state(), undefined],
    ['spec-review label after an edit', 'issues', label('spec-review'), state({ issue: () => edited }), 'spec-review'],
    ['spec-review label on unchanged text in an improve run', 'issues', label('spec-review'), state({ comments: () => [ready, { user: ada, body: '<!-- improve v1 focus=improve/r-7 -->' }], branch: (b) => b === 'improve/r-7' }), 'spec-review'],
    ['spec-ok label', 'issues', label('spec-ok'), state(), 'write-tests'],
    ['label from a bot', 'issues', label('spec-ok', app), state(), undefined],
    ['spec-ok without a review', 'issues', label('spec-ok'), state({ comments: () => [] }), undefined],
    ['spec-ok bypass accepting earlier criteria', 'issues', label('spec-ok'), state({ comments: () => [earlier] }), 'write-tests'],
    ['spec-ok bypass accepting earlier review checks only', 'issues', label('spec-ok'), state({ comments: () => [checksEarlier], openPulls: () => [] }), 'deliver'],
    ['spec-ok bypass with a newer review without criteria', 'issues', label('spec-ok'), state({ comments: () => [earlier, { ...ready, body: '<!-- spec-review v1 sha=000000000000 verdict=questions ac= -->' }] }), undefined],
    ['spec-ok bypass by a non-owner', 'issues', label('spec-ok', eve), state({ comments: () => [earlier] }), undefined],
    ['spec-ok bypass with a forged review', 'issues', label('spec-ok'), state({ comments: () => [{ ...earlier, user: eve }] }), undefined],
    ['tests-ok issue label', 'issues', label('tests-ok'), state(), undefined],
    ['spec-ok after an edit', 'issues', label('spec-ok', eve), state({ issue: () => ({ ...issue, body: 'AC1 edited' }) }), undefined],
    ['spec-ok with a forged marker', 'issues', label('spec-ok', eve), state({ comments: () => [{ ...ready, user: app }] }), undefined],
    ['no assignee', 'issues', label('spec-review'), state({ issue: () => ({ ...issue, assignees: [] }) }), undefined],
    ['tests-ok review', 'pull_request_review', review('tests-ok', 'commented'), state(), 'deliver'],
    ['tests-ok on an old head', 'pull_request_review', review('tests-ok', 'commented', ada, 'h0'), state(), undefined],
    ['tests-ok from a bot', 'pull_request_review', review('tests-ok', 'approved', app), state(), undefined],
    ['tests-ok from a stranger', 'pull_request_review', review('tests-ok', 'commented', user('eve')), state(), undefined],
    ['changes before the lock', 'pull_request_review', review('fix AC1', 'changes_requested'), state({ reviews: () => [] }), 'write-tests'],
    ['changes after the lock', 'pull_request_review', review('fix AC1', 'changes_requested'), state(), 'pr-loop'],
    ['tests-ok on a ready pull request', 'pull_request_review', { ...review('tests-ok', 'commented'), pull_request: { ...pr, draft: false } }, state({ pull: () => ({ ...pr, draft: false }) }), undefined],
    ['change request that starts with tests-ok', 'pull_request_review', review('tests-ok but AC2 is wrong', 'changes_requested'), state(), 'pr-loop'],
    ['owner of one path only', 'pull_request_review', review('tests-ok', 'commented', user('eve')), state({ own: owners('* @ada\n/docs/ @eve\n') }), undefined],
    ['red CI', 'workflow_run', ci(), state(), 'pr-loop'],
    ['stale head', 'workflow_run', ci({ head_sha: 'h0' }), state(), undefined],
    ['fork run', 'workflow_run', ci({ head_repository: { full_name: 'x/r' } }), state(), undefined],
    ['other branch', 'workflow_run', ci({ head_branch: 'main' }), state(), undefined],
    ['red CI before the lock', 'workflow_run', ci(), state({ reviews: () => [] }), undefined],
    ['red CI that started before the lock', 'workflow_run', ci({ created_at: '2026-01-01' }), state(), undefined],
    ['duplicate run', 'workflow_run', ci(), state({ comments: () => [fix(5)] }), undefined],
    ['second red CI', 'workflow_run', ci(), state({ failures: () => [fail(4), fail(5)] }), 'pr-loop'],
    ['red CI from before the lock', 'workflow_run', ci(), state({ failures: () => [fail(2, '2026-01-01'), fail(3, '2026-01-01'), fail(5)] }), 'pr-loop'],
    ['third red CI', 'workflow_run', ci(), state({ failures: () => [fail(3), fail(4), fail(5)] }), undefined],
    ['red CI only on the test lock', 'workflow_run', ci(), state({ jobs: () => lockOnly }), undefined],
    ['red CI on tests and the test lock', 'workflow_run', ci(), state({ jobs: () => [{ ...lockOnly[0], conclusion: 'failure' }, lockOnly[1]] }), 'pr-loop'],
    ['team-only code owners', 'pull_request_review', review('tests-ok', 'commented'), state({ own: owners('* @o/team\n') }), undefined],
    ['edited marker', 'issues', label('spec-ok', eve), state({ comments: () => [{ ...ready, created_at: 'a', updated_at: 'b' }] }), undefined],
    ['spec-ok again on the spec the tests were written for', 'issues', label('spec-ok'), state({ comments: () => [ready, wrote(sha)] }), undefined],
    ['spec-ok after the spec changed', 'issues', label('spec-ok'), state({ issue: () => edited, comments: () => [readyEdited, wrote(sha)] }), 'write-tests'],
    ['spec-ok with a forged tests marker', 'issues', label('spec-ok'), state({ comments: () => [ready, wrote(sha, eve)] }), 'write-tests'],
    ['second rewrite', 'issues', label('spec-ok'), state({ issue: () => edited, comments: () => [readyEdited, wrote(sha), wrote('000000000000')] }), undefined],
    ['changes before the lock on the same spec', 'pull_request_review', review('fix AC1', 'changes_requested'), state({ reviews: () => [], comments: () => [ready, wrote(sha)] }), 'write-tests'],
    ['red CI after a pr-loop run pushed nothing on this head', 'workflow_run', ci(), state({ comments: () => [idle('h1')] }), undefined],
    ['changes after a pr-loop run pushed nothing on this head', 'pull_request_review', review('fix AC1', 'changes_requested'), state({ comments: () => [ready, idle('h1')] }), 'pr-loop'],
    ['cap reached through a change request before the lock', 'pull_request_review', review('fix AC1', 'changes_requested'), state({ reviews: () => [], comments: () => [ready, wrote('000000000000'), wrote(sha)] }), undefined],
    ['bypass on the spec the tests were written for', 'issues', label('spec-ok'), state({ comments: () => [earlier, wrote(sha)] }), undefined],
    ['spec-ok after one tests run that pushed nothing', 'issues', label('spec-ok'), state({ comments: (k) => k === 7 ? [ready, parked('the run ended without a new push: u (write-tests).')] : [] }), 'write-tests'],
    ['a pushed and a parked tests run reach the cap', 'issues', label('spec-ok'), state({ comments: () => [ready, wrote(sha), parked('the run ended without a new push: u (write-tests).')] }), undefined],
    ['a deliver park is no tests run', 'issues', label('spec-ok'), state({ comments: () => [ready, wrote(sha), parked('the run ended without a new push: u (deliver).')] }), undefined],
    ['a spec defect park is no counted tests run', 'issues', label('spec-ok'), state({ comments: (k) => k === 7 ? [ready, parked('the run ended without a new push: u (write-tests).'), parked('the write-tests run found a spec defect: u. Remove and add the label spec-review.')] : [] }), 'write-tests'],
    ['two counted tests parks reach the cap', 'issues', label('spec-ok'), state({ comments: (k) => k === 7 ? [ready, parked('the run ended without a new push: u (write-tests).'), parked('the run ended without a new push: u (write-tests).')] : [] }), undefined],
    ['a failed tests run parked on the draft counts', 'issues', label('spec-ok'), state({ issue: () => edited, comments: (k) => k === 9 ? [parked('the write-tests run did not finish: u.')] : [readyEdited, wrote(sha)] }), undefined],
    ['a tests run that stopped before any cost does not count', 'issues', label('spec-ok'), state({ issue: () => edited, comments: (k) => k === 7 ? [readyEdited, wrote(sha), stopped('0')] : [] }), 'write-tests'],
    ['a tests run of several turns rounded to no cost counts', 'issues', label('spec-ok'), state({ issue: () => edited, comments: (k) => k === 7 ? [readyEdited, wrote(sha), stopped('0', 3)] : [] }), undefined],
    ['a tests run that stopped after a cost counts', 'issues', label('spec-ok'), state({ issue: () => edited, comments: (k) => k === 7 ? [readyEdited, wrote(sha), stopped('1.51')] : [] }), undefined],
    ['a change request after one failed tests run', 'pull_request_review', review('fix AC1', 'changes_requested'), state({ reviews: () => [], comments: (k) => k === 9 ? [parked('the write-tests run did not finish: u.')] : [ready] }), 'write-tests'],
    ['red CI on a new head after a pr-loop run pushed nothing', 'workflow_run', ci(), state({ comments: () => [idle('h0')] }), 'pr-loop'],
    ['forged no-push status', 'workflow_run', ci(), state({ comments: () => [{ ...idle('h1'), user: eve }] }), 'pr-loop'],
    ['a note that quotes the no-push line', 'workflow_run', ci(), state({ comments: () => [{ user: actions, body: '<!-- lifecycle-status v1 -->\n\n**Log**\n- Note (pr-loop): pr-loop does not start again on head h1. <!-- step-note stage=pr-loop run=1 -->' }] }), 'pr-loop'],
    ['spec-ok on a review with checks only starts deliver', 'issues', label('spec-ok'), state({ issue: () => okIssue, comments: () => [none] }), 'deliver'],
    ['spec-ok on a checks-only task whose pull request is ready', 'issues', label('spec-ok'), state({ issue: () => okIssue, comments: () => [none], openPulls: () => [{ ...pr, draft: false }] }), undefined],
    ['a change request on a checks-only task', 'pull_request_review', review('fix the colour', 'changes_requested'), state({ reviews: () => [], comments: () => [none], issue: () => okIssue }), 'pr-loop'],
    ['red CI on a checks-only task', 'workflow_run', ci(), state({ reviews: () => [], comments: () => [none], issue: () => okIssue }), 'pr-loop'],
    ['a change request on a checks-only task without spec-ok', 'pull_request_review', review('fix the colour', 'changes_requested'), state({ reviews: () => [], comments: () => [none] }), undefined],
    ['red CI on a checks-only task without spec-ok', 'workflow_run', ci(), state({ reviews: () => [], comments: () => [none] }), undefined],
    ['spec-ok on a checks-only task from a non-owner', 'issues', label('spec-ok', eve), state({ issue: () => okIssue, comments: () => [none], openPulls: () => [] }), undefined],
    ['spec-ok on a checks-only task after two tests runs', 'issues', label('spec-ok'), state({ issue: () => okIssue, comments: () => [none, ...['a', 'b'].map((x) => ({ user: actions, body: `<!-- write-tests v1 spec=${x.repeat(12)} -->` }))], openPulls: () => [] }), 'deliver'],
    ['a change request on a checks-only task whose spec changed', 'pull_request_review', review('fix the colour', 'changes_requested'), state({ reviews: () => [], comments: () => [none], issue: () => edited }), 'write-tests'],
    ['a failed pr-loop park that quotes the no-push line', 'workflow_run', ci(), state({ comments: () => [parked('the pr-loop run did not finish: u. The agent said: the run ended without a new push: u (pr-loop). pr-loop does not start again on head h1.')] }), 'pr-loop'],
  ];
  for (const [title, name, ev, s, want] of cases) assert.equal(route(name, ev, s).stage, want, title);
  const tells = [
    ['no assignee', 'issues', label('spec-review'), state({ issue: () => ({ ...issue, assignees: [] }) }), 7],
    ['tests-ok on an old head', 'pull_request_review', review('tests-ok', 'commented', ada, 'h0'), state(), 9],
    ['label from a bot', 'issues', label('spec-ok', app), state(), undefined],
    ['red CI on a task without an assignee', 'workflow_run', ci(), state({ issue: () => ({ ...issue, assignees: [] }) }), undefined],
  ];
  for (const [title, name, ev, s, want] of tells) assert.equal(route(name, ev, s).tell, want, title);
  const bypass = route('issues', label('spec-ok'), state({ comments: () => [earlier] }));
  assert.equal(bypass.bypass, 'ada');
  assert.match(bypass.accept, /\n\| AC1 \| Given a \\\| b, When x, Then y \| unit \| `x gives y` \|\n/);
  assert.deepEqual(specMarker([{ user: actions, body: bypass.accept }], owners('* @ada\n')), { sha, verdict: 'ready', ac: [1, 2] });
  const posted = [{ user: actions, body: bypass.accept }], ok = (c) => check({ pr: { draft: false, head: pr.head, base: { repo: { full_name: 'o/r' } } }, issue: { ...issue, labels: [{ name: 'spec-ok' }] }, comments: c, reviews: [lock], own: owners('* @ada\n'), changed: () => ['src/a.mjs'] }).ok;
  assert.deepEqual([ok(posted), ok([earlier])], [true, false]);
  const red = route('workflow_run', ci(), state());
  assert.equal(red.bot, true); assert.match(red.marker, /fix-ci v1 run=5 attempt=1 sha=h1/);
  assert.equal(route('workflow_run', ci(), state({ failures: () => [fail(3), fail(4), fail(5)] })).park, 9);
  const capped = route('issues', label('spec-ok'), state({ issue: () => edited, comments: () => [readyEdited, wrote(sha), wrote('000000000000')] }));
  assert.deepEqual([capped.park, capped.stage], [7, undefined]); assert.match(capped.stop, /Decide: /);
  assert.equal(route('pull_request_review', review('fix AC1', 'changes_requested'), state({ reviews: () => [], comments: () => [ready, wrote('000000000000'), wrote(sha)] })).park, 7);
  assert.deepEqual([route('issues', label('spec-ok'), state()).sha, route('issues', label('spec-ok'), state({ openPulls: () => [] })).sha, route('issues', label('spec-ok'), state({ openPulls: () => [{ ...pr, head: { ...pr.head, repo: { full_name: 'x/r' } } }] })).sha], ['h1', undefined, undefined], 'a spec-ok start passes the head of the task draft, never a fork, as the head before the run');
  assert.deepEqual([route('issues', label('spec-ok'), state()).spec, route('pull_request_review', review('fix AC1', 'changes_requested'), state({ reviews: () => [] })).spec], [sha, sha], 'a tests run carries the spec it starts from');
  const held = route('workflow_run', ci(), state({ jobs: () => lockOnly }));
  assert.deepEqual([held.tell, held.marker, held.park], [9, undefined, undefined]);
  assert.ok(held.stop.endsWith('https://github.com/o/r/compare/h1...h1 and accept with a tests-ok review on the head. Any other cause: fix the spec review or spec-ok it names. Then gh run rerun 5 --failed -R o/r'), held.stop);
  assert.deepEqual([route('issues', label('spec-ok'), state({ issue: () => okIssue, comments: () => [none] })).sha, route('issues', label('spec-ok'), state({ issue: () => okIssue, comments: () => [none], openPulls: () => [] })).ref], ['h1', undefined], 'a checks-only deliver continues an open draft, else starts from the default branch');
  assert.deepEqual([caps('deliver', 4), caps('deliver', 6), caps('none')], [[160, 40], [320, 80], [0, 1]], 'a feature of more than 4 criteria gets twice the turns and minutes');
  assert.equal(route('issues', label('spec-review'), state({ issue: () => ({ ...edited, body: ['### Acceptance criteria', ...[1, 2, 3, 4, 5, 6].map((k) => `${k}. item ${k}`)].join('\n') }), comments: () => [] })).size, 6, 'a first spec review takes its size from the owner criteria in the issue');
  console.log(`route self-test: ${cases.length + tells.length + 18} checks passed`);
}

function main() {
  const repo = process.env.GITHUB_REPOSITORY, seen = new Map(), ev = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  let guarded = false;
  try { guarded = all(`repos/${repo}/rules/branches/${ev.repository.default_branch}?per_page=100`).some((rule) => rule.type === 'update'); } catch { }
  const s = {
    repo, guarded, private: ev.repository.private, own: ownersOf(repo),
    jobs: (w) => { try { return all(`repos/${repo}/actions/runs/${w.id}/attempts/${w.run_attempt}/jobs?per_page=100`).flatMap((page) => page.jobs); } catch { return []; } },
    failures: (w) => all(`repos/${repo}/actions/workflows/${w.workflow_id}/runs?branch=${w.head_branch}&status=failure&per_page=100`).flatMap((page) => page.workflow_runs),
    issue: (n) => seen.get(n) || seen.set(n, one(`repos/${repo}/issues/${n}`)).get(n),
    comments: (n) => all(`repos/${repo}/issues/${n}/comments?per_page=100`),
    reviews: (n) => all(`repos/${repo}/pulls/${n}/reviews?per_page=100`),
    pull: (n) => one(`repos/${repo}/pulls/${n}`),
    branch: (name) => { try { one(`repos/${FOCUS}/branches/${name}`); return true; } catch (e) { if (/404/.test(e.stderr)) return false; throw e; } },
    openPulls: () => all(`repos/${repo}/pulls?state=open&per_page=100`),
    pulls: (branch) => all(`repos/${repo}/pulls?state=open&head=${repo.split('/')[0]}:${branch}`),
  };
  const r = route(process.env.GITHUB_EVENT_NAME, ev, s);
  if (r.tell) try { status(repo, r.tell, { now: `Not started: ${r.stop}.`, line: note(`Not started: ${r.stop}.`, 'route', process.env.GITHUB_RUN_ID) }); } catch { }
  if (r.park) park(repo, r.park, r.stop);
  if (r.accept) {
    send('POST', `repos/${repo}/issues/${r.issue}/comments`, { body: r.accept });
    try { status(repo, r.issue, { now: `${r.bypass} bypassed the spec review and accepted the reviewed criteria.`, next: r.stage === 'deliver' ? 'the deliver run opens the pull request' : 'the tests run writes a draft pull request', line: note(`Bypass: ${r.bypass} accepted the reviewed criteria without a ready review`, 'bypass', process.env.GITHUB_RUN_ID) }); } catch { }
  }
  if (r.marker) send('POST', `repos/${repo}/issues/${r.pr}/comments`, { body: r.marker });
  const [turns, timeout] = caps(r.stage, r.size);
  const out = { stage: r.stage || '', issue: r.issue || '', pr: r.pr || '', ref: r.ref || '', sha: r.sha || '', spec: r.spec || '', assignee: r.assignee || '', secret: r.assignee ? `CLAUDE_TOKEN_${r.assignee.toUpperCase().replace(/[^A-Z0-9]/g, '_')}` : '', bot: r.bot || '', bypass: r.bypass || '', focus: r.focus || '', turns, timeout };
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(out).map(([k, v]) => `${k}=${v}\n`).join(''));
  console.log(r.stage ? `stage ${r.stage} for issue ${r.issue}` : `stop: ${r.stop}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) (process.argv.includes('--self-test') ? selfTest : main)();

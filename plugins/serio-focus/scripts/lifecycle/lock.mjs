#!/usr/bin/env node
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { all, flag, lockOf, one, owners, ownersOf, raw, repoOf, specMarker, specSha, taskOf } from '../lib/lifecycle.mjs';

export const LOCKED = /^\.(claude|agents)\/skills\/|(^|\/)(tests?|__tests__|e2e)\/|[._-](test|spec)\.[^/]+$|(^|\/)test-[^/]+$|(^|\/)(playwright|vitest|jest)\.config\.[^/]+$/;

export function check({ pr, issue, comments, reviews, own, changed }) {
  const fail = (note) => ({ ok: false, locked: false, note });
  if (!taskOf(pr)) return { ok: true, locked: false, note: 'not a lifecycle pull request' };
  if (!own.size) return fail('CODEOWNERS names no person; team owners are not resolved');
  const mark = specMarker(comments, own);
  if (mark?.verdict !== 'ready' || !issue.labels.some((l) => l.name === 'spec-ok')) return fail('the spec has no ready review with spec-ok');
  if (mark.sha !== specSha(issue)) return fail('the spec changed after its review');
  const lock = lockOf(reviews, own);
  if (!lock && !pr.draft && !mark.ac.length) { const named = (changed(null) || []).filter((f) => LOCKED.test(f.filename)), grown = named.filter((f) => f.additions > 0 || f.status === 'added').map((f) => f.filename); return grown.length ? fail(`a task of review checks only adds no test or skill line: ${grown.join(', ')}`) : { ok: true, locked: false, note: `review checks only${named.length ? `; removed from tests and skills: ${named.map((f) => f.filename).join(', ')}` : ''}` }; }
  if (!lock) return pr.draft ? { ok: true, locked: false, note: 'not locked' } : fail('marked ready without a tests-ok review');
  const files = changed(lock);
  if (!files) return fail(`lock commit ${lock.slice(0, 7)} is not in the branch history`);
  const moved = files.filter((file) => LOCKED.test(file));
  return moved.length ? fail(`locked paths changed after the lock: ${moved.join(', ')}`) : { ok: true, locked: true, note: `locked at ${lock.slice(0, 7)}` };
}

function selfTest() {
  const ada = { login: 'ada', type: 'User' }, app = { login: 'serio-agent[bot]', type: 'Bot' };
  const issue = { title: 'Sum', body: 'AC1', labels: [{ name: 'spec-ok' }] };
  const ready = { user: { login: 'github-actions[bot]', type: 'Bot' }, body: `<!-- spec-review v1 sha=${specSha(issue)} verdict=ready ac=1 -->` };
  const lock = (user = ada, commit_id = 'aaaaaaaa') => ({ user, body: 'tests-ok, thanks', commit_id });
  const repo = { full_name: 'o/r' }, head = { ref: 'agent/7-sum', repo };
  const base = { pr: { draft: false, head, base: { repo } }, issue, comments: [ready], reviews: [lock()], own: owners('* @ada\n'), changed: () => ['src/sum.mjs', 'package.json'] };
  const cases = [
    ['locked', {}, true, /^locked at aaaaaaa/],
    ['moved lock', { reviews: [lock(), lock(ada, 'bbbbbbbb')] }, true, /^locked at bbbbbbb/],
    ['test edited after the lock', { changed: () => ['tests/sum.test.mjs'] }, false, /tests\/sum\.test\.mjs/],
    ['skill edited after the lock', { changed: () => ['.claude/skills/api/SKILL.md', '.agents/skills/api/SKILL.md'] }, false, /locked paths changed after the lock: \.claude\/skills\/api\/SKILL\.md, \.agents\/skills\/api\/SKILL\.md/],
    ['other test layouts', { changed: () => ['test/a.mjs', 'src/__tests__/a.js', 'src/a_test.js', 'src/test-a.mjs', 'src/a-test.js'] }, false, /test\/a\.mjs, src\/__tests__\/a\.js, src\/a_test\.js, src\/test-a\.mjs, src\/a-test\.js/],
    ['e2e, spec and config paths', { changed: () => ['e2e/a.js', 'src/a.spec.ts', 'playwright.config.mjs'] }, false, /e2e\/a\.js, src\/a\.spec\.ts, playwright\.config\.mjs/],
    ['bot review', { reviews: [lock(app)] }, false, /without a tests-ok/],
    ['change request that starts with tests-ok', { reviews: [{ ...lock(), state: 'CHANGES_REQUESTED' }] }, false, /without a tests-ok/],
    ['stranger review', { reviews: [lock({ login: 'eve', type: 'User' })] }, false, /without a tests-ok/],
    ['draft', { pr: { draft: true, head, base: { repo } }, reviews: [] }, true, /^not locked$/],
    ['team-only code owners', { own: owners('* @o/team\n') }, false, /names no person/],
    ['ready without a lock', { reviews: [] }, false, /without a tests-ok/],
    ['edited spec', { issue: { ...issue, body: 'AC1 and more' } }, false, /spec changed/],
    ['no spec-ok', { issue: { ...issue, labels: [] } }, false, /spec-ok/],
    ['rewritten history', { changed: () => null }, false, /not in the branch history/],
    ['other pull request', { pr: { draft: false, head: { ref: 'brand-sync', repo }, base: { repo } }, comments: [] }, true, /not a lifecycle/],
    ['ready with review checks only', { comments: [{ ...ready, body: ready.body.replace('ac=1', 'ac=') }], reviews: [] }, true, /^review checks only$/],
    ['review checks only that trim a test', { comments: [{ ...ready, body: ready.body.replace('ac=1', 'ac=') }], reviews: [], changed: () => [{ filename: 'src/a.css', additions: 3 }, { filename: 'tests/old.test.mjs', additions: 0, deletions: 4 }] }, true, /removed from tests and skills: tests\/old\.test\.mjs/],
    ['review checks only that edit a test', { comments: [{ ...ready, body: ready.body.replace('ac=1', 'ac=') }], reviews: [], changed: () => [{ filename: 'tests/old.test.mjs', additions: 1, deletions: 1 }, { filename: '.agents/skills/a/SKILL.md', status: 'added', additions: 0 }] }, false, /adds no test or skill line: tests\/old\.test\.mjs, \.agents\/skills\/a\/SKILL\.md/],
    ['fork pull request', { pr: { draft: false, head: { ref: 'agent/7-sum', repo: { full_name: 'x/r' } }, base: { repo } }, comments: [] }, true, /not a lifecycle/],
  ];
  for (const [title, over, ok, note] of cases) {
    const got = check({ ...base, ...over });
    assert.equal(got.ok, ok, title); assert.match(got.note, note, title);
  }
  console.log(`lock self-test: ${cases.length} checks passed`);
}

export function load(repo, number, io = { one, all, raw }) {
  const pr = io.one(`repos/${repo}/pulls/${number}`), n = taskOf(pr);
  const cut = ['tests/ (300 or more files changed; the list is cut)'];
  const changed = (lock) => {
    if (!lock) return io.all(`repos/${repo}/pulls/${number}/files?per_page=100`);
    const diff = io.one(`repos/${repo}/compare/${lock}...${pr.head.sha}?per_page=1`), files = diff.files || [];
    if (!['ahead', 'identical'].includes(diff.status)) return null;
    if (files.length >= 300) return cut;
    const names = [...new Set(files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)))].filter((name) => LOCKED.test(name));
    if (!names.length) return [];
    const atLock = io.one(`repos/${repo}/compare/${pr.base.ref}...${lock}?per_page=100`).files || [];
    if (atLock.length >= 300) return cut;
    const atHead = io.all(`repos/${repo}/pulls/${number}/files?per_page=100`);
    const side = (list, name) => {
      const f = list.find((x) => x.filename === name || x.previous_filename === name);
      return f ? f.patch === undefined ? null : f.patch.split('\n').filter((l) => /^[+-]/.test(l)).join('\n') : '';
    };
    return names.filter((name) => {
      const a = side(atLock, name), b = side(atHead, name);
      return a === null || b === null || a !== b;
    });
  };
  return { pr, issue: n ? io.one(`repos/${repo}/issues/${n}`) : null, comments: n ? io.all(`repos/${repo}/issues/${n}/comments?per_page=100`) : [], reviews: io.all(`repos/${repo}/pulls/${number}/reviews?per_page=100`), own: ownersOf(repo, io.raw), changed };
}

function main() {
  const got = check(load(flag('--repo') || repoOf(), process.argv[2]));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `locked=${got.locked}\nnote=${got.note.replace(/\s+/g, ' ')}\n`);
  console.log(`test lock: ${got.ok ? 'pass' : 'fail'} - ${got.note}`);
  process.exit(got.ok ? 0 : 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) (process.argv.includes('--self-test') ? selfTest : main)();

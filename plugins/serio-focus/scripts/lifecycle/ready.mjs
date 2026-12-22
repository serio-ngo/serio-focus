#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { closers } from './push.mjs';
import { all, flag, one, repoOf, retry, robot, send, specMarker, specSha, taskOf } from '../lib/lifecycle.mjs';

export const LABEL = 'ready-to-merge';
const THREADS = 'query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){totalCount nodes{isResolved}}}}}';
export const MOVED = /^\s*(?:Moved|Copied 1:1) from ([\w.-]+\/[\w.-]+)#(\d+)\.?\s*$/im;
const TRUSTED = ['OWNER', 'MEMBER', 'COLLABORATOR'];

export function verdict({ pr, reviews, open, comments, spec = true, checksOnly = false }) {
  if (pr.state !== 'open' || pr.draft) return 'draft or closed';
  if (pr.labels.some((l) => l.name === 'needs-human')) return 'needs-human';
  if (pr.mergeable !== true || pr.mergeable_state !== 'clean') return `merge state ${pr.mergeable_state}: a check is red or running, a conflict or the branch is behind`;
  const last = new Map(reviews.filter((r) => ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)).map((r) => [r.user?.login, r.state]));
  if ([...last.values()].includes('CHANGES_REQUESTED')) return 'changes requested';
  if (open) return `${open} unresolved review thread${open > 1 ? 's' : ''}`;
  if (taskOf(pr) && !spec) return 'the task has no ready spec review of its current text';
  const row = /^\| Checks \| (.+) \|$/m.exec(pr.body || '')?.[1] || '';
  if (taskOf(pr) && checksOnly && (!/\bholds\b/.test(row) || /\boff\b/.test(row))) return 'the card does not show every review check holds against its reference';
  if (taskOf(pr) && !comments.some((c) => robot(c.user) && c.body?.includes(`<!-- acceptance v1 sha=${pr.head.sha} -->`) && c.body.startsWith('**Acceptance: pass**'))) return 'acceptance is not pass on the head';
  return '';
}

const refs = (repo, body) => closers(body).map((l) => /Fixes (?:([\w.-]+\/[\w.-]+))?#(\d+)/i.exec(l)).map(([, r, n]) => `${(r || repo).toLowerCase()}#${n}`);
const label = (io, repo, n, labels, on) => {
  const has = labels.some((l) => l.name === LABEL);
  if (on && !has) io.send('POST', `repos/${repo}/issues/${n}/labels`, { labels: [LABEL] });
  if (!on && has) io.send('DELETE', `repos/${repo}/issues/${n}/labels/${LABEL}`, {});
  return on === has ? '' : on ? 'labelled' : 'unlabelled';
};

export function sweep(repo, io, cross = io, { removeOnly = false, wait = () => {} } = {}) {
  const log = [];
  try { io.one(`repos/${repo}/labels/${LABEL}`); } catch { io.send('POST', `repos/${repo}/labels`, { name: LABEL, color: '0e8a16', description: 'Not a draft, every check green, every review answered: a person may merge' }); }
  const ready = new Map();
  for (const { number, body } of io.all(`repos/${repo}/pulls?state=open&per_page=100`)) try {
    let pr = io.one(`repos/${repo}/pulls/${number}`);
    if (pr.mergeable === null) { wait(); pr = io.one(`repos/${repo}/pulls/${number}`); }
    const [o, r] = repo.split('/'), keep = pr.mergeable === null || (removeOnly && pr.mergeable_state !== 'clean');
    const t = io.send('POST', 'graphql', { query: THREADS, variables: { o, r, n: number } })?.data?.repository?.pullRequest?.reviewThreads, seen = t?.nodes;
    if (!Array.isArray(seen) || !Number.isInteger(t.totalCount)) throw new Error('review threads unreadable');
    const open = seen.filter((x) => !x.isResolved).length + Math.max(0, t.totalCount - seen.length);
    const n = taskOf(pr), task = n && io.one(`repos/${repo}/issues/${n}`), mark = n && specMarker(io.all(`repos/${repo}/issues/${n}/comments?per_page=100`), new Set());
    const why = verdict({ pr: keep ? { ...pr, mergeable: true, mergeable_state: 'clean' } : pr, reviews: io.all(`repos/${repo}/pulls/${number}/reviews?per_page=100`), open, comments: n ? io.all(`repos/${repo}/issues/${number}/comments?per_page=100`) : [], spec: !n || (mark?.verdict === 'ready' && mark.sha === specSha(task)), checksOnly: !!n && mark?.ac.length === 0 });
    log.push(`${repo}#${number}: ${why || (keep ? 'labels kept' : 'ready')} ${keep && !why ? '' : label(io, repo, number, pr.labels, !why)}`.trim());
    const trusted = taskOf(pr) || TRUSTED.includes(pr.author_association);
    for (const k of refs(repo, pr.body).filter((k) => trusted || k.startsWith(`${repo.toLowerCase()}#`))) ready.set(k, ready.get(k) === true || (keep && !why ? (ready.get(k) === false ? false : 'keep') : !why));
  } catch (e) { log.push(`${repo}#${number}: not swept: ${String(e.message).split('\n')[0].slice(0, 120)}`); for (const k of refs(repo, body)) if (!ready.has(k)) ready.set(k, 'keep'); }
  for (const i of io.all(`repos/${repo}/issues?state=open&labels=${LABEL}&per_page=100`).filter((i) => !i.pull_request)) if (!ready.has(`${repo.toLowerCase()}#${i.number}`)) ready.set(`${repo.toLowerCase()}#${i.number}`, false);
  for (const [k, on] of ready) if (on !== 'keep') {
    const [r, n] = k.split('#'), via = r === repo.toLowerCase() ? io : cross;
    try { const i = via.one(`repos/${r}/issues/${n}`); if (i.state === 'open') log.push(`${k}: issue ${label(via, r, n, i.labels, on) || (on ? 'ready' : 'not ready')}`); } catch (e) { log.push(`${k}: issue not reached: ${String(e.message).split('\n')[0].slice(0, 120)}`); }
  }
  for (const i of removeOnly ? [] : io.all(`repos/${repo}/issues?state=open&per_page=100`).filter((i) => !i.pull_request && TRUSTED.includes(i.author_association) && MOVED.test(i.body || ''))) {
    const [, r, n] = MOVED.exec(i.body), via = r.toLowerCase() === repo.toLowerCase() ? io : cross;
    if ((via === io && Number(n) === i.number) || (via !== io && i.author_association === 'COLLABORATOR')) continue;
    try {
      if (!['admin', 'write'].includes(via.one(`repos/${r}/collaborators/${encodeURIComponent(i.user?.login || '-')}/permission`)?.permission)) { log.push(`${r}#${n}: moved original not closed: ${i.user?.login} cannot write there`); continue; }
      const src = via.one(`repos/${r}/issues/${n}`);
      if (src.state !== 'open' || src.pull_request) continue;
      via.send('POST', `repos/${r}/issues/${n}/comments`, { body: `Moved to ${repo}#${i.number}; this copy is closed so the task has one home.` });
      via.send('PATCH', `repos/${r}/issues/${n}`, { state: 'closed', state_reason: 'not_planned' });
      log.push(`${r}#${n}: closed, moved to ${repo}#${i.number}`);
    } catch (e) { if (!/404/.test(e.message)) log.push(`${r}#${n}: moved original not closed: ${String(e.message).split('\n')[0].slice(0, 120)}`); }
  }
  return log;
}

const via = (token) => {
  if (!token) return null;
  const gh = (args, input) => retry(() => execFileSync('gh', ['api', ...args], { encoding: 'utf8', input, maxBuffer: 64e6, env: { ...process.env, GH_TOKEN: token }, stdio: ['pipe', 'pipe', 'pipe'] }), undefined, input === undefined ? 3 : 1);
  return { one: (p) => JSON.parse(gh([p])), all: (p) => JSON.parse(gh([p, '--paginate', '--slurp'])).flat(), send: (m, p, b) => JSON.parse(gh([p, '-X', m, '--input', '-'], JSON.stringify(b)) || 'null') };
};

function selfTest() {
  const head = { sha: 'h1', ref: 'fix/x', repo: { full_name: 'o/r' } }, base = { repo: { full_name: 'o/r' } };
  const pr = (over = {}) => ({ number: 9, state: 'open', draft: false, mergeable: true, mergeable_state: 'clean', labels: [], head, base, body: 'Fixes #7\nFixes o/ops#3', author_association: 'MEMBER', ...over });
  const ada = { login: 'ada', type: 'User' }, bot = { login: 'github-actions[bot]', type: 'Bot' };
  const accepted = (sha, word = 'pass') => ({ user: bot, body: `**Acceptance: ${word}** for x\n\n<!-- acceptance v1 sha=${sha} -->` });
  const task = { ...head, ref: 'agent/7-sum' };
  const cases = [
    ['a clean pull request', { pr: pr() }, ''],
    ['a draft', { pr: pr({ draft: true }) }, /draft/],
    ['needs-human', { pr: pr({ labels: [{ name: 'needs-human' }] }) }, /needs-human/],
    ['a red or running check', { pr: pr({ mergeable_state: 'unstable' }) }, /merge state unstable/],
    ['a conflict', { pr: pr({ mergeable: false, mergeable_state: 'dirty' }) }, /merge state dirty/],
    ['unknown mergeability', { pr: pr({ mergeable: null, mergeable_state: 'unknown' }) }, /merge state unknown/],
    ['a change request', { pr: pr(), reviews: [{ user: ada, state: 'CHANGES_REQUESTED' }] }, /changes requested/],
    ['a change request answered by an approval', { pr: pr(), reviews: [{ user: ada, state: 'CHANGES_REQUESTED' }, { user: ada, state: 'COMMENTED' }, { user: ada, state: 'APPROVED' }] }, ''],
    ['an unresolved thread', { pr: pr(), open: 2 }, /2 unresolved review threads/],
    ['a lifecycle pull request without acceptance', { pr: pr({ head: task }) }, /acceptance/],
    ['acceptance pass on an older head', { pr: pr({ head: task }), comments: [accepted('h0')] }, /acceptance/],
    ['acceptance fail on the head', { pr: pr({ head: task }), comments: [accepted('h1', 'fail')] }, /acceptance/],
    ['acceptance pass on the head', { pr: pr({ head: task }), comments: [accepted('h1')] }, ''],
    ['a checks-only task whose card shows every check holds', { pr: pr({ head: task, body: '| Checks | copy holds; colour holds |' }), comments: [accepted('h1')], checksOnly: true }, ''],
    ['a checks-only task whose card shows a check off', { pr: pr({ head: task, body: '| Checks | copy holds; colour off |' }), comments: [accepted('h1')], checksOnly: true }, /every review check holds/],
    ['a checks-only task with no Checks row', { pr: pr({ head: task }), comments: [accepted('h1')], checksOnly: true }, /every review check holds/],
    ['acceptance pass on the head after the spec changed', { pr: pr({ head: task }), comments: [accepted('h1')], spec: false }, /no ready spec review of its current text/],
    ['acceptance forged by a person', { pr: pr({ head: task }), comments: [{ ...accepted('h1'), user: ada }] }, /acceptance/],
  ];
  for (const [title, input, want] of cases) {
    const got = verdict({ reviews: [], open: 0, comments: [], ...input });
    if (want === '') assert.equal(got, '', title); else assert.match(got, want, title);
  }
  const fake = (prs, issues, threads = 0, total = threads) => {
    const calls = [];
    return { calls, io: {
      one: (p) => { if (p.includes('/labels/')) throw new Error('HTTP 404'); if (p.endsWith('/permission')) return { permission: p.includes('/bob/') ? 'read' : 'write' }; const n = Number(p.split('/').pop()); return p.includes('/pulls/') ? prs.find((x) => x.number === n) : issues.find((x) => p.startsWith(`repos/${x.repo}/`) && x.number === n); },
      all: (p) => p.includes('/pulls?') ? prs : p.includes('/reviews') || p.includes('/comments') ? [] : issues.filter((x) => p.startsWith(`repos/${x.repo}/`) && (!p.includes(`labels=${LABEL}`) || x.labels.some((l) => l.name === LABEL))),
      send: (m, p, b) => { if (p === 'graphql') return { data: { repository: { pullRequest: { reviewThreads: { totalCount: total, nodes: Array(threads).fill({ isResolved: false }) } } } } }; calls.push(`${m} ${p}${b?.state ? ` ${b.state}` : ''}`); return {}; },
    } };
  };
  const issue = (repo, number, labels = [], body = '', author_association = 'OWNER', login = 'ada') => ({ repo, number, state: 'open', labels, body, author_association, user: { login } });
  const one = fake([pr()], [issue('o/r', 7), issue('o/ops', 3), issue('o/r', 5, [{ name: LABEL }])]);
  sweep('o/r', one.io);
  assert.deepEqual(one.calls, ['POST repos/o/r/labels', `POST repos/o/r/issues/9/labels`, 'POST repos/o/r/issues/7/labels', 'POST repos/o/ops/issues/3/labels', `DELETE repos/o/r/issues/5/labels/${LABEL}`], 'a ready pull request and the issues it closes get the label; an issue with no ready pull request loses it');
  const two = fake([pr({ labels: [{ name: LABEL }] })], [issue('o/r', 7, [{ name: LABEL }])], 1);
  sweep('o/r', two.io);
  assert.deepEqual(two.calls, ['POST repos/o/r/labels', `DELETE repos/o/r/issues/9/labels/${LABEL}`, `DELETE repos/o/r/issues/7/labels/${LABEL}`], 'an unresolved thread takes the label off the pull request and its issue');
  const paged = fake([pr({ labels: [{ name: LABEL }] })], [issue('o/r', 7, [{ name: LABEL }])], 0, 101);
  sweep('o/r', paged.io);
  assert.deepEqual(paged.calls, ['POST repos/o/r/labels', `DELETE repos/o/r/issues/9/labels/${LABEL}`, `DELETE repos/o/r/issues/7/labels/${LABEL}`], 'review threads past the first page count as unresolved');
  const moved = fake([], [issue('o/r', 4, [], 'Body\nMoved from o/ops#216\n'), issue('o/ops', 216), issue('o/ops', 217), issue('o/ops', 218), issue('o/r', 6, [], 'Moved from o/ops#217 for later'), issue('o/r', 8, [], 'Moved from o/ops#218', 'NONE'), issue('o/r', 10, [], 'Moved from o/r#10')]);
  sweep('o/r', moved.io);
  assert.deepEqual(moved.calls, ['POST repos/o/r/labels', 'POST repos/o/ops/issues/216/comments', 'PATCH repos/o/ops/issues/216 closed'], 'an issue moved 1:1 by a member closes its original; prose, a stranger\'s issue or a self reference closes nothing');
  const reader = fake([], [issue('o/r', 4, [], 'Moved from o/ops#216', 'MEMBER', 'bob'), issue('o/ops', 216)]);
  assert.match(sweep('o/r', reader.io).join('\n'), /o\/ops#216: moved original not closed: bob cannot write there/);
  assert.deepEqual(reader.calls, ['POST repos/o/r/labels'], 'a mover who cannot write to the original\'s repository closes nothing there');
  const stranger = fake([pr({ author_association: 'NONE' })], [issue('o/r', 7), issue('o/ops', 3)]);
  sweep('o/r', stranger.io);
  assert.ok(!stranger.calls.includes('POST repos/o/ops/issues/3/labels') && stranger.calls.includes('POST repos/o/r/issues/7/labels'), 'a stranger\'s pull request labels no issue in another repository');
  const unknown = fake([pr({ mergeable: null, mergeable_state: 'unknown', labels: [{ name: LABEL }] })], [issue('o/r', 7, [{ name: LABEL }])]);
  let waited = 0; sweep('o/r', unknown.io, unknown.io, { wait: () => waited++ });
  assert.deepEqual([waited, unknown.calls], [1, ['POST repos/o/r/labels']], 'mergeability still unknown after one wait keeps the labels');
  const review = fake([pr({ mergeable_state: 'unstable', labels: [{ name: LABEL }] })], [issue('o/r', 7, [{ name: LABEL }])]), quiet = fake([pr({ mergeable_state: 'unstable' })], [issue('o/r', 7)]);
  sweep('o/r', review.io, review.io, { removeOnly: true }); sweep('o/r', quiet.io, quiet.io, { removeOnly: true });
  assert.deepEqual([review.calls, quiet.calls], [['POST repos/o/r/labels'], ['POST repos/o/r/labels']], 'on a review event a running check neither removes nor adds the label');
  const asked = fake([pr({ labels: [{ name: LABEL }] })], [issue('o/r', 7, [{ name: LABEL }])]);
  asked.io.all = ((all) => (p) => p.includes('/reviews') ? [{ user: ada, state: 'CHANGES_REQUESTED' }] : all(p))(asked.io.all);
  sweep('o/r', asked.io, asked.io, { removeOnly: true });
  const blind = fake([pr({ labels: [{ name: LABEL }] })], [issue('o/r', 7, [{ name: LABEL }])]);
  blind.io.send = ((send) => (m, p, b) => p === 'graphql' ? { data: { repository: { pullRequest: null } } } : send(m, p, b))(blind.io.send);
  assert.match(sweep('o/r', blind.io).join('\n'), /#9: not swept: review threads unreadable/, 'unreadable review threads fail the sweep for that pull request');
  assert.deepEqual(blind.calls, ['POST repos/o/r/labels'], 'unreadable review threads change no label on the pull request or its issues');
  const approved = fake([pr()], [issue('o/r', 7)]);
  sweep('o/r', approved.io, approved.io, { removeOnly: true });
  assert.deepEqual(approved.calls, ['POST repos/o/r/labels', 'POST repos/o/r/issues/9/labels', 'POST repos/o/r/issues/7/labels'], 'an approval that leaves the pull request clean adds the label at once');
  assert.deepEqual(asked.calls, ['POST repos/o/r/labels', `DELETE repos/o/r/issues/9/labels/${LABEL}`, `DELETE repos/o/r/issues/7/labels/${LABEL}`], 'a change request takes the label off at once');
  assert.deepEqual(refs('o/r', 'Fixes #7\nFixes O/Ops#3\nsee #8'), ['o/r#7', 'o/ops#3']);
  const listed = { all: () => [{ repositories: [{ full_name: 'o/a', name: 'a' }, { full_name: 'o/b', name: 'b', archived: true }, { full_name: 'o/s', name: 's' }] }] };
  assert.throws(() => targets({ ALL: 'true', CROSS_TOKEN: '' }, listed, [], 'o/ops'), /needs CROSS_TOKEN/, 'an all-repository sweep without the App token fails instead of sweeping only its own repository');
  assert.deepEqual([targets({ ALL: 'true', CROSS_TOKEN: 't' }, listed, ['s'], 'o/ops'), targets({}, listed, [], 'o/ops')], [['o/a'], ['o/ops']], 'an all-repository sweep lists the App\'s live repositories minus skipped ones; otherwise only its own');
  console.log(`ready self-test: ${cases.length + 16} checks passed`);
}

export function targets(env, cross, skip, here) {
  if (env.ALL !== 'true') return [here];
  if (!env.CROSS_TOKEN) throw new Error('an all-repository sweep needs CROSS_TOKEN: the caller has no AGENT_APP_ID and AGENT_APP_KEY secrets');
  return cross.all('installation/repositories?per_page=100').flatMap((p) => p.repositories || p).filter((r) => !r.archived && !skip.includes(r.name)).map((r) => r.full_name);
}

function main() {
  const own = { one, all, send }, cross = via(process.env.CROSS_TOKEN) || own, skip = flag('--skip').split(',').filter(Boolean), here = repoOf();
  const opts = { removeOnly: process.env.REMOVE_ONLY === 'true', wait: () => execFileSync('sleep', ['5']) };
  try {
    const repos = targets(process.env, cross, skip, here);
    for (const repo of repos) try { const log = sweep(repo, repo === here ? own : cross, cross, opts); console.log(log.join('\n')); if (log.some((l) => /not swept|not reached|not closed/.test(l))) process.exitCode = 1; } catch (e) { console.log(`${repo}: not swept: ${String(e.message).split('\n')[0].slice(0, 160)}`); process.exitCode = 1; }
  } catch (e) { console.log(`not swept: ${String(e.message).split('\n')[0].slice(0, 160)}`); process.exitCode = 1; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) (process.argv.includes('--self-test') ? selfTest : main)();

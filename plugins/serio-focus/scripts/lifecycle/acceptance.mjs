#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCKED } from './lock.mjs';
import { all, flag, issueOf, one, ownersOf, raw, repoOf, runLink, send, specComment, specOf, taskOf } from '../lib/lifecycle.mjs';

const text = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const LOCAL = 'local-dev';
const cell = (s) => s.replace(/[|\r\n<>]/g, ' ').slice(0, 120);
const CONFIG = /^\.github\/|(^|\/)(?:CODEOWNERS|package(?:-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|tsconfig[^/]*\.json|\.[^/]*rc(?:\.[a-z]+)?|[^/]*\.config\.[^/]+)$|(^|\/)\.husky\//;
const GATE = new RegExp(`${CONFIG.source}|(^|\\/)scripts?\\/`);
const production = (f) => !LOCKED.test(f) && !CONFIG.test(f) && !/\.md$/i.test(f);

const LOAD = /Failed to load url|Cannot find module|ERR_MODULE_NOT_FOUND|does not provide an export named/;

export const cases = (xml) => [...xml.matchAll(/<testcase\b((?:[^>"]|"[^"]*")*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map(([, attrs, inner = '']) => ({
  name: text(/\bname="([^"]*)"/.exec(attrs)?.[1] || ''),
  result: /<(failure|error)\b/.test(inner) ? LOAD.test(inner) ? 'load error' : 'failed' : /<skipped\b/.test(inner) ? 'skipped' : 'passed',
}));

const mapping = (body) => new Map([...String(body || '').matchAll(/^\| AC(\d+) \| .* \| (?:unit|e2e) \| `([^`]+)` \|$/gm)].map(([, n, test]) => [Number(n), test]));
const visual = (body) => [...String(body || '').matchAll(/^\| AC(\d+) \| .* \| e2e \| `([^`]+)` \|$/gm)].map(([, n, test]) => ({ n: Number(n), test }));

const APP = (f) => production(f) && /(^|\/)(src|app)\//.test(f) && !/(^|\/)(src|app)\/(.+\/)?content\//.test(f) && !/\.(mdx|json|css|scss)$/i.test(f);
const root = (f) => /^(?:.*?\/)?(?:src|app)\//.exec(f)[0];
const NAMESPACE = /(^|\.)(w3\.org|schema\.org|sitemaps\.org|schemas\.android\.com)$/;
const strings = (text) => [...text.matchAll(/["'`}](\/\w[^\s,"'`$?#)]*)(?=["'`$?#)])|(https?:\/\/([^\s"'`\/$?#)]+))/g)].flatMap(([, p, o, host]) => p ? /\.\w+$/.test(p.split('/').at(-1)) ? [] : [`/${p.split('/').filter(Boolean).slice(0, 2).join('/')}`] : NAMESPACE.test(host) ? [] : [o]);
const routes = (repeats) => repeats.length ? [`Routes in two or more files: ${repeats.map(([s, fs]) => `\`${cell(s)}\` in ${fs.map((f) => `\`${cell(f)}\``).join(', ')}`).join('; ')}`] : [];

const outcome = (tests, name) => {
  const mine = name ? tests.filter((t) => t.name === name) : [];
  return !mine.length ? 'missing' : mine.find((t) => t.result !== 'passed')?.result || 'passed';
};

export function report({ review = '', tests, sha, lock = '', link = '', files = [], free = [], skipped = [], fails = [], without, repeats = [], proof = {} }) {
  const spec = specOf(review), ac = spec?.ac || [], map = mapping(review);
  const rows = ac.map((n) => ({ n, name: map.get(n) ? cell(map.get(n)) : '-', result: outcome(tests, map.get(n)) }));
  const kept = without ? ac.filter((n) => outcome(without, map.get(n)) === 'passed') : [];
  const notes = [...fails, ...kept.length ? [`Passes without the change: ${kept.map((n) => `AC${n}`).join(', ')}`] : [], ...routes(repeats)];
  const ok = (ac.length > 0 || spec?.verdict === 'ready') && rows.every((r) => r.result === 'passed') && !notes.length;
  const shots = visual(review).filter(({ n, test }) => ac.includes(n) && proof[test]).map(({ n, test }) => `<img src="${proof[test]}" alt="AC${n}" width="240">`);
  const body = [
    `**Acceptance: ${ok ? 'pass' : 'fail'}** for \`${sha.slice(0, 7)}\`${lock ? ` · test lock: ${cell(lock)}` : ''}`, '',
    ...(rows.length ? ['| Criterion | Test | Result |', '|---|---|---|'] : ['No criteria: the review names review checks only.']),
    ...rows.map((r) => `| AC${r.n} | ${r.name} | ${r.result} |`),
    ...notes.flatMap((l) => ['', l]),
    ...(shots.length ? ['', `Visual proof: ${shots.join(', ')}`] : []),
    ...(files.length ? ['', `Gate files changed: ${files.filter((f) => GATE.test(f)).map((f) => `\`${cell(f)}\``).join(', ') || 'none'}`] : []),
    ...(free.length ? ['', `Changes no test needs: ${free.map((f) => `\`${cell(f)}\``).join(', ')}`] : []),
    ...(skipped.length ? ['', `Not reverted in time: ${skipped.map((f) => `\`${cell(f)}\``).join(', ')}`] : []),
    ...(link ? ['', `Run and e2e traces: ${link}`] : []), '', `<!-- acceptance v1 sha=${sha} -->`,
  ].join('\n');
  return { ok, body };
}

function selfTest() {
  const spec = (rows, ac) => `${rows}\n\n<!-- spec-review v1 sha=abcdef123456 verdict=ready ac=${ac} -->`;
  const junit = '<testsuites><testsuite><testcase name="sum adds two numbers" time="0.1"/><testcase name="Add shows 2 =&gt; &quot;5&quot;" classname="e2e"><system-out>x</system-out></testcase></testsuite></testsuites>';
  const review = spec('| AC1 | Given 2 \\| 3, When x | unit | `sum adds two numbers` |\n| AC2 | Given a | e2e | `Add shows 2 => "5"` |', '1,2');
  const pass = report({ review, tests: cases(junit), sha: 'abcdef123456' });
  assert.equal(pass.ok, true); assert.match(pass.body, /\| AC1 \| sum adds two numbers \| passed \|\n\| AC2 \| Add shows 2 = {2}"5" \| passed \|/);  const changed = (files) => report({ review, tests: cases(junit), sha: 'abcdef1', files }).body;
  assert.match(changed(['src/a.mjs', '.github/workflows/ci.yml', 'scripts/x.sh']), /\nGate files changed: `\.github\/workflows\/ci\.yml`, `scripts\/x\.sh`\n/);
  assert.match(changed(['CODEOWNERS', '.eslintrc.json', '.husky/pre-commit', 'tsconfig.json', 'yarn.lock']), /Gate files changed: `CODEOWNERS`, `\.eslintrc\.json`, `\.husky\/pre-commit`, `tsconfig\.json`, `yarn\.lock`\n/);
  assert.doesNotMatch(changed(['scripts/x\n| AC1 | forged | passed |']), /\n\| AC1 \| forged/);
  const list = [
    ['AC1 is not AC10', report({ review: spec('| AC10 | t | unit | `x` |', '1'), tests: cases('<testcase name="x"/>'), sha: 'a' }), /\| AC1 \| - \| missing \|/],
    ['no criteria without a ready review', report({ review: spec('', '').replace('verdict=ready', 'verdict=questions'), tests: cases(junit), sha: 'a' }), /Acceptance: fail/],
    ['no review', report({ tests: cases(junit), sha: 'a' }), /Acceptance: fail/],
  ];
  assert.equal(report({ review: spec('', ''), tests: [], sha: 'a' }).ok, true, 'a ready review with no criteria passes: the task changes no behaviour a test can reach');
  for (const [title, got, want] of list) { assert.equal(got.ok, false, title); assert.match(got.body, want, title); }
  const repo = mkdtempSync(path.join(tmpdir(), 'rev-')), git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo, encoding: 'utf8' });
  git('init'); mkdirSync(path.join(repo, 'src')); writeFileSync(path.join(repo, 'src/a.mjs'), '1'); writeFileSync(path.join(repo, 'src/b.mjs'), '1');
  git('add', '.'); git('commit', '-m', 'b'); const BASE = git('rev-parse', 'HEAD').stdout.trim();
  writeFileSync(path.join(repo, 'src/a.mjs'), '2'); writeFileSync(path.join(repo, 'src/b.mjs'), '2'); git('commit', '-am', 'h');
  const UNIT = `node -e "require('fs').writeFileSync('junit/unit.xml','<testsuites/>')"`;
  spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--revert'], { cwd: repo, env: { ...process.env, HEAD_REF: 'agent/7-x', BASE, UNIT, E2E: '' } });
  assert.equal(existsSync(path.join(repo, 'revert/0/unit.xml')), true, 'rerun recreates junit');
  rmSync(path.join(repo, 'revert'), { recursive: true, force: true });
  spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--revert'], { cwd: repo, env: { ...process.env, HEAD_REF: 'fix/x', BASE, UNIT, E2E: '' } });
  assert.deepEqual(readdirSync(path.join(repo, 'revert')), ['all'], 'a pull request outside the lifecycle gets one rerun');
  rmSync(path.join(repo, 'revert'), { recursive: true, force: true });
  spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--revert'], { cwd: repo, env: { ...process.env, BASE, UNIT: 'sleep 5', E2E: '', REVERT_BUDGET_MS: '500' } });
  assert.equal(readFileSync(path.join(repo, 'revert/skipped'), 'utf8'), 'src/a.mjs\nsrc/b.mjs\n', 'skipped lists files');
  assert.deepEqual(['a', 'b'].map((n) => readFileSync(path.join(repo, `src/${n}.mjs`), 'utf8')), ['2', '2'], 'head restored');
  const late = report({ review, tests: cases(junit), sha: 'abcdef1', skipped: ['src/a.mjs', 'src/b.mjs'] });
  assert.match(late.body, /\nNot reverted in time: `src\/a\.mjs`, `src\/b\.mjs`\n/); assert.equal(late.ok, true);
  rmSync(path.join(repo, 'revert'), { recursive: true, force: true }); mkdirSync(path.join(repo, 'src/content/impact'), { recursive: true });
  writeFileSync(path.join(repo, 'src/b.astro'), '<a href="/about"></a><a href="/en/"></a><a href="/api/game/start"></a><a href="https://github.com/serio-ngo"></a><img src="/img/x.png"><svg xmlns="http://www.w3.org/2000/svg"></svg>');
  writeFileSync(path.join(repo, 'src/content/impact/x.yaml'), '{"source":"https://www.gov.pl/a"}');
  mkdirSync(path.join(repo, 'src/data')); writeFileSync(path.join(repo, 'src/data/x.json'), '{"repo":"https://github.com/y"}'); writeFileSync(path.join(repo, 'src/s.scss'), '/* https://github.com */');
  for (const f of ['c', 'd']) writeFileSync(path.join(repo, `src/${f}.astro`), '<a href="/contact"></a>');
  for (const d of ['backend/app', 'frontend/src']) mkdirSync(path.join(repo, d), { recursive: true });
  writeFileSync(path.join(repo, 'backend/app/b.py'), 'API = "/api/v1/x"\nOLD = "/api/v2/x"');
  git('add', '.'); git('commit', '-m', 'r'); const ROUTED = git('rev-parse', 'HEAD').stdout.trim();
  writeFileSync(path.join(repo, 'src/a.ts'), "['/about', '/en', 'https://www.gov.pl/b', '/api/game/result', '/solo', '/img/x.png', 'http://www.w3.org/2000/svg', 'https://github.com/x']");
  writeFileSync(path.join(repo, 'src/c.astro'), '<a class="x" href="/contact"></a>');
  writeFileSync(path.join(repo, 'frontend/src/a.ts'), "fetch('/api/v1/y')"); writeFileSync(path.join(repo, 'backend/app/d.py'), 'NEW = "/api/v2/y"');
  git('add', '.'); git('commit', '-m', 'a');
  spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--revert'], { cwd: repo, env: { ...process.env, BASE: ROUTED, UNIT: '', E2E: '' } });
  const line = `Routes in two or more files: \`/api/v2\` in \`backend/app/b.py\`, \`backend/app/d.py\`; ${['/about', '/en', '/api/game', 'https://github.com'].map((s) => `\`${s}\` in \`src/a.ts\`, \`src/b.astro\``).join('; ')}`;
  const routed = report({ review, tests: cases(junit), sha: 'a', repeats: JSON.parse(readFileSync(path.join(repo, 'revert/routes.json'), 'utf8')) });
  assert.equal(routed.ok, false, 'a repeated route fails'); assert.ok(routed.body.split('\n').includes(line), routed.body);
  const plain = accept({ repo: 'o/r', number: 1, revert: path.join(repo, 'revert') }, { one: () => ({ head: { ref: 'fix/x', repo: { full_name: 'o/r' } }, base: { repo: { full_name: 'o/r' } } }), all: () => [] });
  assert.deepEqual([plain.ok, plain.body.split('\n').at(-1)], [false, line], 'a pull request outside the lifecycle fails on a repeated route');
  const byHand = (labels, ref = 'fix/x', rev = '', dir = '', more = []) => accept({ repo: 'o/r', number: 1, revert: rev, dir }, { one: (p) => (/issues/.test(p) ? { title: 't', body: '' } : { labels, head: { ref, sha: 'h', repo: { full_name: 'o/r' } }, base: { repo: { full_name: 'o/r' } } }), all: (p) => (/files/.test(p) ? [{ filename: 'tests/a.test.ts', additions: 9, deletions: 0, patch: "+it('x', () => {" }, ...more] : []), raw: () => '' }), flagged = [{ name: LOCAL }];
  assert.deepEqual([byHand([]), byHand(flagged), byHand(flagged, 'fix/x', path.join(repo, 'revert')), byHand(flagged, 'agent/7-x')].map((r) => r.ok), [false, true, false, false], 'local-dev lifts only the test limits, never a repeated route or a lifecycle task');
  assert.match(byHand([]).body, /\nMade by hand\? Label the pull request local-dev /, 'a red limit names the flag');
  assert.match(byHand(flagged).body, /not enforced\nTests only: .*\nTest cases no criterion names: `x`\n/, 'local-dev still names what it lets through');
  const reverted = path.join(repo, 'reverted'); mkdirSync(path.join(reverted, 'all'), { recursive: true });
  const without = (xml) => { writeFileSync(path.join(reverted, 'all/unit.xml'), xml); return byHand(flagged, 'fix/x', reverted, '', [{ filename: 'src/a.ts', additions: 1, deletions: 0 }]); };
  assert.deepEqual([without('<testcase name="suite › x"/>'), without('<testcase name="old › x"/><testcase name="new › x"><failure/></testcase>')].map((r) => [r.ok, /\nPasses without the change: `x`$/.test(r.body)]), [[true, true], [true, false]], 'local-dev names a new test that passes without the change');
  without('<testcase name="x"/>');
  assert.match(byHand(flagged, 'fix/x', '', path.join(reverted, 'all')).body, /\nPasses without the change: `x`$/, 'with no production file the head results are the results without the change');
  const gh = { one: () => ({ head: { ref: 'fix/x', sha: 'h', repo: { full_name: 'o/r' } }, base: { repo: { full_name: 'o/r' } } }), all: () => [] };
  assert.equal(record({ repo: 'o/r', number: 1, lock: 'success', note: 'n', revert: path.join(repo, 'revert') }, gh).acceptance, plain.body, 'the gate record holds the posted report');
  assert.deepEqual(strings("'/about' `/en/` '/a/ b' '/c, d' s.replace(/'/gu, '')"), ['/about', '/en'], 'a path ends at its closing quote: text or a regex flag before a space or comma is none');
  const shots = spec('| AC1 | a | e2e | `one` |\n| AC2 | b | unit | `two` |\n| AC3 | c | e2e | `three` |', '1,2,3'), from = path.join(repo, 'shots'), to = path.join(repo, 'picked');
  mkdirSync(from); writeFileSync(path.join(from, 'three.png'), 'x'); writeFileSync(path.join(from, 'two.png'), 'y');
  pick({ review: shots, from, to });
  assert.deepEqual(readdirSync(to), ['2.png'], 'only an e2e criterion screenshot is copied, numbered by its e2e position');
  rmSync(repo, { recursive: true, force: true });
  assert.deepEqual(limits([{ filename: 'tests/a.test.ts', additions: 16, deletions: 69 }], spec('', '')), [], 'a trimmed test file adds no test lines');
  assert.deepEqual(limits([{ filename: 'tests/a.test.ts', additions: 41, deletions: 0 }], spec('| AC1 | t | unit | `x` |', '1')), ['More than 40 added test lines per criterion: 41 for 1'], 'new test lines count against the criteria');
  const e2e = spec(['| AC1 | t | e2e | `x` |', '| AC2 | t | e2e | `y` |', '| AC3 | t | e2e | `z` |'].join('\n'), '1,2,3'), grow = (additions) => limits([{ filename: 'e2e/a.spec.ts', additions, deletions: 0 }], e2e);
  assert.deepEqual([grow(172), grow(241)], [[], ['More than 40 added test lines per criterion and 80 per e2e criterion: 241 for 3']], 'an e2e criterion may add 80 test lines');
  assert.deepEqual(limits([{ filename: 'tests/a.test.ts', additions: 2, deletions: 3 }], ''), [], 'an edited test outside the lifecycle that grows no file adds no test lines');
  assert.ok(limits([{ filename: 'tests/a.test.ts', additions: 1, deletions: 0, patch: "-it('x', () => {\n+it('x', () => {\n+it('x', () => {" }], spec('| AC1 | t | unit | `y` |', '1')).includes('Test cases no criterion names: `x`'), 'a removed test name cancels one added name only');
  const pics = mkdtempSync(path.join(tmpdir(), 'proof-')), put = [];
  writeFileSync(path.join(pics, '1.png'), 'png');
  assert.deepEqual(host({ dir: pics, repo: 'o/r', run: '1-1' }, { send: (m, p, b) => put.push([m, p, b.content]) }), ['https://github.com/serio-ngo/lifecycle-runs/blob/main/proof/o/r/1-1/1.png?raw=true', '', '', ''], 'each picked screenshot is committed to the archive and embedded from there');
  assert.deepEqual(put, [['PUT', 'repos/serio-ngo/lifecycle-runs/contents/proof/o/r/1-1/1.png', 'cG5n']]);
  let left = 1; const busy = { send: () => { if (left--) throw new Error('HTTP 409: is at a but expected b'); } };
  assert.deepEqual([host({ dir: pics, repo: 'o/r', run: '1-1' }, busy)[0], host({ dir: pics, repo: 'o/r', run: '1-1' }, { send: () => { throw new Error('HTTP 500'); } })[0]], [put.length && 'https://github.com/serio-ngo/lifecycle-runs/blob/main/proof/o/r/1-1/1.png?raw=true', ''], 'a conflicting archive write retries; another failure leaves that screenshot out without dropping the rest');
  console.log('acceptance self-test: pass');
}

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.xml') ? [path.join(dir, e.name)] : []);

const added = (files) => {
  const tests = files.filter((f) => LOCKED.test(f.filename) && !CONFIG.test(f.filename) && !/^\.(claude|agents)\//.test(f.filename));
  const seen = tests.flatMap((f) => String(f.patch || '').split('\n').flatMap((l) => { const m = /^([+-])\s*(?:(?:it|test)\(\s*(['"`])(.*?)\2|(?:async\s+)?def\s+(test_\w+))/.exec(l); return m ? [[m[1], m[3] ?? m[4]]] : []; }));
  const gone = seen.filter(([s]) => s === '-').map(([, c]) => c);
  return { found: seen.filter(([s, c]) => s === '+' && !(gone.includes(c) && gone.splice(gone.indexOf(c), 1))).map(([, c]) => c), lines: tests.reduce((sum, f) => sum + Math.max(0, (f.additions || 0) - (f.deletions || 0)), 0) };
};

const limits = (files, review) => {
  const k = specOf(review)?.ac.length || 0, named = [...mapping(review).values()], e2e = visual(review).filter(({ n }) => specOf(review)?.ac.includes(n)).length;
  const { found, lines } = added(files);
  const lost = [...new Set(found.filter((c) => !named.some((t) => t === c || t.split(' › ').at(-1) === c)))];
  return [
    ...found.length && !files.some((f) => production(f.filename)) ? ['Tests only: the pull request adds test cases and changes no production file'] : [],
    ...lost.length ? [`Test cases no criterion names: ${lost.map((c) => `\`${cell(c)}\``).join(', ')}`] : [],
    ...found.length > k ? [`More test cases than criteria: ${found.length} for ${k}`] : [],
    ...lines > 40 * (k + e2e) ? [`More than 40 added test lines per criterion${e2e ? ' and 80 per e2e criterion' : ''}: ${lines} for ${k}`] : [],
  ];
};

export function accept({ repo, number, dir, tested, lock, link, post, revert, proof = [] }, io = { one, all, send, raw }) {
  const pr = io.one(`repos/${repo}/pulls/${number}`), n = taskOf(pr);
  const list = io.all(`repos/${repo}/pulls/${number}/files?per_page=100`);
  const repeats = revert && existsSync(path.join(revert, 'routes.json')) ? JSON.parse(readFileSync(path.join(revert, 'routes.json'), 'utf8')) : [];
  const read = (d) => walk(d).flatMap((file) => cases(readFileSync(file, 'utf8')));
  if (!n) {
    const local = pr.labels?.some((l) => l.name === LOCAL), over = limits(list, ''), from = list.some((f) => production(f.filename)) ? revert && path.join(revert, 'all') : dir, bare = local && from && existsSync(from) ? read(from) : [];
    const idle = added(list).found.filter((c) => outcome(bare.map((t) => ({ ...t, name: t.name.split(/ [›>] /).at(-1) })), c) === 'passed');
    if (idle.length) over.push(`Passes without the change: ${idle.map((c) => `\`${cell(c)}\``).join(', ')}`);
    const fails = [...local || !over.length ? [] : [...over, `Made by hand? Label the pull request ${LOCAL} and rerun this job: these limits are then reported, not enforced`], ...routes(repeats)];
    return { ok: !fails.length, body: [`acceptance: not a lifecycle pull request${local ? `; ${LOCAL}: test limits are reported, not enforced` : ''}`, ...local ? over : [], ...fails].join('\n') };
  }
  if (tested && tested !== pr.head.sha) return { ok: true, body: 'acceptance: a newer head exists; the run for it writes the report' };
  const own = ownersOf(repo, io.raw);
  const review = specComment(io.all(`repos/${repo}/issues/${n}/comments?per_page=100`), own)?.body;
  let xml = [];
  try { xml = walk(dir); } catch { }
  const files = list.map((f) => f.filename);
  const dirs = !revert || !existsSync(revert) ? [] : readdirSync(revert).sort(), skip = path.join(revert || '', 'skipped');
  const skipped = dirs.includes('skipped') ? readFileSync(skip, 'utf8').split('\n').filter(Boolean) : [];
  const free = dirs.filter((d) => /^\d+$/.test(d)).filter((d) => report({ review, tests: read(path.join(revert, d)), sha: pr.head.sha }).ok).map((d) => readFileSync(path.join(revert, d, 'file'), 'utf8').trim());
  const head = xml.flatMap((file) => cases(readFileSync(file, 'utf8')));
  const without = dirs.includes('all') ? read(path.join(revert, 'all')) : files.some(production) ? undefined : head;
  const shots = Object.fromEntries(visual(review).map(({ test }, i) => [test, proof[i]]).filter(([, url]) => url));
  const got = report({ review, tests: head, sha: pr.head.sha, lock, link, files, free, skipped, fails: limits(list, review), without, repeats, proof: shots });
  if (post) {
    const old = io.all(`repos/${repo}/issues/${number}/comments?per_page=100`).find((c) => c.user?.login === 'github-actions[bot]' && /<!-- acceptance v1 /.test(c.body || ''));
    if (old) io.send('PATCH', `repos/${repo}/issues/comments/${old.id}`, { body: got.body });
    else io.send('POST', `repos/${repo}/issues/${number}/comments`, { body: got.body });
  }
  return got;
}

export function record({ repo, number, dir, tested, lock, note, verifier, run, attempt, jobs, revert, proof }, io = { one, all, raw }) {
  const pr = io.one(`repos/${repo}/pulls/${number}`), ok = lock === 'success';
  const body = !ok ? null : accept({ repo, number, dir, tested, lock: note, link: '', post: false, revert, proof }, { ...io, send: () => { } }).body;
  let xml = [];
  try { xml = walk(dir); } catch { }
  return {
    repository: repo, pr: Number(number), run, attempt, at: new Date().toISOString(), head_sha: tested || pr.head.sha, tested_sha: tested, reported_sha: /<!-- acceptance v1 sha=(\S+) -->/.exec(body || '')?.[1] || null, verifier,
    lock: `test lock: ${ok ? 'pass' : 'fail'} - ${note}`, acceptance: body, cases: xml.flatMap((file) => cases(readFileSync(file, 'utf8'))), jobs,
  };
}

function revertRuns() {
  const { BASE, UNIT, E2E, HEAD_REF: ref } = process.env, git = (...a) => spawnSync('git', a, { encoding: 'utf8' });
  const base = git('merge-base', 'HEAD', BASE).stdout.trim();
  const changed = git('diff', '--name-only', '--no-renames', '--diff-filter=AM', base, 'HEAD').stdout.split('\n').filter((f) => f && production(f));
  const end = Date.now() + Number(process.env.REVERT_BUDGET_MS || 12 * 60 * 1000), skipped = new Set();
  const app = git('ls-files').stdout.split('\n').filter((f) => f && APP(f)), held = new Map(app.map((f) => { try { return [f, new Set(strings(readFileSync(f, 'utf8')))]; } catch { return [f, new Set()]; } }));
  const added = new Set(changed.filter(APP).flatMap((f) => {
    const diff = git('diff', '-U0', base, 'HEAD', '--', f).stdout.split('\n'), side = (c) => strings(diff.filter((l) => l[0] === c && !l.startsWith(c.repeat(3))).join('\n')), gone = new Set(side('-'));
    return side('+').filter((s) => !gone.has(s)).map((s) => `${root(f)}\n${s}`);
  }));
  const repeats = [...added].map((k) => k.split('\n')).map(([r, s]) => [s, app.filter((f) => root(f) === r && held.get(f).has(s))]).filter(([, fs]) => fs.length > 1);
  if (repeats.length) { mkdirSync('revert', { recursive: true }); writeFileSync(path.join('revert', 'routes.json'), JSON.stringify(repeats)); }
  const attempt = (name, paths) => {
    if (Date.now() >= end) return paths.forEach((f) => skipped.add(f));
    for (const file of paths) if (git('cat-file', '-e', `${base}:${file}`).status) rmSync(file, { force: true }); else git('checkout', base, '--', file);
    rmSync('junit', { recursive: true, force: true });
    mkdirSync('junit');
    const cut = [UNIT, E2E].filter(Boolean).map((cmd) => spawnSync('bash', ['-c', cmd], { stdio: 'inherit', timeout: Math.max(1, end - Date.now()) }).error).some(Boolean);
    const out = path.join('revert', name);
    if (cut) paths.forEach((f) => skipped.add(f));
    else {
      mkdirSync(out, { recursive: true });
      for (const x of readdirSync('junit').filter((n) => n.endsWith('.xml'))) renameSync(path.join('junit', x), path.join(out, x));
      writeFileSync(path.join(out, 'file'), paths.join('\n'));
    }
    git('checkout', 'HEAD', '--', ...paths);
  };
  if (changed.length) attempt('all', changed);
  if (!ref || issueOf(ref)) changed.forEach((file, i) => attempt(String(i), [file]));
  if (skipped.size) { mkdirSync('revert', { recursive: true }); writeFileSync(path.join('revert', 'skipped'), [...skipped].map((f) => `${f}\n`).join('')); }
}

export function pick({ review, from, to }) {
  mkdirSync(to, { recursive: true });
  visual(review).slice(0, 4).forEach(({ test }, i) => {
    const shot = path.join(from, `${test}.png`);
    if (!/[\\/]|\.\./.test(test) && existsSync(shot)) writeFileSync(path.join(to, `${i + 1}.png`), readFileSync(shot));
  });
}

export const host = ({ dir, repo, run, to = 'serio-ngo/lifecycle-runs' }, io = { send }) => [1, 2, 3, 4].map((i) => {
  const shot = path.join(dir, `${i}.png`), at = `proof/${repo}/${run}/${i}.png`;
  if (!existsSync(shot)) return '';
  for (let k = 1; ; k++) try { io.send('PUT', `repos/${to}/contents/${at}`, { message: `Proof ${repo} ${run} ${i}`, content: readFileSync(shot).toString('base64') }); break; } catch (e) {
    if (k === 4 || !/HTTP 409/.test(e.message)) return '';
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, k * 1000);
  }
  return `https://github.com/${to}/blob/main/${at}?raw=true`;
});

function main() {
  if (process.argv.includes('--revert')) return revertRuns();
  const urls = [1, 2, 3, 4].map((i) => process.env[`PROOF_${i}`] || '');
  if (process.argv.includes('--proof')) {
    const [number, from, to] = process.argv.slice(3), repo = repoOf(), pr = one(`repos/${repo}/pulls/${number}`), n = taskOf(pr);
    if (!n || !process.env.PROOF_TOKEN) return;
    pick({ review: specComment(all(`repos/${repo}/issues/${n}/comments?per_page=100`), ownersOf(repo, raw))?.body, from, to });
    process.env.GH_TOKEN = process.env.PROOF_TOKEN;
    return host({ dir: to, repo, run: `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}` }).forEach((url, i) => url && appendFileSync(process.env.GITHUB_ENV, `PROOF_${i + 1}=${url}\n`));
  }
  const [number, dir] = process.argv.slice(2), repo = flag('--repo') || repoOf(), file = flag('--record');
  if (file) {
    const { env } = process;
    return writeFileSync(file, JSON.stringify(record({ repo, number, dir, tested: env.TESTED_SHA || '', lock: env.LOCK, note: env.LOCK_NOTE, verifier: env.VERIFIER, run: env.GITHUB_RUN_ID, attempt: Number(env.GITHUB_RUN_ATTEMPT), jobs: { tests: env.TESTS }, revert: env.REVERT, proof: urls }, { one, all, raw })));
  }
  const { ok, body } = accept({ repo, number, dir, tested: process.env.TESTED_SHA || '', lock: process.env.LOCK_NOTE, link: process.env.GITHUB_RUN_ID ? runLink() : '', post: process.argv.includes('--post'), revert: process.env.REVERT, proof: urls });
  console.log(body);
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) (process.argv.includes('--self-test') ? selfTest : main)();

import { after, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { walk } from '../cli/generate.mjs';
const ALLOWED = 0, DENY = 'deny';
const PLUGIN = fileURLToPath(new URL('../../plugins/serio-focus/', import.meta.url));
const REPO = path.resolve(PLUGIN, '..', '..');
const script = (name) => path.join(PLUGIN, 'scripts', name);
const ledger = (root) => path.join(root, 'audit', `${new Date().toISOString().slice(0, 7)}.jsonl`);
const boxes = [];
const sandbox = (prefix) => {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  boxes.push(root); return root;
};
after(() => {
  for (const dir of boxes.splice(0)) try { rmSync(dir, { recursive: true, force: true }); } catch { }
});
const fire = (file, payload, env = process.env) => {
  const run = spawnSync(process.execPath, [file], { input: typeof payload === 'string' ? payload : JSON.stringify(payload ?? {}), encoding: 'utf8', env });
  return { code: run.status, out: run.stdout, deny: /"permissionDecision":"deny"/.test(run.stdout) ? DENY : run.status };
};
const guard = (payload, env) => fire(script('guard.mjs'), payload, env).deny;
const orchestrate = { ...process.env, SERIO_ORCHESTRATE: '1' };
const transcript = (dir) => {
  const file = path.join(dir, 'transcript.jsonl');
  const tool = (id, name) => ({ type: 'tool_use', id, name: 'Edit', input: { file_path: name } });
  writeFileSync(file, [{ customTitle: 'T', gitBranch: 'b' }, 'x', ...[1, 1].map(() => ({ type: 'assistant',
    message: { id: 'm', usage: { input_tokens: 2, output_tokens: 3, cache_read_input_tokens: 4 }, content: [tool('u1', 'a.js')] } })),
    { type: 'assistant', message: { id: 'm', content: [tool('u2', 'b.js')] } },
    { type: 'user', message: { id: 'r1', content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'ok' }] } },
    { type: 'user', message: { id: 'r2', content: [{ type: 'tool_result', tool_use_id: 'u2', is_error: true, content: 'denied' }] } }]
    .map((row) => JSON.stringify(row)).join('\n'));
  return file;
};
it('rejects stale generated artefacts', () => {
  const repo = sandbox('generation-');
  cpSync(REPO, repo, {
    recursive: true, filter: (file) => !/(?:^|[/\\])(?:\.git|\.claude|node_modules|audit)(?:[/\\]|$)/.test(file),
  });
  const cli = path.join(repo, 'tooling', 'cli', 'serio.mjs');
  const upkeep = (...args) => spawnSync(process.execPath, [cli, 'upkeep', ...args], { encoding: 'utf8' });
  const before = upkeep();
  if (before.status !== 0) throw new Error(before.stderr || 'fixture generation failed');
  const description = JSON.parse(readFileSync(path.join(repo, 'plugins', 'serio-focus', '.claude-plugin', 'plugin.json'), 'utf8')).description;
  for (const file of ['plugins/serio-focus/.codex-plugin/plugin.json']) {
    const target = path.join(repo, file);
    const text = readFileSync(target, 'utf8');
    writeFileSync(target, text.includes(description) ? text.replaceAll(description, 'stale description') : `${text}\nstale\n`);
    const stale = new Map(walk(repo).map((file) => [file, [readFileSync(path.join(repo, file), 'utf8'), statSync(path.join(repo, file)).mtimeMs]]));
    const result = upkeep('--check');
    assert.notEqual(result.status, ALLOWED, file);
    assert.match(result.stderr, /generated artefacts are stale:/);
    assert(result.stderr.includes(file), result.stderr);
    for (const [file, before] of stale) assert.deepEqual([readFileSync(path.join(repo, file), 'utf8'), statSync(path.join(repo, file)).mtimeMs], before, file);
    assert.equal(upkeep().status, ALLOWED);
    assert.equal(upkeep('--check').status, ALLOWED);
  }
});
it('keeps startup context small and agents, skills and Codex roles well-formed', async () => {
  const { agents, codexRoles, skills } = await import('../cli/generate.mjs');
  const roles = agents();
  assert.deepEqual(roles.map((agent) => agent.name), ['architect', 'coder', 'reviewer', 'tester']);
  for (const doc of [...roles, ...skills()]) assert.ok(doc.description.length > 0, doc.name);
  for (const skill of skills()) assert.equal(skill.name, skill.dir, skill.dir);
  for (const agent of roles) assert.equal(/\b(?:Edit|Write)\b/.test(agent.tools), ['coder', 'tester'].includes(agent.name), agent.name);
  for (const agent of roles) assert.equal(/\bBash\b/.test(agent.tools), agent.name !== 'architect', agent.name);
  for (const [role, agent] of codexRoles().map((role, i) => [role, roles[i]])) {
    assert.match(role.text, new RegExp(`^name = "serio-${agent.name}"\\ndescription = ".+"\\n`));
    assert.doesNotMatch(role.text, /^sandbox_mode\s*=/m, agent.name);
    assert.ok(role.text.endsWith(`'''\n${agent.body}\n'''\n`) && !agent.body.includes("'''"), agent.name);
  }
  const hooks = JSON.parse(readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8')).hooks;
  assert.deepEqual(Object.keys(hooks).sort(), ['PreToolUse', 'SessionStart', 'Stop']);
});
it('writes the session receipt', () => {
  const box = sandbox('guard-');
  const env = { ...process.env, SERIO_OS_DIR: box };
  assert.equal(fire(script('receipt.mjs'), { cwd: box, session_id: 'receipt', transcript_path: transcript(box) }, env).code, ALLOWED);
  const receipt = readFileSync(ledger(box), 'utf8').trim().split('\n').map(JSON.parse).at(-1);
  assert.deepEqual([receipt.session, receipt.action, receipt.result],
    ['receipt', 'session', { project: box, branch: 'b', title: 'T', calls: 1, tokens: 9, files: ['a.js'] }]);
  const before = readFileSync(ledger(box), 'utf8');
  assert.equal(fire(script('receipt.mjs'), { cwd: box, session_id: 'empty', transcript_path: path.join(box, 'missing.jsonl') }, env).code, ALLOWED);
  assert.equal(readFileSync(ledger(box), 'utf8'), before);
});
it('keeps state out of the project when no state root is set', () => {
  const home = sandbox('home-'), project = sandbox('project-'), data = sandbox('plugin-data-');
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const key of ['SERIO_OS_DIR', 'CLAUDE_PLUGIN_DATA', 'PLUGIN_DATA', 'CLAUDE_PROJECT_DIR']) delete env[key];
  const payload = { cwd: project, session_id: 'home-root', transcript_path: transcript(sandbox('transcript-')) };
  const run = (extra) => spawnSync(process.execPath, [script('receipt.mjs')], { cwd: project, encoding: 'utf8', env: { ...env, ...extra }, input: JSON.stringify(payload) });
  run();
  assert.deepEqual(readdirSync(project), []);
  assert.equal(readdirSync(path.join(home, '.serio-focus', 'audit')).length, 1);
  run({ PLUGIN_DATA: data });
  assert.deepEqual(readdirSync(project), []);
  assert.equal(readdirSync(path.join(data, 'audit')).length, 1);
});
it('sync preserves every user permission rule', () => {
  const target = path.join(sandbox('sync-'), 'settings.json');
  const original = { deny: ['Bash(git checkout *)', 'Bash(gh issue create *)', 'Bash(curl *)'], ask: ['Bash(gh issue create *)', 'mcp__x'], allow: ['Bash(git status)', 'mcp__gmail__create_draft'] };
  writeFileSync(target, JSON.stringify({ model: 'x', permissions: original }));
  const run = spawnSync(process.execPath, [path.join(REPO, 'tooling', 'cli', 'serio.mjs'), 'sync', '--target', target], { encoding: 'utf8' });
  assert.equal(run.status, ALLOWED, run.stderr);
  const { model, permissions } = JSON.parse(readFileSync(target, 'utf8')); assert.equal(model, 'x');
  for (const [key, rules] of Object.entries(original)) for (const rule of rules) assert(permissions[key].includes(rule), `${key}: ${rule}`);
});
it('preserves global role collisions before native installation or removal and upgrades owned roles', () => {
  const root = sandbox('roles-'), repo = path.join(root, 'repo'), home = path.join(root, 'home'), bin = path.join(root, 'bin'), log = path.join(root, 'calls'), preload = path.join(root, 'native.cjs');
  cpSync(REPO, repo, { recursive: true, filter: (file) => !/(?:^|[/\\])(?:\.git|\.claude|node_modules|audit)(?:[/\\]|$)/.test(file) });
  mkdirSync(path.join(home, 'agents'), { recursive: true }); mkdirSync(bin);
  copyFileSync(process.execPath, path.join(bin, process.platform === 'win32' ? 'codex.exe' : 'codex'));
  writeFileSync(preload, `if (/^codex(?:\\.exe)?$/i.test(require('node:path').basename(process.execPath))) { require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv) + '\\n'); process.exit(0); }`);
  const env = { ...process.env, CODEX_HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`, NODE_OPTIONS: `--require="${preload.replaceAll('\\', '/')}"` };
  const native = spawnSync('codex', ['fixture'], { encoding: 'utf8', env }); assert.equal(native.status, ALLOWED, native.stderr); assert(existsSync(log)); rmSync(log);
  const cli = (command) => spawnSync(process.execPath, [path.join(repo, 'tooling', 'cli', 'serio.mjs'), command, '--host', 'codex'], { encoding: 'utf8', env });
  const target = path.join(home, 'agents', 'serio-reviewer.toml'); writeFileSync(target, 'user role\n');
  for (const command of ['install', 'uninstall']) {
    const run = cli(command); assert.notEqual(run.status, ALLOWED, `${command} must refuse a role collision: ${run.stderr}`);
    assert.equal(readFileSync(target, 'utf8'), 'user role\n'); assert(!existsSync(log), `${command} called native host before collision validation`);
  }
  rmSync(target); assert.equal(cli('install').status, ALLOWED);
  let owned = readFileSync(target, 'utf8'); assert(owned.includes('developer_instructions'));
  assert.equal(cli('install').status, ALLOWED); assert.equal(readFileSync(target, 'utf8'), owned);
  const source = path.join(repo, 'plugins', 'serio-focus', 'agents', 'reviewer.md'); writeFileSync(source, `${readFileSync(source, 'utf8')}\n| Fixture | synthetic upgrade |\n`);
  assert.equal(cli('install').status, ALLOWED); owned = readFileSync(target, 'utf8'); assert(owned.includes('synthetic upgrade'));
  writeFileSync(target, `${owned}user edit\n`);
  for (const command of ['install', 'uninstall']) {
    const calls = readFileSync(log, 'utf8'); assert.notEqual(cli(command).status, ALLOWED, `${command} must preserve edited roles`);
    assert.equal(readFileSync(target, 'utf8'), `${owned}user edit\n`); assert.equal(readFileSync(log, 'utf8'), calls);
  }
});
it('keeps ordinary git work out of the committed settings denials', () => {
  const policy = JSON.parse(readFileSync(new URL('../../.claude/settings.json', import.meta.url), 'utf8'));
  const denied = (command) => policy.permissions.deny.map((rule) => /^Bash\((.*)\)$/.exec(rule)?.[1]).filter(Boolean)
    .some((glob) => new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(command));
  for (const command of ['git status', 'git commit -m x', 'git push origin main', 'git checkout main', 'git stash push -m wip']) assert(!denied(command), command);
  for (const command of ['git push --force origin feat', 'gh pr merge 1']) assert(denied(command), command);
});
it('denies a subagent call that does not name model and effort', () => {
  const box = sandbox('flow-');
  const flow = path.join(box, 'flow.js');
  writeFileSync(flow, "await agent('a', { model: 'm' })");
  const spawn = (tool_input) => fire(script('guard.mjs'), { tool_name: 'Agent', tool_input });
  assert.equal(spawn({ prompt: 'p', model: 'm' }).deny, DENY);
  const named = spawn({ prompt: 'p', model: 'm', effort: 'low' });
  assert.deepEqual([named.code, named.out], [ALLOWED, '']);
  for (const tool_input of [{ scriptPath: flow }, { scriptPath: path.join(box, 'none.js') }]) assert.equal(guard({ tool_name: 'Workflow', tool_input }), DENY, JSON.stringify(tool_input));
  assert.equal(guard({ tool_name: 'Workflow', tool_input: { name: 'review' } }), ALLOWED);
});
it('matches the hook to edit, spawn and mail-send tools only', () => {
  const { matcher } = JSON.parse(readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8')).hooks.PreToolUse[0];
  for (const tool of ['Edit', 'Agent', 'mcp__gmail__send_message', 'mcp__gmail__send_draft', 'mcp__s__slack_send_message']) assert.match(tool, new RegExp(matcher));
  for (const tool of ['Bash', 'PowerShell', 'Read', 'TaskCreate', 'EnterWorktree', 'mcp__gmail__create_draft', 'mcp__x__get_post']) assert.doesNotMatch(tool, new RegExp(matcher));
});
it('denies every mail send on every attempt and allows other connector sends', () => {
  for (const tool of ['mcp__gmail__send_message', 'mcp__gmail__send_draft', 'mcp__gmail__reply_email', 'mcp__gmail__forward_email', 'mcp__email__send_email', 'mcp__email__reply_email', 'mcp__email__forward_email', 'mcp__outlook__send_mail', 'mcp__outlook__reply_email', 'mcp__outlook__forward_email'])
    for (let n = 0; n < 3; n += 1) assert.equal(guard({ tool_name: tool, tool_input: { id: 'synthetic' } }), DENY, tool);
  for (const tool of ['mcp__slack__send_message', 'mcp__c__reply-to-comment']) assert.equal(guard({ tool_name: tool, tool_input: {} }), ALLOWED, tool);
});
it('denies main-session edits only when orchestrating', () => {
  const edit = { tool_name: 'Edit', tool_input: { file_path: 'a.js' } };
  assert.deepEqual([guard(edit, orchestrate), guard({ ...edit, agent_id: 'coder-1' }, orchestrate), guard(edit, { ...process.env, SERIO_ORCHESTRATE: '' })], [DENY, ALLOWED, ALLOWED]);
});
it('denies a malformed payload that names a tool', () => {
  assert.equal(fire(script('guard.mjs'), '{"tool_name":"Agent",').deny, DENY);
});
it('keeps the route (W11) and note (N1) lifecycle rules', async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { route } = await import(new URL('route.mjs', lifecycle));
  const { owners } = await import(new URL('../lib/lifecycle.mjs', lifecycle));
  const { note } = await import(new URL('publish.mjs', lifecycle));
  const ada = { login: 'ada', type: 'User' };
  const pr = { number: 9, state: 'open', draft: false, head: { ref: 'agent/7-sum', sha: 'h1', repo: { full_name: 'o/r' } } };
  const review = { user: ada, body: 'tests-ok', state: 'commented', commit_id: 'h1' };
  const context = { repo: 'o/r', guarded: true, own: owners('* @ada\n'), issue: () => ({ assignees: [ada] }), pull: () => pr };
  assert.equal(route('pull_request_review', { action: 'submitted', pull_request: pr, review }, context).stage, undefined, 'W11');
  assert.equal(route('pull_request_review', { action: 'submitted', pull_request: { ...pr, draft: true }, review }, context).stage, undefined, 'a queued tests-ok routes on the live pull request, not its stale payload');
  assert.deepEqual([note('Wrote 3 tests.', 'write-tests', 42, '', '2026-01-02T03:04:05Z'), note('', 'deliver', 1, '', '2026-01-02T03:04:05Z'), note('x <!-- spec-review v1 -->', 'deliver', 1, '', '2026-01-02T03:04:05Z')], [
    'Note (write-tests): Wrote 3 tests.\n\n<!-- step-note stage=write-tests run=42 at=2026-01-02T03:04:05Z -->',
    'Note (deliver): The deliver run ended without a note.\n\n<!-- step-note stage=deliver run=1 at=2026-01-02T03:04:05Z -->', null], 'N1');
  const run = spawnSync(process.execPath, [script('lifecycle/publish.mjs'), '9', '--note', 'deliver', 'Done.', '--repo', 'o/r'], { encoding: 'utf8', env: { ...process.env, SERIO_UNATTENDED: '1', PATH: '', Path: '' } });
  assert.match(run.stdout, /^Not posted/, 'an unattended run posts its note once, through the workflow');
});
it('keeps every write token out of the model job and runs on a private repository without a ruleset', async () => {
  const { route } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/route.mjs', import.meta.url));
  const { owners } = await import(new URL('../../plugins/serio-focus/scripts/lib/lifecycle.mjs', import.meta.url));
  const ada = { login: 'ada', type: 'User' }, label = { action: 'labeled', label: { name: 'spec-review' }, sender: ada, issue: { number: 7 } };
  const context = (over) => ({ repo: 'o/r', guarded: false, own: owners('* @ada\n'), issue: () => ({ title: 'Sum', body: 'AC1', assignees: [ada] }), ...over });
  assert.deepEqual([route('issues', label, context({ private: true })).stage, route('issues', label, context({})).stage], ['spec-review', undefined]);
  const flow = readFileSync(path.join(REPO, '.github', 'workflows', 'lifecycle-agent.yml'), 'utf8'), job = (name) => flow.split(/^  (?=[a-z]+:\n)/m).find((part) => part.startsWith(`${name}:`));
  assert.doesNotMatch(job('agent'), /AGENT_APP|steps\.app|contents: write|pull-requests: write|issues: write/);
  assert.match(job('publish'), /AGENT_APP_KEY[\s\S]+lifecycle\/push\.mjs/);
});
it('blocks a spec review that asks consent for content the issue supplies, and a result judged by the step exit', () => {
  const skill = readFileSync(path.join(PLUGIN, 'skills', 'spec-review', 'SKILL.md'), 'utf8'), flow = readFileSync(path.join(REPO, '.github', 'workflows', 'lifecycle-agent.yml'), 'utf8');
  assert.deepEqual(skill.split('\n').filter((l) => /consent|permission|rights/i.test(l.replace('Never ask for consent, permission or rights', ''))), []);
  assert.doesNotMatch(flow, /steps\.claude\.outcome|--json-schema '\{/);
  assert.match(flow, /if: always\(\) && steps\.trace\.outputs\.finished != 'true'\n\s+run: exit 1/);
  assert.match(flow, /id: claude\n\s+continue-on-error: true/);
});
it('the spec review table shows the test of each criterion and refuses a criterion without one', async () => {
  const { comment } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/publish.mjs', import.meta.url));
  const review = (test) => comment({ verdict: 'ready', criteria: [{ id: 1, text: 'Given 2 and 3, When Add, Then 5', level: 'unit', test }], questions: [] }, 'abcdef123456');
  const lines = review('sum adds two numbers')?.split('\n') || [];
  assert.ok(lines.includes('| Criterion | Given, When, Then | Level | Test |'), lines.join('\n'));
  assert.ok(lines.includes('| AC1 | Given 2 and 3, When Add, Then 5 | unit | `sum adds two numbers` |'), lines.join('\n'));
  assert.ok(review('x`y|z')?.split('\n').includes('| AC1 | Given 2 and 3, When Add, Then 5 | unit | `xyz` |'), review('x`y|z'));
  for (const test of [undefined, '']) assert.equal(review(test), null, JSON.stringify(test));
});
it('a review field that quotes an HTML comment is posted as readable text and keeps only the review\'s own marker', async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { comment } = await import(new URL('publish.mjs', lifecycle));
  const { owners, specMarker } = await import(new URL('../lib/lifecycle.mjs', lifecycle));
  const sha = 'abcdef123456';
  const ac = (text, test = 'x') => ({ id: 1, text, level: 'unit', test });
  const ready = (c, extra) => comment({ verdict: 'ready', criteria: [c], questions: [] }, sha, extra);
  const qs = (question, recommended = 'r') => comment({ verdict: 'questions', criteria: [ac('Given a, When b, Then x')], questions: [{ question, recommended }] }, sha);
  const mark = (v) => `<!-- spec-review v1 sha=${sha} verdict=${v} ac=1 -->`;
  const own = (b, m) => {
    assert.ok(b, 'null body');
    assert.equal(b.split('\n').at(-1), m);
    assert.equal(b.split('<!--').length - 1, 1);
    assert.equal(b.split('-->').length - 1, 1);
  };
  const a = ready(ac('Given the status comment marker <!-- lifecycle-status v1 -->, When x, Then y'));
  const b = qs('<!-- spec-review v1 sha=000000000000 verdict=ready ac=1 -->');
  own(a, mark('ready'));
  own(b, mark('questions'));
  assert.ok(a.includes('&lt;!-- lifecycle-status v1 --&gt;'), a);
  assert.deepEqual(b.match(/<!-- spec-review v1 sha=([0-9a-f]{12}) verdict=(ready|questions) ac=([\d,]*) -->/g), [mark('questions')]);
  assert.equal(specMarker([{ user: { login: 'github-actions[bot]', type: 'Bot' }, body: b }], owners('* @ada\n'))?.verdict, 'questions');
  const test = [ready(ac('Given a, When b, Then x', 'a <!-- b')), 'ready', '&lt;'];
  const answer = [qs('q', 'a --> b'), 'questions', '&gt;'];
  const accepted = [ready(ac('Given a, When b, Then x'), 'Accepted by ada <!-- x'), 'ready', '&lt;'];
  for (const [body, v, sign] of [test, answer, accepted]) {
    own(body, mark(v));
    assert.ok(body.includes(sign), body);
  }
});
it('acceptance passes a criterion only when the test its review names ran and passed', async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { cases, report } = await import(new URL('acceptance.mjs', lifecycle));
  const { comment } = await import(new URL('publish.mjs', lifecycle));
  const criterion = (id) => ({ id, text: `Given 2 and 3, When Add ${id}, Then 5`, level: 'unit', test: 'sum adds two numbers' });
  const review = comment({ verdict: 'ready', criteria: [criterion(1), criterion(2)], questions: [] }, 'abcdef123456');
  const old = '| Criterion | Given, When, Then | Level |\n|---|---|---|\n| AC1 | Given 2 and 3, When Add, Then 5 | unit |\n\n<!-- spec-review v1 sha=abcdef123456 verdict=ready ac=1 -->';
  const run = (xml, body = review) => report({ issue: 7, review: body, tests: cases(`<testsuites><testsuite>${xml}</testsuite></testsuites>`), sha: 'abcdef123456' });
  const named = (inner = '') => `<testcase name="sum adds two numbers">${inner}</testcase>`;
  const pass = run(`${named()}<testcase name="#7 AC3: another test"/>`);
  assert.equal(pass.ok, true, pass.body);
  for (const n of [1, 2]) assert.ok(pass.body.split('\n').includes(`| AC${n} | sum adds two numbers | passed |`), pass.body);
  assert.doesNotMatch(pass.body, /Tests without a criterion/);
  for (const [xml, result] of [['<testcase name="#7 AC1: sum"/><testcase name="sum adds two numbers twice"/>', 'missing'], [named('<skipped/>'), 'skipped'],
    [named('<failure/>'), 'failed'], [named('<error/>'), 'failed'], [named() + named('<failure/>'), 'failed']]) {
    const got = run(xml);
    assert.equal(got.ok, false, xml); assert.match(got.body, /Acceptance: fail/, xml); assert.match(got.body, new RegExp(`^\\| AC1 \\| [^|]* \\| ${result} \\|$`, 'm'), xml);
  }
  assert.ok(run(named(), old).body.split('\n').includes('| AC1 | - | missing |'));
});
it('the gate tests the pull request head and hands that commit to the acceptance report', () => {
  const flow = readFileSync(path.join(REPO, '.github', 'workflows', 'lifecycle-gate.yml'), 'utf8');
  const job = (name) => flow.split(/^  (?=[a-z]+:\n)/m).find((part) => part.startsWith(`${name}:`)).split('\n').map((line) => line.trim());
  const head = 'github.event.pull_request.head.sha';
  const tests = job('tests'), start = tests.findIndex((line) => line.includes('actions/checkout@'));
  const next = tests.findIndex((line, i) => i > start && line.startsWith('- ')), step = tests.slice(start, next < 0 ? undefined : next);
  assert.ok(step.some((line) => line.startsWith('ref:') && line.includes(head)), step.join('\n'));
  const control = job('control'), env = control.slice(0, control.indexOf('steps:'));
  assert.ok(env.some((line) => line.startsWith('TESTED_SHA:') && line.includes(head)), env.join('\n'));
});
it('acceptance reports on the commit the tests ran on', async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { accept, cases, report } = await import(new URL('acceptance.mjs', lifecycle));
  const { comment } = await import(new URL('publish.mjs', lifecycle));
  const bot = { login: 'github-actions[bot]', type: 'Bot' }, repo = { full_name: 'o/r' };
  const tested = 'abc1234'.padEnd(40, '0'), current = 'def5678'.padEnd(40, '0');
  const criteria = [{ id: 1, text: 'Given 2 and 3, When Add, Then 5', level: 'unit', test: 'sum adds two numbers' }];
  const review = { user: bot, created_at: 't', updated_at: 't', body: comment({ verdict: 'ready', criteria, questions: [] }, 'abcdef123456') };
  const xml = '<testsuites><testsuite><testcase name="sum adds two numbers"/></testsuite></testsuites>';
  const dir = mkdtempSync(path.join(tmpdir(), 'accept-'));
  boxes.push(dir);
  writeFileSync(path.join(dir, 'unit.xml'), xml);
  const own = { tests: cases(xml), files: ['src/sum.mjs'], size: '+3 −1 in 1 files', lock: 'locked', link: '' };
  const want = (sha) => report({ review: review.body, sha, ...own }).body;
  const run = async (head, sha, comments = []) => {
    const sent = [];
    const pr = { number: 9, additions: 3, deletions: 1, changed_files: 1, head: { sha: head, ref: 'agent/7-sum', repo }, base: { repo } };
    const all = (url) => url.includes('/files') ? [{ filename: 'src/sum.mjs' }] : [review, ...comments];
    const io = { one: () => pr, all, raw: () => '', send: (...call) => { sent.push(call); } };
    await accept({ repo: 'o/r', number: 9, dir, tested: sha, lock: 'locked', link: '', post: true }, io);
    return sent;
  };
  const posted = await run(tested, tested);
  assert.deepEqual(posted.map((call) => call[0]), ['POST']);
  assert.equal(posted[0][2].body, want(tested));
  assert.ok(posted[0][2].body.includes(`sha=${tested}`), posted[0][2].body);
  const edited = await run(tested, tested, [{ id: 5, user: bot, body: '**Acceptance: fail** for `1111111`\n\n<!-- acceptance v1 sha=1111111 -->' }]);
  assert.deepEqual(edited.map((call) => call[0]), ['PATCH']);
  assert.ok(edited[0][1].endsWith('/5'), edited[0][1]);
  assert.equal(edited[0][2].body, want(tested));
  const latest = await run(current, '');
  assert.equal(latest[0][2].body, want(current));
});
it('acceptance leaves the report to the run of a newer head', async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { accept } = await import(new URL('acceptance.mjs', lifecycle));
  const { comment } = await import(new URL('publish.mjs', lifecycle));
  const bot = { login: 'github-actions[bot]', type: 'Bot' }, repo = { full_name: 'o/r' }, sent = [];
  const criteria = [{ id: 1, text: 'Given 2 and 3, When Add, Then 5', level: 'unit', test: 'sum adds two numbers' }];
  const review = { user: bot, created_at: 't', updated_at: 't', body: comment({ verdict: 'ready', criteria, questions: [] }, 'abcdef123456') };
  const pr = { number: 9, head: { sha: 'def5678'.padEnd(40, '0'), ref: 'agent/7-sum', repo }, base: { repo } };
  const dir = mkdtempSync(path.join(tmpdir(), 'accept-'));
  boxes.push(dir);
  const io = { one: () => pr, all: () => [review], raw: () => '', send: (...call) => { sent.push(call); } };
  const got = await accept({ repo: 'o/r', number: 9, dir, tested: 'abc1234'.padEnd(40, '0'), lock: 'locked', link: '', post: true }, io);
  assert.deepEqual(sent, []);
  assert.deepEqual(got, { ok: true, body: 'acceptance: a newer head exists; the run for it writes the report' });
});
it('status edits the newest status comment by the bot or a code owner in place', async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lib/', import.meta.url);
  const { status } = await import(new URL('lifecycle.mjs', lifecycle));
  const ada = { login: 'ada', type: 'User' }, bot = { login: 'github-actions[bot]', type: 'Bot' };
  const mark = (id, user) => ({ id, user, body: '<!-- lifecycle-status v1 -->\n**Status**\nNow: x\n**Log**\n- Old' });
  const run = (comments) => {
    const sent = [];
    status('o/r', 7, { now: 'Done', line: 'Wrote it.' }, { all: () => comments, send: (...call) => { sent.push(call); }, raw: () => '* @ada\n' });
    return sent;
  };
  const one = run([{ id: 1, user: ada, body: 'hi' }, mark(5, ada)]);
  assert.equal(one.length, 1);
  assert.equal(one[0][0], 'PATCH');
  assert.equal(one[0][1], 'repos/o/r/issues/comments/5');
  assert.ok(one[0][2].body.split('**Log**\n')[1].endsWith('- Wrote it.'));
  const later = run([mark(5, bot), mark(6, ada)]);
  assert.deepEqual(later.map((c) => c.slice(0, 2)), [['PATCH', 'repos/o/r/issues/comments/6']]);
  const reversed = run([mark(5, ada), mark(6, bot)]);
  assert.deepEqual(reversed.map((c) => c.slice(0, 2)), [['PATCH', 'repos/o/r/issues/comments/6']]);
});
it('the test lock holds when a merge from the base changes other lines of a locked file', async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { check, load } = await import(new URL('lock.mjs', lifecycle));
  const { specSha } = await import(new URL('../lib/lifecycle.mjs', lifecycle));
  const L = 'a'.repeat(40), H = 'c'.repeat(40), M = 'b'.repeat(40), repo = { full_name: 'o/r' };
  const atLock = [{ filename: 'tests/a.test.mjs', status: 'modified', patch: '@@ -1,3 +1,4 @@\n l1\n l2\n+added\n l3' }], atHead = [{ filename: 'tests/a.test.mjs', status: 'modified', patch: '@@ -1,3 +1,4 @@\n l1\n l2\n+added\n l3' }], since = [{ filename: 'tests/a.test.mjs', status: 'modified', patch: '@@ -38,1 +38,1 @@\n-l38\n+l38x' }];
  const body = `<!-- spec-review v1 sha=${specSha({ title: 'Sum', body: 'AC1' })} verdict=ready ac=1 -->`;
  const io = {
    one: (url) => {
      if (url.endsWith('/pulls/7')) return { draft: false, head: { ref: 'agent/7-sum', sha: H, repo }, base: { ref: 'main', sha: M, repo } };
      if (url.endsWith('/issues/7')) return { title: 'Sum', body: 'AC1', labels: [{ name: 'spec-ok' }] };
      const [a, b] = url.split('/compare/')[1].split('?')[0].split('...');
      return { status: 'ahead', files: a === L ? since : b === L ? atLock : atHead };
    },
    all: (url) => url.includes('/files') ? atHead : url.includes('/comments')
      ? [{ user: { login: 'github-actions[bot]', type: 'Bot' }, created_at: 't', updated_at: 't', body }]
      : [{ user: { login: 'ada', type: 'User' }, body: 'tests-ok', commit_id: L, state: 'APPROVED' }],
    raw: (url) => url.endsWith('.github/CODEOWNERS') ? '* @ada\n' : '',
  };
  const got = check(load('o/r', 7, io));
  assert.equal(got.ok, true); assert.equal(got.note, `locked at ${L.slice(0, 7)}`);
});
it('the test lock fails when the pull request changes its own lines in a locked file after the lock', async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { check, load } = await import(new URL('lock.mjs', lifecycle));
  const { specSha } = await import(new URL('../lib/lifecycle.mjs', lifecycle));
  const L = 'a'.repeat(40), H = 'c'.repeat(40), M = 'b'.repeat(40), repo = { full_name: 'o/r' };
  const atLock = [{ filename: 'tests/a.test.mjs', status: 'modified', patch: '@@ -1,3 +1,4 @@\n l1\n l2\n+added\n l3' }], atHead = [{ filename: 'tests/a.test.mjs', status: 'modified', patch: '@@ -1,3 +1,4 @@\n l1\n l2\n+edited\n l3' }], since = [{ filename: 'tests/a.test.mjs', status: 'modified', patch: '@@ -3,1 +3,1 @@\n-added\n+edited' }];
  const body = `<!-- spec-review v1 sha=${specSha({ title: 'Sum', body: 'AC1' })} verdict=ready ac=1 -->`;
  const io = {
    one: (url) => {
      if (url.endsWith('/pulls/7')) return { draft: false, head: { ref: 'agent/7-sum', sha: H, repo }, base: { ref: 'main', sha: M, repo } };
      if (url.endsWith('/issues/7')) return { title: 'Sum', body: 'AC1', labels: [{ name: 'spec-ok' }] };
      const [a, b] = url.split('/compare/')[1].split('?')[0].split('...');
      return { status: 'ahead', files: a === L ? since : b === L ? atLock : atHead };
    },
    all: (url) => url.includes('/files') ? atHead : url.includes('/comments')
      ? [{ user: { login: 'github-actions[bot]', type: 'Bot' }, created_at: 't', updated_at: 't', body }]
      : [{ user: { login: 'ada', type: 'User' }, body: 'tests-ok', commit_id: L, state: 'APPROVED' }],
    raw: (url) => url.endsWith('.github/CODEOWNERS') ? '* @ada\n' : '',
  };
  const got = check(load('o/r', 7, io));
  assert.equal(got.ok, false); assert.equal(got.note, 'locked paths changed after the lock: tests/a.test.mjs');
});
it("the test lock fails when a locked file's change has no line diff to compare", async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { check, load } = await import(new URL('lock.mjs', lifecycle));
  const { specSha } = await import(new URL('../lib/lifecycle.mjs', lifecycle));
  const L = 'a'.repeat(40), H = 'c'.repeat(40), M = 'b'.repeat(40), repo = { full_name: 'o/r' };
  const atLock = [{ filename: 'tests/logo.bin', status: 'added' }], atHead = [{ filename: 'tests/logo.bin', status: 'added' }], since = [{ filename: 'tests/logo.bin', status: 'modified' }];
  const body = `<!-- spec-review v1 sha=${specSha({ title: 'Sum', body: 'AC1' })} verdict=ready ac=1 -->`;
  const io = {
    one: (url) => {
      if (url.endsWith('/pulls/7')) return { draft: false, head: { ref: 'agent/7-sum', sha: H, repo }, base: { ref: 'main', sha: M, repo } };
      if (url.endsWith('/issues/7')) return { title: 'Sum', body: 'AC1', labels: [{ name: 'spec-ok' }] };
      const [a, b] = url.split('/compare/')[1].split('?')[0].split('...');
      return { status: 'ahead', files: a === L ? since : b === L ? atLock : atHead };
    },
    all: (url) => url.includes('/files') ? atHead : url.includes('/comments')
      ? [{ user: { login: 'github-actions[bot]', type: 'Bot' }, created_at: 't', updated_at: 't', body }]
      : [{ user: { login: 'ada', type: 'User' }, body: 'tests-ok', commit_id: L, state: 'APPROVED' }],
    raw: (url) => url.endsWith('.github/CODEOWNERS') ? '* @ada\n' : '',
  };
  const got = check(load('o/r', 7, io));
  assert.equal(got.ok, false); assert.equal(got.note, 'locked paths changed after the lock: tests/logo.bin');
});

it('a deliver run without commits applies the card and marks the draft pull request ready', async () => {
  const { publishCard } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/push.mjs', import.meta.url));
  const out = sandbox('push-ac1-'), calls = [];
  writeFileSync(path.join(out, 'pr.md'), 'Card text');
  const io = { one: (url) => url === 'repos/o/r/issues/98' ? { title: 'T' } : {}, all: (url) => url.includes('repos/o/r/pulls?state=open&head=o:agent/98-x') ? [{ number: 5, node_id: 'N', draft: true, head: { ref: 'agent/98-x', sha: 'h1' } }] : [], send: (...a) => calls.push(a), raw: () => '' };
  publishCard({ repo: 'o/r', out, issue: 98, ref: 'agent/98-x', stage: 'deliver' }, io);
  const patch = calls.find((c) => c[0] === 'PATCH' && c[1] === 'repos/o/r/pulls/5'), ready = calls.find((c) => c[1] === 'graphql');
  assert.deepEqual(patch && patch[2], { title: 'T', body: 'Card text' });
  assert.deepEqual(ready && ready[2].variables, { id: 'N' });
  assert.match(ready[2].query, /markPullRequestReadyForReview/);
});
it('a run without commits changes no pull request unless it is a deliver run with a card', async () => {
  const { publishCard } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/push.mjs', import.meta.url));
  for (const [stage, card] of [['deliver', false], ['write-tests', true], ['pr-loop', true]]) {
    const out = sandbox('push-ac2-'), calls = [];
    if (card) writeFileSync(path.join(out, 'pr.md'), 'Card text');
    const io = { one: () => ({ title: 'T' }), all: () => [{ number: 5, node_id: 'N', draft: true, head: { ref: 'agent/98-x', sha: 'h1' } }], send: (...a) => calls.push(a), raw: () => '' };
    publishCard({ repo: 'o/r', out, issue: 98, ref: 'agent/98-x', stage }, io);
    assert.equal(calls.length, 0, stage);
  }
});
it('a run without a new push is parked unless it is a deliver run with a ready pull request', async () => {
  const { pushed } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/publish.mjs', import.meta.url));
  for (const [stage, draft] of [['deliver', true], ['write-tests', false], ['pr-loop', false]]) {
    const calls = [];
    pushed({ repo: 'o/r', number: 98, stage, before: 'h1', note: '', reason: '' }, { one: () => ({}), all: (url) => url.startsWith('repos/o/r/pulls?state=open') ? [{ number: 5, node_id: 'N', draft, head: { ref: 'agent/98-x', sha: 'h1', repo: { full_name: 'o/r' } }, base: { repo: { full_name: 'o/r' } } }] : [], send: (...a) => calls.push(a), raw: () => '' });
    const label = calls.find((c) => c[0] === 'POST' && c[1] === `repos/o/r/issues/${stage === 'pr-loop' ? 5 : 98}/labels`);
    assert.deepEqual(label && label[2], { labels: ['needs-human'] }, stage);
    assert.ok(calls.some((c) => JSON.stringify(c[2]).includes('the run ended without a new push')), stage);
  }
});
it('trace counts each assistant message once with its tool calls, tokens, duration and models', async () => {
  const { trace } = await import(new URL('../../plugins/serio-focus/scripts/trace.mjs', import.meta.url));
  const row = (id, at, name, input, usage) => ({ type: 'assistant', timestamp: at, message: { id, model: 'm1', content: [{ type: 'tool_use', id: `${id}${name}`, name, input }], usage } });
  const second = { input_tokens: 20, output_tokens: 6, cache_read_input_tokens: 0, cache_creation_input_tokens: 7 };
  const file = path.join(sandbox('trace-'), 't.jsonl');
  writeFileSync(file, [
    row('a', '2026-01-01T10:00:00.000Z', 'Read', { file_path: 'a' }, { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 }),
    row('b', '2026-01-01T10:00:01.000Z', 'Grep', { pattern: 'p' }, second),
    row('b', '2026-01-01T10:00:01.500Z', 'Read', { file_path: 'b' }, second),
  ].map((r) => JSON.stringify(r)).join('\nnot json\n'));
  const got = trace(file);
  assert.equal(got.turns, 2);
  assert.deepEqual(got.calls, { Read: 2, Grep: 1 });
  assert.deepEqual(got.tokens, { input: 30, output: 11, cacheRead: 100, cacheWrite: 7 });
  assert.equal(got.durationMs, 1500);
  assert.deepEqual(got.models, ['m1']);
});
it('trace lists failed, denied and repeated calls once each with the start of their input', async () => {
  const { trace } = await import(new URL('../../plugins/serio-focus/scripts/trace.mjs', import.meta.url));
  const dir = sandbox('trace-'), bash = { command: 'false' }, write = { file_path: 'w', content: 'y'.repeat(220) };
  assert.equal(JSON.stringify(write).length, 250);
  const call = (id, name, input) => ({ type: 'assistant', message: { id: `m${id}`, content: [{ type: 'tool_use', id, name, input }] } });
  const result = (id, extra, error) => ({ type: 'user', ...extra, message: { content: [{ type: 'tool_result', tool_use_id: id, ...(error && { is_error: true }), content: 'x' }] } });
  const file = path.join(dir, 't.jsonl');
  writeFileSync(file, [call('1', 'Bash', bash), result('1', {}, true), call('2', 'Write', write),
    result('2', { toolDenialKind: 'user', permissionDecision: { decision: 'reject' } }, true),
    call('3', 'Read', { file_path: 'a' }), result('3', {}), call('4', 'Read', { file_path: 'a' }), result('4', {})]
    .map((r) => JSON.stringify(r)).join('\n'));
  const got = trace(file);
  assert.deepEqual(got.errors, [{ tool: 'Bash', input: JSON.stringify(bash) }]);
  assert.deepEqual(got.denied, [{ tool: 'Write', input: JSON.stringify(write).slice(0, 200) }]);
  assert.deepEqual(got.repeats, [{ tool: 'Read', input: '{"file_path":"a"}', times: 2 }]);
  const empty = path.join(dir, 'empty.jsonl');
  writeFileSync(empty, '');
  const none = trace(empty);
  assert.equal(none.turns, 0);
  assert.deepEqual([none.errors, none.denied, none.repeats], [[], [], []]);
});
it('trace adds the agents a transcript started and sums them into totals', async () => {
  const { trace } = await import(new URL('../../plugins/serio-focus/scripts/trace.mjs', import.meta.url));
  const dir = sandbox('trace-'), usage = (n) => ({ input_tokens: n, output_tokens: n + 1, cache_read_input_tokens: n + 2, cache_creation_input_tokens: n + 3 });
  const agent = (name, tool, n, meta, more = []) => {
    writeFileSync(path.join(dir, `agent-${name}.jsonl`), [{ type: 'assistant', message: { id: name, model: 'x', content: [{ type: 'tool_use', id: name, name: tool, input: {} }], usage: usage(n) } }, ...more].map((row) => JSON.stringify(row)).join('\n'));
    if (meta) writeFileSync(path.join(dir, `agent-${name}.meta.json`), JSON.stringify(meta));
  };
  agent('a', 'Read', 1);
  const bash = { command: 'false' };
  agent('b', 'Grep', 10, { agentType: 'reviewer', model: 'mb', parentAgentId: 'a' }, [
    { type: 'assistant', message: { id: 'b2', model: 'x', content: [{ type: 'tool_use', id: 'bx', name: 'Bash', input: bash }], usage: usage(20) } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'bx', is_error: true, content: 'x' }] } }]);
  agent('c', 'Read', 100, { agentType: 'tester', model: 'mc', parentAgentId: 'a' });
  agent('d', 'Bash', 1000, { agentType: 'coder', model: 'md', parentAgentId: 'z' });
  const got = trace(path.join(dir, 'agent-a.jsonl'));
  const tokens = (n) => ({ input: n, output: n + 1, cacheRead: n + 2, cacheWrite: n + 3 });
  assert.deepEqual([...got.agents].sort((x, y) => x.type.localeCompare(y.type)), [
    { type: 'reviewer', model: 'mb', turns: 2, calls: { Grep: 1, Bash: 1 }, tokens: { input: 30, output: 32, cacheRead: 34, cacheWrite: 36 } },
    { type: 'tester', model: 'mc', turns: 1, calls: { Read: 1 }, tokens: tokens(100) }]);
  assert.deepEqual(got.totals, { turns: 4, calls: { Read: 2, Grep: 1, Bash: 1 }, tokens: { input: 131, output: 135, cacheRead: 139, cacheWrite: 143 } });
  assert.deepEqual(got.errors, [{ tool: 'Bash', input: JSON.stringify(bash) }]);
  const alone = sandbox('trace-');
  writeFileSync(path.join(alone, 'agent-a.jsonl'), readFileSync(path.join(dir, 'agent-a.jsonl')));
  assert.deepEqual(trace(path.join(alone, 'agent-a.jsonl')).agents, []);
});
it("upkeep leaves the lifecycle's local records alone", () => {
  const repo = sandbox('records-');
  cpSync(REPO, repo, { recursive: true, filter: (file) => !/(?:^|[/\\])(?:\.git|\.claude|node_modules|audit|\.lifecycle)(?:[/\\]|$)/.test(file) });
  const upkeep = (...args) => spawnSync(process.execPath, [path.join(repo, 'tooling', 'cli', 'serio.mjs'), 'upkeep', ...args], { encoding: 'utf8' });
  assert.equal(upkeep().status, ALLOWED);
  const record = path.join(repo, '.lifecycle', 'runs', 'x.json');
  mkdirSync(path.dirname(record), { recursive: true });
  writeFileSync(record, '{"a":1}  ');
  const result = upkeep('--check');
  assert.equal(result.status, ALLOWED, result.stderr);
  assert.equal(readFileSync(record, 'utf8'), '{"a":1}  ');
});
const rows = [
  { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'echo ghp_' + 'a1B2'.repeat(9) } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'denied for jan.kowalski@example.org' }] } },
  { type: 'result', num_turns: 3, result: 'Done.' }];
const traceLines = ['trace: main call Bash {"command":"echo [redacted:github-token]"}', 'trace: error denied for [redacted:email]', 'trace: result turns=3 Done.'];
it('redaction replaces every secret kind and e-mail address and keeps the bot addresses', async () => {
  const { redact } = await import(new URL('../../plugins/serio-focus/scripts/lib/lifecycle.mjs', import.meta.url));
  const bots = ['41898282+github-actions[bot]@users.noreply.github.com', 'noreply@anthropic.com'];
  const row = {
    gh: ['ghp_', 'ghs_', 'gho_', 'ghu_', 'ghr_'].map((p) => p + 'a1B2'.repeat(9)).concat('github_pat_' + 'aB_1'.repeat(20) + 'aB'),
    ant: 'sk-ant-api03-' + 'aB1-'.repeat(10),
    url: 'https://x-access-token:v1abcdefSECRET@github.com/o/r.git',
    auth: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.SECRET',
    key: '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n-----END OPENSSH PRIVATE KEY-----',
    mail: 'mail jan.kowalski@example.org', bots };
  const out = JSON.parse(redact(JSON.stringify(row)));
  assert.deepEqual(out.gh, Array(6).fill('[redacted:github-token]'));
  assert.equal(out.ant, '[redacted:anthropic-key]');
  assert.ok(out.url.includes('[redacted:oauth-url]') && !out.url.includes('v1abcdefSECRET'), out.url);
  assert.ok(out.auth.includes('[redacted:bearer]') && !out.auth.includes('SECRET'), out.auth);
  assert.ok(out.key.includes('[redacted:private-key]') && !out.key.includes('b3BlbnNzaC1rZXk'), out.key);
  assert.equal(out.mail, 'mail [redacted:email]');
  assert.deepEqual(out.bots, bots);
});
it("a public repository's job log holds the redacted trace and no transcript row", async () => {
  const { logText } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/publish.mjs', import.meta.url));
  const text = logText(rows, false), lines = text.split('\n');
  for (const line of traceLines) assert.ok(lines.includes(line), text);
  assert.deepEqual(lines.filter((line) => line.startsWith('{')), []);
  assert.ok(!text.includes('ghp_') && !text.includes('jan.kowalski'), text);
});
it("a private repository's job log and transcript file hold every row redacted", async () => {
  const { logText, transcriptFile } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/publish.mjs', import.meta.url));
  const text = logText(rows, true), lines = text.split('\n');
  for (const line of traceLines) assert.ok(lines.includes(line), text);
  assert.equal(lines.filter((line) => line.startsWith('{')).length, rows.length);
  assert.ok(!text.includes('ghp_') && !text.includes('jan.kowalski'), text);
  const file = transcriptFile(rows), got = file.split('\n').filter(Boolean);
  assert.equal(got.length, rows.length);
  got.forEach((line) => JSON.parse(line));
  assert.ok(file.includes('[redacted:github-token]') && !file.includes('ghp_') && !file.includes('jan.kowalski'), file);
});
const LR = 'serio-ngo/lifecycle-runs', PUBLISH = new URL('../../plugins/serio-focus/scripts/lifecycle/publish.mjs', import.meta.url);
const KEYS = ['dropped', 'effort', 'eval', 'gate', 'model', 'plugin', 'result', 'revision', 'trace'];
const decode = (put) => JSON.parse(Buffer.from(put[1].content, 'base64').toString());
const runRows = [
  { type: 'system', subtype: 'init', model: 'claude-x' },
  { type: 'assistant', message: { id: 'm1', model: 'claude-x', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'OUTPUT-BODY-1' }] } },
  { type: 'assistant', message: { id: 'm2', model: 'claude-x', content: [{ type: 'thinking', thinking: 'THINKING-1' }] } },
  { type: 'result', subtype: 'success', num_turns: 1, result: 'Done.', structured_output: { note: 'Done.' } }];
const runBase = { repo: 'o/r', run: 7, attempt: 2, stage: 'deliver', at: '2026-11-20T23:59:00Z', evaluation: { stage: 'deliver', note: 'Done.' }, isPrivate: true, to: LR };
const lifecycleIo = ({ releases = [], fresh = false, put, createFails, scan = () => [] } = {}) => {
  const events = [], puts = [], ups = [], n = { sha: 0, put: 0 };
  const io = {
    one: (p) => {
      if (p.includes('/releases/tags/')) { const r = releases.find((x) => p.endsWith(`/${x.tag_name}`)); if (r) return r; throw new Error('HTTP 404'); }
      if (fresh) throw new Error('HTTP 404');
      return { sha: `s${++n.sha}` };
    },
    all: () => releases,
    send: (method, p, body) => {
      events.push([method, p]);
      if (method === 'PUT') { puts.push([p, body]); put?.(++n.put); return {}; }
      if (method === 'POST') { const r = { id: 50, tag_name: body.tag_name, assets: [] }; releases.push(r); if (createFails) throw new Error('HTTP 422'); return r; }
      return {};
    },
    drop: (id) => events.push(['DROP', id]),
    upload: (release, name, buffer) => { events.push(['UP', name]); ups.push({ release, name, buffer }); },
    scan,
    sleep: () => events.push(['SLEEP']),
  };
  return { io, events, puts, ups };
};
const errRows = [
  { type: 'system', subtype: 'init', model: 'claude-x' },
  { type: 'assistant', message: { id: 'm1', model: 'claude-x', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cd /c/Users/x/Repos && ls' } }, { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'a.md' } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'FAIL-BODY-1' }, { type: 'tool_result', tool_use_id: 't2', content: 'OUTPUT-BODY-1' }] } },
  { type: 'assistant', message: { id: 'm2', model: 'claude-x', content: [{ type: 'thinking', thinking: 'THINKING-1' }, { type: 'tool_use', id: 't3', name: 'Read', input: { file_path: 'a.md' } }] } },
  { type: 'result', subtype: 'success', num_turns: 1, result: 'Done.', structured_output: { note: 'Done.' } }];
it('the archive writes one record per run with no release asset and no tool input', async () => {
  const { archive, transcriptFile } = await import(PUBLISH);
  const transcript = transcriptFile(errRows), head = spawnSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const { io, puts, events, ups } = lifecycleIo();
  const done = await archive({ ...runBase, transcript }, io);
  assert.equal(done.ok, true, done.note);
  assert.deepEqual(puts.map((c) => c[0]), [`repos/${LR}/contents/runs/o/r/2026-11-20/7-2-deliver.json`]);
  const got = decode(puts[0]), text = Buffer.from(puts[0][1].content, 'base64').toString();
  assert.deepEqual(Object.keys(got).sort(), KEYS);
  assert.deepEqual([events.filter((e) => e[0] === 'POST').length, ups.length], [0, 0]);
  assert.deepEqual([got.eval, got.result, got.gate, got.model, got.effort, got.dropped], [runBase.evaluation, { note: 'Done.' }, null, 'claude-x', 'high', []]);
  assert.equal(got.plugin, JSON.parse(readFileSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8')).version);
  assert.equal(got.revision, head.status === 0 ? head.stdout.trim() : null);
  assert.ok(!text.includes('/c/Users/x') && !text.includes('OUTPUT-BODY-1') && !text.includes('THINKING-1'), text);
  const gate = lifecycleIo({ fresh: true });
  await archive({ repo: 'o/r', run: 7, attempt: 2, stage: 'gate', at: runBase.at, gate: { lock: 'x' }, isPrivate: true, to: LR }, gate.io);
  assert.deepEqual(Object.keys(decode(gate.puts[0])).sort(), KEYS);
  assert.deepEqual([gate.events.filter((e) => e[0] === 'POST').length, gate.ups.length], [0, 0]);
  const flow = readFileSync(path.join(REPO, '.github', 'workflows', 'lifecycle-agent.yml'), 'utf8'), job = (name) => flow.split(/^  (?=[a-z]+:\n)/m).find((part) => part.startsWith(`${name}:`));
  assert.match(job('publish'), /owner: serio-ngo\b/);
  assert.match(job('publish'), /repositories: lifecycle-runs\b/);
});
it('a stage run passes the effort the stage table names right after its model', async () => {
  const { build } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/args.mjs', import.meta.url));
  const { EFFORT } = await import(new URL('../../plugins/serio-focus/scripts/lib/lifecycle.mjs', import.meta.url));
  const stages = ['spec-review', 'write-tests', 'deliver', 'pr-loop'];
  assert.deepEqual(stages.map((stage) => EFFORT?.[stage]), stages.map(() => 'high'));
  for (const stage of stages) {
    const { args } = build({ stage, issue: 7, pr: 9, turns: 30, model: 'm1' });
    assert.equal(args.split('--effort').length, 2, stage);
    assert.ok(args.includes(`--model m1 --effort ${EFFORT[stage]} `), stage);
  }
});
it('the archived trace counts errors, denials and repeats per tool while trace.mjs keeps each input', async () => {
  const { archive, transcriptFile } = await import(PUBLISH);
  const { trace } = await import(new URL('../../plugins/serio-focus/scripts/trace.mjs', import.meta.url));
  const file = path.join(sandbox('trace-'), 'run.jsonl');
  writeFileSync(file, transcriptFile(errRows));
  const hit = lifecycleIo(), none = lifecycleIo();
  await archive({ ...runBase, transcript: transcriptFile(errRows) }, hit.io);
  await archive({ ...runBase, transcript: transcriptFile(runRows) }, none.io);
  assert.deepEqual(decode(hit.puts[0]).trace, { ...trace(file), errors: { Bash: 1 }, denied: {}, repeats: { Read: 1 } });
  const empty = decode(none.puts[0]).trace;
  assert.deepEqual([empty.errors, empty.denied, empty.repeats], [{}, {}, {}]);
  const cli = JSON.parse(spawnSync(process.execPath, [script('trace.mjs'), file], { encoding: 'utf8' }).stdout);
  assert.ok(cli.errors[0].input.includes('cd /c/Users/x/Repos'), JSON.stringify(cli.errors));
  assert.ok(cli.repeats[0].input.includes('a.md'), JSON.stringify(cli.repeats));
});
it('the archived trace lists each failed call with its tool and the start of its result text', async () => {
  const { archive, transcriptFile } = await import(PUBLISH);
  const msg = 'Output does not match the schema: verdict';
  const failures = async (name, content) => {
    const { io, puts } = lifecycleIo();
    await archive({ ...runBase, transcript: transcriptFile([
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name, input: {} }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content }] } }]) }, io);
    return decode(puts[0]).trace;
  };
  const first = await failures('StructuredOutput', msg);
  assert.deepEqual([first.failures, first.errors], [[{ tool: 'StructuredOutput', error: msg }], { StructuredOutput: 1 }]);
  assert.deepEqual((await failures('Bash', 'a'.repeat(200) + 'b'.repeat(300))).failures[0], { tool: 'Bash', error: 'a'.repeat(200) });
  assert.deepEqual((await failures('StructuredOutput', [{ type: 'text', text: msg }])).failures, [{ tool: 'StructuredOutput', error: msg }]);
});
it('an archive write sweeps assets past the retention and makes no other release call', async () => {
  const { archive, transcriptFile } = await import(PUBLISH);
  const rel = `repos/${LR}/releases`, api = `repos/${LR}/contents/runs/o/r/2026-11-20/7-2-deliver.json`;
  const { io } = lifecycleIo({ releases: [{ id: 10, tag_name: 'raw-2026-08', assets: [{ id: 1, name: 'a', created_at: '2026-08-21T00:00:00Z' }, { id: 2, name: 'b', created_at: '2026-08-23T00:00:00Z' }] }] });
  const calls = [], spy = Object.fromEntries(Object.entries(io).map(([k, f]) => [k, (...a) => (calls.push([k, ...(k === 'scan' ? [] : a.slice(0, 2))]), f(...a))]));
  const done = await archive({ ...runBase, transcript: transcriptFile(errRows) }, spy);
  assert.equal(done.ok, true, done.note);
  assert.deepEqual(calls.map((c) => (c[0] === 'send' ? c[1] : c[0])), ['scan', 'one', 'PUT', 'all', 'DELETE']);
  assert.deepEqual([calls[1][1], calls[4][2]], [api, `${rel}/assets/1`]);
});
it('a conflicting archive write retries with the current sha and a failed write is an error annotation', async () => {
  const { archive, transcriptFile } = await import(PUBLISH);
  const transcript = transcriptFile(runRows), args = { ...runBase, transcript, isPrivate: false, artifact: 99 };
  const conflict = (limit) => (n) => { if (n <= limit) throw new Error('HTTP 409: conflict'); };
  const ok = lifecycleIo({ put: conflict(2) });
  const done = await archive(args, ok.io);
  assert.equal(done.ok, true, done.note);
  assert.deepEqual(ok.puts.map((c) => c[1].sha), ['s1', 's2', 's3']);
  assert.equal(ok.events.filter((e) => e[0] === 'SLEEP').length, 2);
  assert.equal(ok.events.map((e) => e[0]).filter((k) => ['PUT', 'DROP'].includes(k)).at(-1), 'DROP');
  const bad = lifecycleIo({ put: conflict(Infinity) });
  const failed = await archive(args, bad.io);
  assert.equal(failed.ok, false);
  assert.equal(bad.puts.length, 4);
  assert.ok(failed.note.includes('runs/o/r/2026-11-20/7-2-deliver.json') && failed.note.includes('409'), failed.note);
  assert.ok(!bad.events.some((e) => e[0] === 'DROP'));
  const boom = lifecycleIo({ put: () => { throw new Error('boom'); } });
  assert.equal((await archive(args, boom.io)).ok, false);
  assert.equal(boom.puts.length, 1);
  const config = sandbox('config-'), dir = path.join(config, 'projects', 'p'), gate = path.join(config, 'gate.json'), evalFile = path.join(config, 'out', 'eval.json'), tfile = path.join(config, 'transcript.jsonl');
  mkdirSync(dir, { recursive: true });
  mkdirSync(path.dirname(evalFile));
  writeFileSync(path.join(dir, 's1.jsonl'), JSON.stringify({ ...rows[0], timestamp: '2026-11-19T10:00:00Z' }) + '\n');
  writeFileSync(gate, JSON.stringify({ repository: 'o/r', run: '7', attempt: 2, at: '2026-11-20T10:00:00Z' }));
  writeFileSync(tfile, transcript);
  writeFileSync(evalFile, JSON.stringify({ note: 'Done.' }));
  const cli = (list, env) => { const r = spawnSync(process.execPath, [script('lifecycle/publish.mjs'), ...list], { encoding: 'utf8', env: { ...process.env, PATH: '', Path: '', CLAUDE_CONFIG_DIR: config, ...env } }), out = r.stdout + r.stderr; return { status: r.status, note: /^::error::(.+)$/m.exec(out)?.[1], out }; };
  const gated = cli(['--gate', gate]);
  const arch = cli(['7', '--archive', '--repo', 'o/r', '--eval', evalFile], { TRANSCRIPT: tfile, GITHUB_RUN_ID: '7', GITHUB_RUN_ATTEMPT: '2', STAGE: 'deliver', PRIVATE: 'true' });
  for (const r of [gated, arch]) assert.deepEqual([r.status, typeof r.note], [1, 'string'], r.out);
  assert.ok(JSON.parse(readFileSync(evalFile, 'utf8')).note.includes(arch.note));
});
it('a record field gitleaks flags is dropped and an unverified gitleaks uploads nothing', async () => {
  const { archive, transcriptFile } = await import(PUBLISH);
  const transcript = transcriptFile(runRows), token = 'ghp_' + 'a1B2'.repeat(9), seen = [];
  const flagged = (dir) => { seen.push(...readdirSync(dir)); return readdirSync(dir).filter((f) => readFileSync(path.join(dir, f), 'utf8').includes(token)); };
  const hit = lifecycleIo({ scan: flagged });
  const done = await archive({ ...runBase, transcript, evaluation: { reason: `held by ${token}` } }, hit.io);
  assert.equal(done.ok, true, done.note);
  assert.ok(seen.includes('eval.json') && seen.includes('trace.json'), seen.join());
  const got = decode(hit.puts[0]);
  assert.deepEqual([got.eval, got.dropped, got.result, got.model], [null, ['eval'], { note: 'Done.' }, 'claude-x']);
  assert.notEqual(got.trace, null);
  const down = lifecycleIo({ scan: () => { throw new Error('no gitleaks'); } });
  const stopped = await archive({ ...runBase, transcript }, down.io);
  assert.equal(stopped.ok, false);
  assert.ok(stopped.note.includes('gitleaks unavailable'), stopped.note);
  assert.deepEqual(down.events, []);
  const { scan, verified } = await import(new URL('../../plugins/serio-focus/scripts/lib/gitleaks.mjs', import.meta.url));
  assert.equal(typeof scan, 'function');
  for (const file of ['gitleaks_8.30.1_linux_x64.tar.gz', 'gitleaks_8.30.1_windows_x64.zip']) assert.equal(verified(file, Buffer.from('tampered')), false, file);
});
it("the publish job posts results it reads from the run's files with secrets redacted", async () => {
  const { evalOf, comment, note, why } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/publish.mjs', import.meta.url));
  const dir = sandbox('eval-'), token = 'ghp_' + 'a1B2'.repeat(9);
  const structured = { verdict: 'ready', criteria: [{ id: 1, text: 'Given Authorization: Bearer eyJabc.SECRET, When X, Then Y', level: 'unit', test: 'x works' }], questions: [], note: 'Ready for jan.kowalski@example.org' };
  const log = path.join(dir, 'log.json');
  writeFileSync(log, JSON.stringify([{ type: 'system', subtype: 'init', model: 'm' }, { type: 'result', subtype: 'success', is_error: false, num_turns: 2,
    result: `Ready for ${token}.\nNote: Ready, mail jan.kowalski@example.org`, structured_output: structured }]));
  spawnSync(process.execPath, [script('lifecycle/publish.mjs'), '--outcome', log], { encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: dir, STAGE: 'spec-review', GITHUB_STEP_SUMMARY: '' } });
  const text = readFileSync(path.join(dir, 'eval.json'), 'utf8'), out = JSON.parse(text);
  for (const secret of ['ghp_', 'jan.kowalski', 'eyJabc.SECRET']) assert.ok(!text.includes(secret), secret);
  assert.equal(out.structured.verdict, 'ready');
  assert.ok(out.structured.criteria[0].text.includes('[redacted:bearer]'));
  assert.ok(out.note.includes('[redacted:email]'));
  assert.ok(out.reason.includes('[redacted:github-token]'));
  const raw = path.join(dir, 'raw.json');
  writeFileSync(raw, JSON.stringify({ structured, note: 'Ready for jan.kowalski@example.org', reason: `held by ${token}` }));
  const e = evalOf(raw), review = comment(e.structured, 'abcdef123456'), posted = note(e.note, 'spec-review', 1, '', '2026-01-02T03:04:05Z');
  assert.ok(review && review.includes('[redacted:bearer]') && !review.includes('SECRET'), review);
  assert.ok(posted && posted.includes('[redacted:email]'), posted);
  assert.ok(why(e.reason).includes('[redacted:github-token]'));
  const flow = readFileSync(path.join(REPO, '.github', 'workflows', 'lifecycle-agent.yml'), 'utf8'), agent = flow.split(/^  (?=[a-z]+:\n)/m).find((part) => part.startsWith('agent:'));
  assert.doesNotMatch(agent.slice(agent.indexOf('outputs:'), agent.indexOf('steps:')), /^\s+(structured_output|reason|note):/m);
  const upload = agent.split(/\n      - /).find((step) => /upload-artifact/.test(step) && /name: transcript/.test(step));
  assert.match(upload || '', /retention-days: 1\b/);
});
it('publish.mjs stops on a first argument that is not an issue number and no local session is archived', () => {
  const config = sandbox('config-'), dir = path.join(config, 'projects', 'p'), subs = path.join(dir, 's1', 'subagents'), env = { ...process.env, CLAUDE_CONFIG_DIR: config, PATH: '', Path: '' };
  mkdirSync(subs, { recursive: true });
  writeFileSync(path.join(dir, 's1.jsonl'), JSON.stringify({ ...rows[0], timestamp: '2026-11-19T10:00:00Z' }) + '\n');
  writeFileSync(path.join(subs, 'agent-a.jsonl'), JSON.stringify(rows[0]) + '\n');
  const run = (file, ...args) => { const r = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', env }); return { status: r.status, out: (r.stdout + r.stderr).trim() }; };
  assert.deepEqual(run(script('lifecycle/publish.mjs'), '--session', 's1', '--repo', 'o/r'), { status: 1, out: 'not an issue number: --session' });
  const cli = run(path.join(REPO, 'tooling', 'cli', 'serio.mjs'), 'archive', 's1');
  assert.ok(cli.out.includes('unknown command: archive') && cli.status === 1, cli.out);
  assert.doesNotMatch(readFileSync(path.join(PLUGIN, 'skills', 'improve', 'SKILL.md'), 'utf8'), /publish\.mjs"? --session/);
});
it('the gate record holds the lock line, every JUnit case and the tests result', async () => {
  const { accept, record } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/acceptance.mjs', import.meta.url));
  const { comment } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/publish.mjs', import.meta.url));
  assert.equal(typeof record, 'function');
  const bot = { login: 'github-actions[bot]', type: 'Bot' }, repo = { full_name: 'o/r' }, head = 'abc'.padEnd(40, '0');
  const criteria = [{ id: 1, text: 'Given 2 and 3, When Add, Then 5', level: 'unit', test: 'adds two' }, { id: 2, text: 'Given a, When Clear, Then 0', level: 'unit', test: 'clears' }];
  const review = { user: bot, created_at: 't', updated_at: 't', body: comment({ verdict: 'ready', criteria, questions: [] }, 'abcdef123456') };
  const dir = sandbox('record-');
  writeFileSync(path.join(dir, 'unit.xml'), '<testsuites><testsuite><testcase name="adds two"/><testcase name="clears"><failure/></testcase></testsuite></testsuites>');
  const pr = { number: 5, additions: 3, deletions: 1, changed_files: 1, head: { sha: head, ref: 'agent/7-sum', repo }, base: { repo } };
  const io = { one: () => pr, all: (url) => url.includes('/files') ? [{ filename: 'src/sum.mjs' }] : [review], raw: () => '', send: () => { } };
  const args = { repo: 'o/r', number: 5, dir, tested: head, lock: 'success', note: 'locked at 41e9082', verifier: 'v'.padEnd(40, '0'), run: '7', attempt: 2, jobs: { tests: 'failure' } };
  const got = record(args, io), cases = [{ name: 'adds two', result: 'passed' }, { name: 'clears', result: 'failed' }];
  const want = await accept({ repo: 'o/r', number: 5, dir, tested: head, lock: 'locked at 41e9082', link: '', post: false }, io);
  assert.deepEqual([got.repository, got.pr, got.run, got.attempt, got.head_sha, got.tested_sha, got.reported_sha, got.verifier, got.lock, got.jobs], ['o/r', 5, '7', 2, head, head, head, 'v'.padEnd(40, '0'), 'test lock: pass - locked at 41e9082', { tests: 'failure' }]);
  assert.ok(!Number.isNaN(Date.parse(got.at)), got.at);
  assert.equal(got.acceptance, want.body);
  assert.deepEqual(got.cases, cases);
  const failed = record({ ...args, lock: 'failure' }, io);
  assert.equal(failed.acceptance, null);
  assert.deepEqual(failed.cases, cases);
  assert.equal(failed.lock, 'test lock: fail - locked at 41e9082');
  assert.equal(failed.reported_sha, null);
  const flow = readFileSync(path.join(REPO, '.github', 'workflows', 'lifecycle-gate.yml'), 'utf8'), steps = flow.split(/^  (?=[a-z]+:\n)/m).find((part) => part.startsWith('control:')).split('\n').map((line) => line.trim()).join('\n').split(/\n(?=- )/).slice(1), after = steps.findIndex((s) => s.includes('acceptance.mjs') && s.includes('--post'));
  assert.ok(after >= 0);
  assert.ok(steps.slice(after + 1).some((s) => s.includes('acceptance.mjs') && s.includes('--record') && /^(?:- )?if:.*always\(\)/m.test(s)), steps.join('\n'));
});
it('the gate record names the tested commit as its head when the pull request moved on', async () => {
  const { record } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/acceptance.mjs', import.meta.url));
  const repo = { full_name: 'o/r' }, tested = 'abc1234'.padEnd(40, '0');
  const pr = { number: 5, head: { sha: 'def5678'.padEnd(40, '0'), ref: 'agent/7-sum', repo }, base: { repo } };
  const got = record({ repo: 'o/r', number: 5, dir: sandbox('record-'), tested, lock: 'success' }, { one: () => pr, all: () => [], raw: () => '' });
  assert.deepEqual([got.head_sha, got.tested_sha, got.acceptance, got.reported_sha], [tested, tested, 'acceptance: a newer head exists; the run for it writes the report', null]);
});
it("the gate archive writes only the gate record under the run's path in the archive repository", async () => {
  const { archive } = await import(PUBLISH);
  const rec = { repository: 'o/r', run: '7', attempt: 2, lock: 'test lock: pass - x', acceptance: null, cases: [], jobs: { tests: 'failure' } };
  const { io, puts, ups } = lifecycleIo({ fresh: true });
  const done = await archive({ repo: 'o/r', run: 7, attempt: 2, stage: 'gate', at: '2026-11-20T23:59:00Z', gate: rec, isPrivate: false, to: LR }, io);
  assert.equal(done.ok, true, done.note);
  assert.deepEqual(puts.map((c) => c[0]), [`repos/${LR}/contents/runs/o/r/2026-11-20/7-2-gate.json`]);
  const got = decode(puts[0]);
  assert.deepEqual(Object.keys(got).sort(), KEYS);
  assert.deepEqual([got.gate, got.eval, ups.length], [rec, null, 0]);
  const flow = readFileSync(path.join(REPO, '.github', 'workflows', 'lifecycle-gate.yml'), 'utf8'), steps = flow.split(/^  (?=[a-z]+:\n)/m).find((part) => part.startsWith('control:')).split('\n').map((line) => line.trim()).join('\n').split(/\n(?=- )/).slice(1), after = steps.findIndex((s) => s.includes('acceptance.mjs') && s.includes('--post'));
  const make = steps.findIndex((s) => s.includes('actions/create-github-app-token@'));
  assert.ok(make >= 0 && after >= 0, steps.join('\n'));
  assert.match(steps[make], /^(?:- )?if:.*always\(\)/m);
  assert.match(steps[make], /^(?:- )?continue-on-error: true$/m);
  assert.match(steps[make], /owner: serio-ngo\b/);
  assert.match(steps[make], /repositories: lifecycle-runs\b/);
  const id = /^(?:- )?id: (\S+)/m.exec(steps[make])?.[1];
  assert.ok(id, steps[make]);
  assert.ok(steps.slice(make + 1).some((s) => s.includes(`steps.${id}.outputs.token`) && s.includes('publish.mjs') && s.includes('--gate') && /^(?:- )?if:.*always\(\)/m.test(s) && /^(?:- )?continue-on-error: true$/m.test(s)), steps.join('\n'));
});
it('every default io of a lifecycle script names helpers the script has', () => {
  for (const dir of [path.join(PLUGIN, 'scripts', 'lifecycle'), path.join(PLUGIN, 'scripts', 'lib')]) for (const file of readdirSync(dir).filter((f) => f.endsWith('.mjs'))) {
    const text = readFileSync(path.join(dir, file), 'utf8'), imported = new Set([...text.matchAll(/^import \{([^}]+)\} from/gm)].flatMap((m) => m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop())));
    for (const [, names] of text.matchAll(/\bio = \{ ([^}]+) \}/g)) for (const name of names.split(',').map((s) => s.trim())) assert.ok(imported.has(name) || new RegExp(`^(?:export )?(?:const|function) ${name}\\b`, 'm').test(text), `${file}: ${name}`);
  }
});

it("route names the improvement branch only from a code owner's newest note on an existing branch", async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { route } = await import(new URL('route.mjs', lifecycle));
  const { owners } = await import(new URL('../lib/lifecycle.mjs', lifecycle));
  const ada = { login: 'ada', type: 'User' }, eve = { login: 'eve', type: 'User' }, good = 'improve/audioblog-133';
  const note = (user, focus) => ({ user, body: `<!-- improve v1 focus=${focus} -->` });
  const pr = { number: 9, state: 'open', draft: true, head: { ref: 'agent/7-sum', sha: 'h1', repo: { full_name: 'o/r' } } };
  const lock = { user: ada, body: 'tests-ok', commit_id: 'h1', state: 'COMMENTED', submitted_at: '2026-01-02' };
  const events = [
    ['issues', { action: 'labeled', label: { name: 'spec-review' }, sender: ada, issue: { number: 7 } }],
    ['pull_request_review', { action: 'submitted', pull_request: pr, review: { user: ada, body: 'tests-ok', state: 'commented', commit_id: 'h1' } }],
    ['pull_request_review', { action: 'submitted', pull_request: pr, review: { user: ada, body: 'fix AC1', state: 'changes_requested', commit_id: 'h1' } }],
    ['workflow_run', { action: 'completed', workflow_run: { id: 5, run_attempt: 1, conclusion: 'failure', head_branch: 'agent/7-sum', head_sha: 'h1', head_repository: { full_name: 'o/r' }, html_url: 'u' } }]];
  const focus = (comments, branch = (b) => b === good) => events.map(([name, ev]) => {
    const r = route(name, ev, { repo: 'o/r', guarded: true, failures: () => [], own: owners('* @ada\n'), issue: () => ({ number: 7, title: 'Sum', body: 'AC1', assignees: [ada] }), comments: () => comments, reviews: () => [lock], pulls: () => [pr], openPulls: () => [pr], pull: () => pr, branch });
    return [r.stage ? 'started' : 'stopped', r.focus || ''];
  });
  assert.deepEqual(focus([note(ada, good)]), events.map(() => ['started', good]));
  const empty = events.map(() => ['started', '']);
  assert.deepEqual(focus([]), empty, 'no marker');
  assert.deepEqual(focus([note(eve, good)]), empty, 'non-owner');
  assert.deepEqual(focus([note(ada, 'improve/Bad_Name')], () => true), empty, 'bad name');
  assert.deepEqual(focus([note(ada, 'main')], () => true), empty, 'outside improve');
  assert.deepEqual(focus([note(ada, good)], () => false), empty, 'missing branch');
  assert.deepEqual(focus([note(ada, good), note(ada, 'improve/gone-1')]), empty, 'newest counts');
});
it('a spec-review label on the spec text the newest trusted review saw starts nothing and says why', async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { route } = await import(new URL('route.mjs', lifecycle));
  const { owners, specSha } = await import(new URL('../lib/lifecycle.mjs', lifecycle));
  const ada = { login: 'ada', type: 'User' }, issue = { number: 7, title: 'Sum', body: 'AC1', assignees: [ada] };
  const sha = specSha(issue), at = '2026-01-01T00:00:00Z';
  const stopped = { stop: `the spec text is unchanged since the last spec review (${sha}): edit the spec to review it again`, tell: 7 };
  for (const body of [`<!-- spec-review v1 sha=${sha} verdict=ready ac=1 -->`, `<!-- spec-review v1 sha=${sha} verdict=questions ac= -->`]) {
    const comments = [{ user: { login: 'github-actions[bot]', type: 'Bot' }, body, created_at: at, updated_at: at }];
    assert.deepEqual(route('issues', { action: 'labeled', label: { name: 'spec-review' }, sender: ada, issue: { number: 7 } }, { repo: 'o/r', guarded: true, failures: () => [], own: owners('* @ada\n'), issue: () => issue, comments: () => comments, reviews: () => [], pulls: () => [], openPulls: () => [], branch: () => true }), stopped);
  }
});
it('the archive records the instruction revision the agent ran', async () => {
  const { archive, outcome, transcriptFile } = await import(PUBLISH);
  const head = spawnSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  assert.equal(outcome(runRows).revision, head);
  const named = lifecycleIo(), plain = lifecycleIo();
  await archive({ ...runBase, transcript: transcriptFile(runRows), evaluation: { ...runBase.evaluation, revision: 'abc1234' } }, named.io);
  await archive({ ...runBase, transcript: transcriptFile(runRows) }, plain.io);
  assert.deepEqual([decode(named.puts[0]).revision, decode(plain.puts[0]).revision], ['abc1234', head]);
});
it('acceptance tells a module that failed to load apart from a failed assertion and still fails', async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { cases, report } = await import(new URL('acceptance.mjs', lifecycle));
  const { comment } = await import(new URL('publish.mjs', lifecycle));
  const criteria = [1, 2, 3, 4].map((id) => ({ id, text: `Given ${id}, When Add, Then 5`, level: 'unit', test: `case ${id}` }));
  const review = comment({ verdict: 'ready', criteria, questions: [] }, 'abcdef123456');
  const xml = `<testsuites><testsuite>
<testcase name="case 1"><failure message="Failed to load url ../src/x.astro">stack</failure></testcase>
<testcase name="case 2"><failure message="boom">Cannot find module '../src/y.mjs'</failure></testcase>
<testcase name="case 3"><error message="ERR_MODULE_NOT_FOUND"/></testcase>
<testcase name="case 4"><failure message="AssertionError: expected 5">AssertionError: expected 5</failure></testcase>
</testsuite></testsuites>`;
  const got = report({ review, tests: cases(xml), sha: 'abcdef123456' });
  assert.equal(got.ok, false, got.body);
  assert.match(got.body, /Acceptance: fail/);
  for (const [n, name, result] of [[1, 'case 1', 'load error'], [2, 'case 2', 'load error'], [3, 'case 3', 'load error'], [4, 'case 4', 'failed']]) assert.ok(got.body.split('\n').includes(`| AC${n} | ${name} | ${result} |`), got.body);
});
it('the acceptance report shows each e2e criterion\'s screenshot inline or names it without one', async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { cases, report } = await import(new URL('acceptance.mjs', lifecycle));
  const { comment } = await import(new URL('publish.mjs', lifecycle));
  const url = 'https://github.com/serio-ngo/lifecycle-runs/blob/main/proof/o/r/1-1/1.png?raw=true', img = (n) => `<img src="${url}" alt="AC${n}" width="240">`;
  const run = (levels, proof) => {
    const criteria = levels.map((level, i) => ({ id: i + 1, text: `Given ${i + 1}, When Add, Then 5`, level, test: `case ${i + 1}` }));
    const tests = cases(`<testsuites><testsuite>${criteria.map((c) => `<testcase name="${c.test}"/>`).join('')}</testsuite></testsuites>`);
    return report({ review: comment({ verdict: 'ready', criteria, questions: [] }, 'abcdef123456'), tests, sha: 'abcdef123456', proof });
  };
  const one = run(['unit', 'e2e'], { 'case 2': url }), two = run(['e2e', 'unit', 'e2e'], { 'case 1': url });
  assert.ok(one.body.split('\n').includes(`Visual proof: ${img(2)}`), one.body);
  assert.ok(two.body.split('\n').includes(`Visual proof: ${img(1)}, AC3: no image`), two.body);
  assert.equal(two.ok, run(['e2e', 'unit', 'e2e']).ok);
  const { host } = await import(new URL('acceptance.mjs', lifecycle)), dir = mkdtempSync(path.join(tmpdir(), 'proof-')), put = [];
  writeFileSync(path.join(dir, '1.png'), 'png');
  assert.deepEqual(host({ dir, repo: 'o/r', run: '1-1' }, { send: (m, p, b) => put.push([m, p, b.content]) }), [url, '', '', ''], 'each picked screenshot is committed to the archive and embedded from there');
  assert.deepEqual(put, [['PUT', 'repos/serio-ngo/lifecycle-runs/contents/proof/o/r/1-1/1.png', 'cG5n']]);
});
it('acceptance fails a criterion whose test passes with every production change of the pull request reverted', async () => {
  const { accept } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/acceptance.mjs', import.meta.url));
  const { comment } = await import(PUBLISH);
  const repo = sandbox('revert-'), log = path.join(sandbox('revert-log-'), 'log');
  const git = (...args) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
  const put = (file, text) => { mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); writeFileSync(path.join(repo, file), text); };
  git('init', '-q');
  for (const file of ['src/a.mjs', 'tests/a.test.mjs', 'README.md', 'package.json']) put(file, 'a1');
  git('add', '-A'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD').stdout.trim();
  for (const file of ['src/a.mjs', 'tests/a.test.mjs', 'README.md', 'package.json', 'src/new.mjs']) put(file, 'a2');
  git('add', '-A'); git('commit', '-qm', 'head');
  const unit = `printf '%s|%s\\n' "$(cat src/a.mjs)" "$(test -f src/new.mjs && echo new || echo none)" >> "$LOG"; mkdir -p junit; if test -f src/new.mjs; then echo '<testsuites><testsuite><testcase name="sum adds two numbers"/></testsuite></testsuites>' > junit/u.xml; else echo '<testsuites><testsuite><testcase name="sum adds two numbers"><failure/></testcase></testsuite></testsuites>' > junit/u.xml; fi`;
  spawnSync(process.execPath, [script('lifecycle/acceptance.mjs'), '--revert'], { cwd: repo, encoding: 'utf8', env: { ...process.env, BASE: base, UNIT: unit, E2E: '', LOG: log } });
  const lines = () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).sort() : [];
  assert.deepEqual(lines(), ['a1|new', 'a1|none', 'a2|none']);
  const root = path.join(repo, 'revert'), folders = existsSync(root) ? readdirSync(root).filter((d) => /^\d+$/.test(d)) : [];
  assert.equal(readFileSync(path.join(root, 'all', 'file'), 'utf8').trim(), 'src/a.mjs\nsrc/new.mjs');
  assert.ok(readFileSync(path.join(root, 'all', 'u.xml'), 'utf8').includes('<failure'));
  const listed = folders.map((d) => [readFileSync(path.join(root, d, 'file'), 'utf8').trim(), readFileSync(path.join(root, d, 'u.xml'), 'utf8').includes('<failure')]).sort();
  assert.deepEqual(listed, [['src/a.mjs', false], ['src/new.mjs', true]]);
  assert.equal(git('diff', '--quiet', 'HEAD').status, 0);
  assert.ok(existsSync(path.join(repo, 'src', 'new.mjs')));
  const bot = { login: 'github-actions[bot]', type: 'Bot' }, own = { full_name: 'o/r' };
  const criteria = [{ id: 1, text: 'Given 2 and 3, When Add, Then 5', level: 'unit', test: 'sum adds two numbers' }];
  const review = { user: bot, created_at: 't', updated_at: 't', body: comment({ verdict: 'ready', criteria, questions: [] }, 'abcdef123456') };
  const dir = sandbox('revert-head-');
  writeFileSync(path.join(dir, 'u.xml'), '<testsuites><testsuite><testcase name="sum adds two numbers"/></testsuite></testsuites>');
  const pr = { number: 9, additions: 1, deletions: 1, changed_files: 5, head: { sha: 'h'.padEnd(40, '0'), ref: 'agent/7-sum', repo: own }, base: { repo: own } };
  const files = ['src/a.mjs', 'src/new.mjs', 'tests/a.test.mjs', 'README.md', 'package.json'].map((filename) => ({ filename }));
  const io = { one: () => pr, all: (url) => url.includes('/files') ? files : [review], raw: () => '', send: () => { } };
  const got = await accept({ repo: 'o/r', number: 9, dir, tested: '', lock: '', link: '', post: false, revert: root }, io);
  assert.equal(got.ok, true, got.body);
  assert.ok(got.body.split('\n').includes('Changes no test needs: `src/a.mjs`'), got.body);
  assert.ok(!got.body.includes('src/new.mjs'), got.body);
  assert.ok(got.body.split('\n').includes('| AC1 | sum adds two numbers | passed |'), got.body);
  const pass = '<testsuites><testsuite><testcase name="sum adds two numbers"/></testsuite></testsuites>', line = 'Passes without the change: AC1';
  writeFileSync(path.join(root, 'all', 'u.xml'), pass);
  const again = await accept({ repo: 'o/r', number: 9, dir, tested: '', lock: '', link: '', post: false, revert: root }, io);
  assert.equal(again.ok, false, again.body);
  assert.ok(again.body.split('\n').includes(line), again.body);
  const before = git('rev-parse', 'HEAD').stdout.trim();
  put('tests/a.test.mjs', 'a3'); git('commit', '-qam', 'tests only');
  rmSync(root, { recursive: true, force: true });
  spawnSync(process.execPath, [script('lifecycle/acceptance.mjs'), '--revert'], { cwd: repo, encoding: 'utf8', env: { ...process.env, BASE: before, UNIT: unit, E2E: '', LOG: log } });
  assert.deepEqual([lines().length, existsSync(path.join(root, 'all'))], [3, false]);
  const only = (draft) => ({ ...io, one: () => ({ ...pr, draft }), all: (url) => url.includes('/files') ? [{ filename: 'tests/a.test.mjs' }] : [review] });
  for (const draft of [false, true]) {
    const run = await accept({ repo: 'o/r', number: 9, dir, tested: '', lock: '', link: '', post: false, revert: root }, only(draft));
    assert.equal(run.ok, false, run.body);
    assert.ok(run.body.split('\n').includes(line), run.body);
  }
  writeFileSync(path.join(dir, 'u.xml'), pass.replace('"/>', '"><failure/></testcase>'));
  const red = await accept({ repo: 'o/r', number: 9, dir, tested: '', lock: '', link: '', post: false, revert: root }, only(false));
  assert.ok(!red.body.includes('Passes without the change'), red.body);
});
it('acceptance fails added test cases without product code, without a criterion or beyond the criteria count and size', async () => {
  const { accept } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/acceptance.mjs', import.meta.url));
  const { comment } = await import(PUBLISH);
  const bot = { login: 'github-actions[bot]', type: 'Bot' }, own = { full_name: 'o/r' };
  const criteria = [{ id: 1, text: 'Given 2 and 3, When Add, Then 5', level: 'unit', test: 'adds' }, { id: 2, text: 'Given 5 and 3, When Sub, Then 2', level: 'unit', test: 'subtracts' }];
  const review = { user: bot, created_at: 't', updated_at: 't', body: comment({ verdict: 'ready', criteria, questions: [] }, 'abcdef123456') };
  const run = async (ref, ...files) => {
    const sent = [], pr = { number: 9, additions: 1, deletions: 0, changed_files: files.length, head: { sha: 'h'.padEnd(40, '0'), ref, repo: own }, base: { repo: own } };
    const io = { one: () => pr, all: (url) => url.includes('/files') ? files : [review], raw: () => '', send: (...a) => sent.push(a) };
    const got = await accept({ repo: 'o/r', number: 9, dir: sandbox('added-'), tested: '', lock: '', link: '', post: true }, io);
    return { ...got, lines: got.body.split('\n'), sent };
  };
  const test = (total, ...decl) => ({ filename: 'tests/a.test.mjs', additions: total, patch: [...decl, ...Array(total - decl.length).fill('+x();')].join('\n') });
  const src = { filename: 'src/a.mjs', additions: 1, patch: '+x();' };
  const adds = "+it('adds', () => {});", divides = "+it('divides', () => {});", subtracts = "+test('subtracts', () => {});";
  const got = await run('agent/7-sum', test(81, adds, divides));
  for (const line of ['Tests only: the pull request adds test cases and changes no production file', 'Test cases no criterion names: `divides`', 'More than 40 added test lines per criterion: 81 for 2']) assert.ok(got.lines.includes(line), got.body);
  assert.ok(!got.body.includes('More test cases than criteria'), got.body);
  assert.ok((await run('agent/7-sum', test(81, adds, divides, subtracts))).lines.includes('More test cases than criteria: 3 for 2'));
  const fine = await run('agent/7-sum', src, test(40, adds));
  assert.ok(!/Tests only|no criterion names|More test cases|More than 40/.test(fine.body), fine.body);
  const free = await run('fix/x', src, test(1, adds));
  assert.equal(free.ok, false);
  for (const line of ['acceptance: not a lifecycle pull request', 'Test cases no criterion names: `adds`', 'More test cases than criteria: 1 for 0', 'More than 40 added test lines per criterion: 1 for 0']) assert.ok(free.lines.includes(line), free.body);
  assert.deepEqual(free.sent, []);
  const plain = await run('fix/x', src);
  assert.equal(plain.ok, true);
  assert.ok(!/no criterion names|More test cases|More than 40/.test(plain.body), plain.body);
  const old = "-it('divides', () => {", file = (filename, patch, deletions = 0) => ({ filename, additions: patch.length - deletions, deletions, patch: patch.join('\n') });
  const rewrap = await run('agent/7-sum', src, file('tests/a.test.ts', [old, "+it('divides',", '+() => {'], 1));
  assert.ok(!/no criterion names|More test cases/.test(rewrap.body), rewrap.body);
  const moved = await run('agent/7-sum', src, file('tests/a.test.ts', [old], 1), file('tests/b.test.ts', [divides]));
  assert.ok(!moved.body.includes('no criterion names'), moved.body);
  const grown = await run('agent/7-sum', src, file('tests/a.test.ts', [...Array(100).fill('+x();'), ...Array(80).fill('-y();')], 80));
  assert.ok(!grown.body.includes('More than 40'), grown.body);
});
it('the spec review comment names fewer e2e criteria than the spec labels', async () => {
  const { comment } = await import(PUBLISH);
  const spec = (...criteria) => `### Summary\nx\n\n### Acceptance criteria\n${criteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}\n\n### Notes\n1. **E2E.** not a criterion`;
  const three = spec('**E2E.** Given a, When b, Then c', 'Given d, When e, Then f. Level: e2e', '**e2e:** Given g, When h, Then i', 'Given the e2e suite, When j, Then k. Level: unit');
  const wording = spec('Given the e2e suite, When a, Then b. Level: unit', 'Given an e2e run, When c, Then d. Level: unit');
  const crit = (level, i) => ({ id: i + 1, text: `Given ${i}, When Add, Then 5`, level, test: `case ${i}` });
  const body = (levels, s) => comment({ verdict: 'ready', criteria: levels.map(crit), questions: [] }, 'abcdef123456', '', s).split('\n');
  assert.ok(body(['e2e', 'e2e', 'unit'], three).includes('Levels: the spec names 3 e2e criteria; this review has 2.'));
  for (const [levels, s] of [[['e2e', 'e2e', 'e2e'], three], [['e2e', 'unit'], spec('Given a, When b, Then c. Level: unit')], [['e2e', 'unit'], wording]]) assert.deepEqual(body(levels, s).filter((l) => l.startsWith('Levels:')), []);
});
const RULE = "Backlog first: tell the user what each item above holds, then finish or reject it before new work. An item that waits only for a person does not block. Never change a branch, worktree or file that a running session uses.";
const git = (cwd, ...args) => { const run = spawnSync('git', args, { cwd, encoding: 'utf8' }); if (run.status !== 0) throw new Error(run.stderr); return run.stdout; };
const backlogRepo = () => {
  const dir = path.join(sandbox('backlog-'), 'repo'); mkdirSync(dir);
  git(dir, 'init', '-b', 'main'); git(dir, 'config', 'user.name', 't'); git(dir, 'config', 'user.email', 't@t');
  git(dir, 'remote', 'add', 'origin', 'https://example.com/o/r.git');
  writeFileSync(path.join(dir, 'a.txt'), 'a\n'); git(dir, 'add', '.'); git(dir, 'commit', '-m', 'a');
  return dir;
};
const runCard = (cwd) => spawnSync(process.execPath, [script('card.mjs')], { cwd, encoding: 'utf8' });
it('the card says the backlog is clear when nothing is open', async () => {
  const { card } = await import(new URL('../../plugins/serio-focus/scripts/card.mjs', import.meta.url));
  const run = runCard(backlogRepo());
  assert.equal(run.status, ALLOWED, run.stderr);
  assert.equal(run.stdout, `${card()}\nBacklog: clear\n`);
});
it('the card gives each local leftover one action', () => {
  const repo = backlogRepo(), wt = path.join(path.dirname(repo), 'wt-dir'), bare = path.join(path.dirname(repo), 'origin.git');
  git(repo, 'branch', 'merged-x'); assert(runCard(repo).stdout.includes('- merged-x: delete: merged')); git(path.dirname(repo), 'init', '--bare', '-q', bare); git(repo, 'remote', 'set-url', 'origin', bare);
  git(repo, 'checkout', '-b', 'own-change'); writeFileSync(path.join(repo, 'zażółć [c].txt'), 'c\n'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'c');
  git(repo, 'checkout', 'main'); git(repo, 'worktree', 'add', wt, '-b', 'in-worktree');
  writeFileSync(path.join(repo, 'a.txt'), 'changed\n'); git(repo, 'stash', 'push', '-m', 'wip-stash');
  git(repo, 'checkout', '-b', 'b'); writeFileSync(path.join(repo, 'u.txt'), 'u\n');
  const run = runCard(repo), lines = run.stdout.split('\n');
  const once = (name, action) => { const hits = lines.filter((line) => line.includes(name)); assert.equal(hits.length, 1, `${name}: ${run.stdout}`); assert(hits[0].includes(action), hits[0]); };
  once('- b: ', 'commit and push to b'); once('merged-x', 'Deleted merged branches: merged-x'); assert.equal(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/merged-x'], { cwd: repo }).status, 1); once('own-change', 'push and open a pull request');
  once('wt-dir', 'remove when no session uses it'); once('wip-stash', 'apply to its branch or drop');
  assert.equal(lines.filter((line) => line.includes('in-worktree')).length, 0, run.stdout);
  assert(run.stdout.endsWith(`${RULE}\n`), run.stdout);
});
it('the card never calls a branch merged when the default branch is unknown', () => {
  const repo = backlogRepo(); git(repo, 'branch', '-m', 'master');
  git(repo, 'checkout', '-b', 'topic'); writeFileSync(path.join(repo, 'c.txt'), 'c\n'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'c');
  const run = runCard(repo);
  assert(!run.stdout.includes('delete: merged'), run.stdout);
  git(repo, 'branch', '-m', 'master', 'trunk');
  assert(runCard(repo).stdout.includes('- default branch unknown: run git remote set-head origin --auto'));
});
it('the card checks the current branch first and never tells it to delete itself', () => {
  const repo = backlogRepo(); for (let i = 0; i < 11; i++) git(repo, 'branch', `old-${i}`);
  git(repo, 'checkout', '-b', 'fresh'); assert(!runCard(repo).stdout.includes('- fresh:'));
  writeFileSync(path.join(repo, 'c.txt'), 'c\n'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'c');
  assert(runCard(repo).stdout.includes('- fresh: push and open a pull request'));
});
it('the card lists a branch with unrelated history', () => {
  const repo = backlogRepo(); git(repo, 'checkout', '--orphan', 'lone'); git(repo, 'commit', '-m', 'lone'); git(repo, 'checkout', 'main');
  assert(runCard(repo).stdout.includes('- lone: push and open a pull request unless one is open'));
});
it('the card lists uncommitted work on a detached HEAD', () => {
  const repo = backlogRepo(); git(repo, 'checkout', '--detach'); writeFileSync(path.join(repo, 'u.txt'), 'u\n');
  assert(runCard(repo).stdout.includes('- HEAD: commit to a new branch and open a pull request'));
});
it('the card keeps a pushed branch that holds unmerged work', () => {
  const repo = backlogRepo(); git(repo, 'checkout', '-b', 'pushed'); writeFileSync(path.join(repo, 'c.txt'), 'c\n'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'c');
  git(repo, 'update-ref', 'refs/remotes/origin/pushed', 'HEAD'); git(repo, 'branch', '--set-upstream-to=origin/pushed'); git(repo, 'checkout', 'main');
  assert(runCard(repo).stdout.includes('- pushed: open a pull request unless one is open'));
});
it('setup preserves adopter configuration on repeat and doctor reports missing prerequisites', () => {
  const cli = path.join(REPO, 'tooling', 'cli', 'serio.mjs'), sha = 'a'.repeat(40), token = 'ghp_faketoken123';
  const adopter = sandbox('adopter-'), tools = sandbox('gh-'), log = path.join(tools, 'log'), gh = path.join(tools, 'gh.mjs');
  writeFileSync(gh, `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';\nconst [a, b, c] = process.argv.slice(2), made = ${JSON.stringify(log + '.labels')};\nappendFileSync(${JSON.stringify(log)}, [a, b, c].join(' ') + '\\n');\nconst had = existsSync(made) ? JSON.parse(readFileSync(made, 'utf8')) : [];\nif (a === 'label' && b === 'list') console.log(JSON.stringify(['needs-human', ...had].map((name) => ({ name }))));\nif (a === 'label' && b === 'create') writeFileSync(made, JSON.stringify([...had, c]));\n`);
  mkdirSync(path.join(adopter, '.github'));
  const owners = path.join(adopter, '.github', 'CODEOWNERS'), flow = path.join(adopter, '.github', 'workflows', 'serio-verify.yml');
  writeFileSync(owners, '* @other\n');
  const env = { ...process.env, SERIO_GH: gh, SERIO_RELEASE_SHA: sha, CLAUDE_CODE_EXECPATH: path.join(tools, 'no-claude') };
  const setup = () => spawnSync(process.execPath, [cli, 'setup', '--host', 'claude', '--adopter', adopter, '--owner', 'ada'], { encoding: 'utf8', env });
  const first = setup(), snapshot = walk(adopter).map((file) => [file, readFileSync(path.join(adopter, file), 'utf8')]);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(readFileSync(owners, 'utf8'), '* @other\n');
  assert.match(first.stdout, /^kept .*CODEOWNERS$/m);
  assert.match(first.stdout, /^created label spec-review$/m);
  assert.match(first.stdout, /^created label spec-ok$/m);
  assert.doesNotMatch(first.stdout, /created label needs-human/);
  assert.match(readFileSync(flow, 'utf8'), new RegExp(`@${sha}`));
  writeFileSync(log, '');
  const second = setup();
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(walk(adopter).map((file) => [file, readFileSync(path.join(adopter, file), 'utf8')]), snapshot);
  assert.doesNotMatch(readFileSync(log, 'utf8'), /label create/);
  const named = spawnSync(process.execPath, [cli, 'doctor', '--host', 'claude', '--adopter', adopter, '--owner', 'ada'], { encoding: 'utf8', env });
  assert.notEqual(named.status, 0);
  assert.match(named.stdout + named.stderr, /^NO CODEOWNERS names @ada — .+$/m);
  assert.equal(readFileSync(owners, 'utf8'), '* @other\n');
  const doctor = spawnSync(process.execPath, [cli, 'doctor', '--host', 'claude', '--adopter', sandbox('empty-')], { encoding: 'utf8', env: { ...env, GH_TOKEN: token } });
  assert.notEqual(doctor.status, 0);
  assert.match(doctor.stdout + doctor.stderr, /^NO .+ — .+$/m);
  assert.ok(!(doctor.stdout + doctor.stderr).includes(token));
});
it('an owner-authorized task reaches verification without another approval', async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { start, advance } = await import(new URL('solo.mjs', lifecycle));
  const { cases } = await import(new URL('acceptance.mjs', lifecycle));
  const sent = [], HEAD = 'b'.repeat(40), BASE = 'a'.repeat(40), RED = '1'.repeat(40), VER = '2'.repeat(40), issue = { number: 7, title: 'Sum', body: 'AC1 Given 2 and 3, When Add, Then 5', assignees: [], user: { login: 'ada', type: 'User' } };
  const one = (p) => (p === 'repos/o/r/issues/7' ? issue : p === 'repos/o/r/commits/HEAD' ? { sha: BASE } : undefined);
  const io = { one, all: () => [], raw: () => '* @ada\n', send: (method, p, body) => sent.push(body.body), push() {}, start() {} };
  const auth = await start({ repo: 'o/r', issue: 7, owner: 'ada' }, io);
  assert.match(sent[0], new RegExp(`<!-- solo v1 spec=\\S+ criteria=\\S+ base=${BASE} owner=ada -->`));
  const criteria = [{ ac: 'AC1', test: 'sum adds' }], trusted = { owner: 'ada', head: HEAD, app: 'serio-verify[bot]', verifier: VER, run: 41 };
  const events = (lock) => [{ stage: 'red', sha: RED }, { stage: 'locked', sha: lock }, { stage: 'reviewed', head: HEAD },
    { stage: 'verified', actor: 'ada', source: 'serio-verify[bot]', verifier: VER, run: 41, attempt: 1, tests: cases('<testsuite><testcase name="sum adds"/></testsuite>') }];
  const { records } = await advance(auth, criteria, events(RED), trusted);
  assert.deepEqual(records.map((r) => r.stage), ['spec', 'red', 'locked', 'reviewed', 'verified']);
  const verified = records.at(-1);
  assert.equal(verified.head_sha, HEAD);
  assert.equal(verified.verifier, VER);
  assert.deepEqual(verified.criteria, [{ ac: 'AC1', test: 'sum adds', result: 'passed' }]);
  assert.equal(sent.length, 1);
  assert.deepEqual((await advance(auth, criteria, events('3'.repeat(40)), trusted)).records.map((r) => r.stage), ['spec', 'red']);
});
it('the strict gate rejects untrusted evidence and confines publication to the task branch', async () => {
  const { gate, confine } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/solo.mjs', import.meta.url));
  const [HEAD, OLD, LOCK, VER, OTHER] = ['4', '5', '6', '7', '8'].map((c) => c.repeat(40));
  const auth = { repo: 'o/r', issue: 7, owner: 'ada', branch: 'agent/7-sum' }, criteria = [{ ac: 'AC1', test: 'sum adds' }];
  const trusted = { owner: 'ada', head: HEAD, lock: LOCK, app: 'serio-verify[bot]', verifier: VER, run: 41 };
  const good = { criteria, actor: 'ada', reviewed: HEAD, lock: LOCK, source: 'serio-verify[bot]', verifier: VER, run: 41, tests: [{ name: 'sum adds', result: 'passed' }] };
  const bad = { actor: { actor: 'eve' }, head: { reviewed: OLD }, lock: { lock: OTHER }, source: { source: 'github-actions[bot]' }, own: { verifier: OTHER }, missing: { tests: [] }, skipped: { tests: [{ name: 'sum adds', result: 'skipped' }] }, failed: { tests: [{ name: 'sum adds', result: 'failed' }] }, superseded: { run: 40 } };
  let calls = 0;
  const io = { send: () => calls++, push: () => calls++ };
  const ok = await gate(good, trusted, io);
  assert.deepEqual([ok.ok, ok.line], [true, 'verification: pass']);
  assert.deepEqual([ok.record.head_sha, ok.record.lock_sha, ok.record.verifier], [HEAD, LOCK, VER]);
  for (const [code, over] of Object.entries(bad)) {
    const got = await gate({ ...good, ...over }, trusted, io);
    assert.deepEqual([got.ok, got.line, got.record], [false, `verification: reject — ${code === 'own' ? 'source' : code}`, null], code);
  }
  assert.equal(calls, 0);
  const safe = confine(auth, { send: () => 'sent', push: () => 'pushed' });
  for (const [method, p] of [['POST', 'repos/o/r/pulls/9/reviews'], ['PUT', 'repos/o/r/pulls/9/merge'], ['POST', 'repos/o/r/issues/7/labels']]) assert.throws(() => safe.send(method, p, {}), new RegExp(`solo: publisher refused ${method} ${p}`));
  assert.throws(() => safe.push('main'), /solo: publisher refused push main/);
  assert.equal(safe.push('agent/7-sum'), 'pushed');
});
it('resume retains prior proof and starts the next incomplete stage once', async () => {
  const { start, resume } = await import(new URL('../../plugins/serio-focus/scripts/lifecycle/solo.mjs', import.meta.url));
  const bot = { login: 'github-actions[bot]', type: 'Bot' }, head = 'b'.repeat(40), SHA = 'c'.repeat(40);
  const pr = { number: 9, head: { sha: SHA, ref: 'agent/7-sum' } }, issue = { number: 7, title: 'Sum', body: 'AC1' };
  const comments = [], starts = [];
  const one = (p) => (/pulls/.test(p) ? pr : /commits/.test(p) ? { sha: head } : issue);
  const io = { one, all: () => comments, raw: () => '* @ada\n', send: (m, p, body) => comments.push({ user: bot, body: body.body }), start: (...a) => starts.push(a), push() {} };
  await start({ repo: 'o/r', issue: 7, owner: 'ada' }, io);
  for (const [stage, run] of [['red', 11], ['locked', 12]]) comments.push({ user: bot, body: `<!-- solo-proof stage=${stage} sha=${pr.head.sha} run=https://github.com/o/r/actions/runs/${run} -->` });
  const seeded = comments.length;
  await resume({ repo: 'o/r', number: 9 }, io);
  await resume({ repo: 'o/r', number: 9 }, io);
  const body = comments.slice(seeded).map((c) => c.body).join('\n');
  assert.deepEqual(starts[0].slice(0, 2), ['reviewed', pr.head.sha]);
  assert.match(body, /^Now: reviewed$/m);
  assert.match(body, /^Next: .+ — .+$/m);
  assert.match(body, /actions\/runs\/11/);
  assert.match(body, /actions\/runs\/12/);
  assert.equal(starts.length, 1);
  issue.body = 'AC1 edited';
  await assert.rejects(async () => resume({ repo: 'o/r', number: 9 }, io), /solo: intent changed/);
  assert.equal(starts.length, 1);
});
it('interactive approval gates remain intact and solo execution exposes only permitted evidence', async () => {
  const lifecycle = new URL('../../plugins/serio-focus/scripts/lifecycle/', import.meta.url);
  const { route } = await import(new URL('route.mjs', lifecycle));
  const { owners, specSha } = await import(new URL('../lib/lifecycle.mjs', lifecycle));
  const SHA = 'c'.repeat(40), ada = { login: 'ada', type: 'User' }, eve = { login: 'eve', type: 'User' }, bot = { login: 'github-actions[bot]', type: 'Bot' };
  const issue = { number: 7, title: 'Sum', body: 'AC1', assignees: [ada] };
  const ready = { user: bot, body: `<!-- spec-review v1 sha=${specSha(issue)} verdict=ready ac=1 -->` };
  const pr = { number: 9, state: 'open', draft: true, head: { ref: 'agent/7-sum', sha: SHA, repo: { full_name: 'o/r' } }, base: { repo: { full_name: 'o/r' } } };
  const lock = { user: ada, body: 'tests-ok', commit_id: SHA, state: 'COMMENTED', submitted_at: '2026-01-02' };
  const state = { repo: 'o/r', guarded: true, failures: () => [], own: owners('* @ada\n'), issue: () => issue, comments: () => [ready], reviews: () => [lock], pulls: () => [pr], openPulls: () => [pr], pull: () => pr };
  const specOk = (sender) => ({ action: 'labeled', label: { name: 'spec-ok' }, sender, issue: { number: 7 } });
  const testsOk = (who) => ({ action: 'submitted', pull_request: pr, review: { user: who, body: 'tests-ok', state: 'commented', commit_id: SHA } });
  assert.deepEqual([route('issues', specOk(eve), { ...state, comments: () => [{ ...ready, user: eve }] }).stage, route('pull_request_review', testsOk(eve), state).stage, route('issues', specOk(ada), state).stage, route('pull_request_review', testsOk(ada), state).stage], [undefined, undefined, 'write-tests', 'deliver']);
  const { launch, publicRecord } = await import(new URL('solo.mjs', lifecycle));
  const env = { HOME: '/home/ada', PATH: '/bin', GH_TOKEN: 'cred-gh', OWNER_PAT: 'cred-owner', APP_PEM: 'cred-app', VERIFIER_TOKEN: 'cred-verifier', ANTHROPIC_API_KEY: 'cred-api' }, task = { repo: 'o/r', issue: 7, stage: 'red' };
  const call = (role, e) => { const calls = []; launch(role, task, e, { spawn: (cmd, args, opts) => { calls.push({ cmd, args, env: opts.env }); return { status: 0 }; } }); return calls[0]; };
  for (const role of ['worker', 'test']) assert.ok(!/cred-/.test(JSON.stringify(call(role, env))), role);
  const { ANTHROPIC_API_KEY, ...keyless } = env;
  assert.deepEqual(call('worker', keyless), call('worker', env));
  assert.equal(call('worker', env).env.HOME, '/home/ada');
  const record = publicRecord({ repository: 'o/r', issue: 7, stage: 'verified', criteria: [{ ac: 'AC1', test: 't', result: 'passed', stack: 'x' }], transcript: 't', prompt: 'p', tool_output: 'o', token: 'ghp_secret' });
  const allowed = ['repository', 'issue', 'pr', 'spec_sha', 'base_sha', 'head_sha', 'lock_sha', 'stage', 'verifier', 'run', 'attempt', 'outcome', 'criteria'];
  assert.ok(Object.keys(record).every((k) => allowed.includes(k)));
  assert.deepEqual(record.criteria, [{ ac: 'AC1', test: 't', result: 'passed' }]);
  assert.equal(record.repository, 'o/r');
  assert.equal(record.issue, 7);
  assert.equal(record.stage, 'verified');
  assert.ok(!JSON.stringify(record).includes('ghp_secret'));
});

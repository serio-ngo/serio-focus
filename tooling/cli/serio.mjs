#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { owners } from '../../plugins/serio-focus/scripts/lib/lifecycle.mjs';
import { version } from '../../plugins/serio-focus/scripts/lib/runtime.mjs';
import { PLUGIN, REPO, codexRoles, markdown, readJsonFile, walk } from './generate.mjs';

const CONFIG_DIR = process.env.SERIO_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude');
const CODEX_AGENTS = path.join(process.env.CODEX_HOME || path.join(homedir(), '.codex'), 'agents');
const RULE_LISTS = ['deny', 'ask', 'allow'];
const TEXT = /\.(md|mjs|json|jsonc|ya?ml)$/;

const marketplace = readJsonFile(path.join(REPO, '.claude-plugin', 'marketplace.json'));
const PLUGIN_NAME = marketplace.plugins[0].name;

const fail = (message) => {
  console.error(`serio: ${message}`);
  process.exit(1);
};

const rows = [];
const row = (label, value) => rows.push([label, String(value)]);
const report = () => {
  const width = Math.max(...rows.map(([label]) => label.length));
  console.log(rows.map(([label, value]) => `  ${label.padEnd(width)}  ${value}`).join('\n'));
  rows.length = 0;
};

function parse(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { args._.push(arg); continue; }
    const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) { args[key] = true; continue; }
    args[key] = argv[++i];
  }
  return args;
}

const claudeBin = () => {
  const native = path.join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return process.env.CLAUDE_CODE_EXECPATH || (existsSync(native) ? native : 'claude');
};

const writeJson = (file, value) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

function merge(target, patch) {
  const merged = { ...target, ...patch };
  if (patch.permissions) {
    merged.permissions = { ...target.permissions, ...patch.permissions };
    for (const key of RULE_LISTS) {
      if (patch.permissions[key]) {
        merged.permissions[key] = [...new Set([...(target.permissions?.[key] ?? []), ...patch.permissions[key]])];
      }
    }
  }
  return merged;
}

function sync(args) {
  const target = path.resolve(args.target || path.join(CONFIG_DIR, 'settings.json'));
  const before = readJsonFile(target, {});
  const baseline = readJsonFile(path.join(REPO, '.claude', 'settings.json')).permissions;
  const after = merge(before, { permissions: baseline });
  if (!args.dryRun) writeJson(target, after);
  const counts = RULE_LISTS
    .map((key) => `${key}+=${(after.permissions?.[key] ?? []).filter((r) => !(before.permissions?.[key] ?? []).includes(r)).length}`)
    .concat(['deny', 'ask'].map((key) => `${key}-=0`));
  row('settings', `${target} ${counts.join(' ')}${args.dryRun ? ' DRY RUN' : ''}`);
  return after;
}

const registryKey = () => `${PLUGIN_NAME}@${marketplace.name}`;
const hostOf = (args) => {
  const host = args.host || 'claude';
  if (!['claude', 'codex'].includes(host)) fail('host must be claude or codex');
  return host;
};

function install(args = {}, remove = false) {
  const host = hostOf(args);
  const roles = host === 'codex' ? codexRoles() : [];
  const ownership = path.join(CODEX_AGENTS, '.serio-focus.json');
  if (roles.length && lstatSync(ownership, { throwIfNoEntry: false })?.isFile() === false) fail(`role collision: ${ownership}`);
  const digests = roles.length ? readJsonFile(ownership, {}) : {};
  if (!digests || typeof digests !== 'object' || Array.isArray(digests)) fail(`invalid role ownership: ${ownership}`);
  const digest = (text) => createHash('sha256').update(text).digest('hex');
  for (const role of roles) {
    const file = path.join(CODEX_AGENTS, role.file);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile()) fail(`role collision: ${file}`);
    const text = readFileSync(file, 'utf8');
    if (digests[role.file] ? digest(text) !== digests[role.file] : text !== role.text && text !== role.legacy) fail(`role collision: ${file}`);
  }
  const executable = host === 'claude' ? claudeBin() : 'codex';
  const commands = remove ? [[ 'plugin', host === 'claude' ? 'uninstall' : 'remove', registryKey() ]] : host === 'claude'
    ? [['plugin', 'marketplace', 'add', readJsonFile(path.join(PLUGIN, '.claude-plugin', 'plugin.json')).repository], ['plugin', 'install', registryKey(), '--scope', 'user']]
    : [['plugin', 'marketplace', 'add', REPO], ['plugin', 'add', registryKey(), '--json']];
  for (const command of commands) {
    const run = spawnSync(executable, command, { encoding: 'utf8' });
    if (run.error || run.status !== 0) fail(run.error?.message || run.stderr || run.stdout || 'plugin installation failed');
  }
  if (host === 'codex') {
    mkdirSync(CODEX_AGENTS, { recursive: true });
    for (const role of roles) {
      if (remove) rmSync(path.join(CODEX_AGENTS, role.file), { force: true });
      else writeFileSync(path.join(CODEX_AGENTS, role.file), role.text, 'utf8');
    }
    if (remove) rmSync(ownership, { force: true });
    else writeJson(ownership, Object.fromEntries(roles.map((role) => [role.file, digest(role.text)])));
  }
  row('plugin', host + (remove ? ' removed' : ' installed') + ' through native plugin commands');
}

const sources = () => walk(REPO)
    .filter((file) => TEXT.test(file) || file.endsWith('.svg'))
    .filter((file) => !/(?:^|\/)(?:\.git|\.claude|node_modules|audit|\.lifecycle)\//.test(file));

function upkeep(args = {}) {
  const pending = new Map(sources().map((file) => [file, readFileSync(path.join(REPO, file), 'utf8')]));
  const json = (file, value) => pending.set(file, `${JSON.stringify(value, null, 2)}\n`);
  const plugin = readJsonFile(path.join(REPO, 'plugins', 'serio-focus', '.claude-plugin', 'plugin.json'));
  json('package.json', { ...readJsonFile(path.join(REPO, 'package.json')), description: plugin.description });
  json('.claude-plugin/marketplace.json', { ...marketplace, description: plugin.description,
    plugins: marketplace.plugins.map((entry) => entry.name === plugin.name ? { ...entry, description: plugin.description } : entry) });
  json('plugins/serio-focus/.codex-plugin/plugin.json', {
    name: plugin.name, version: plugin.version, description: plugin.description, skills: './skills/', hooks: './hooks/hooks.json',
    interface: { displayName: plugin.displayName, developerName: plugin.author.name, category: 'Productivity' },
  });
  json('.agents/plugins/marketplace.json', {
    name: marketplace.name, interface: { displayName: 'Serio Focus' },
    plugins: marketplace.plugins.map((plugin) => ({ name: plugin.name,
      source: { source: 'local', path: plugin.source }, policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: 'Productivity' })),
  });
  let touched = 0;
  for (const [file, before] of pending) {
    if (!TEXT.test(file)) continue;
    const clean = before.replace(/\r\n/g, '\n');
    const after = file.endsWith('.md') ? markdown(clean) : `${clean.replace(/[ \t]+$/gm, '').replace(/\n+$/, '')}\n`;
    if (after !== before) touched += 1;
    pending.set(file, after);
  }
  row('formatted', `${touched} file(s)`);
  const changed = [...pending].filter(([file, text]) => !existsSync(path.join(REPO, file)) || readFileSync(path.join(REPO, file), 'utf8') !== text);
  if (args.check && changed.length) { report(); fail(`generated artefacts are stale: ${changed.map(([file]) => file).join(', ')}`); }
  const long = walk(path.join(REPO, 'plugins'), 'plugins').filter((file) => readFileSync(path.join(REPO, file), 'utf8').replace(/\r?\n$/, '').split('\n').length > 300);
  if (args.check && long.length) { report(); fail(`more than 300 lines: ${long.join(', ')}`); }
  for (const [file, text] of changed) {
    mkdirSync(path.dirname(path.join(REPO, file)), { recursive: true });
    writeFileSync(path.join(REPO, file), text, 'utf8');
  }
}

const held = (run) => { try { return JSON.parse(run.stdout || '').hookSpecificOutput?.permissionDecision === 'deny'; } catch { return false; } };
function doctor(args = {}) {
  const host = hostOf(args);
  const key = registryKey();
  const checks = [];
  const check = (question, ok, detail = '') => {
    checks.push(ok);
    console.log(`  ${ok ? 'yes' : 'NO '}  ${question}${detail ? ` — ${detail}` : ''}`);
    return ok;
  };

  if (host === 'claude') {
    const claude = claudeBin();
    const run = spawnSync(claude, ['plugin', 'list', '--json'], { encoding: 'utf8' });
    let installed = [];
    try { installed = JSON.parse(run.stdout); } catch { }
    check('native Claude installation is current and enabled', installed.some((plugin) => plugin.id === key && plugin.enabled && (plugin.folderVersion || plugin.version) === version()));
    check('plugin and marketplace pass strict validation', [PLUGIN, REPO].every((dir) => spawnSync(claude, ['plugin', 'validate', '--strict', dir]).status === 0));
  } else {
    const run = spawnSync('codex', ['plugin', 'list', '--marketplace', marketplace.name, '--json'], { encoding: 'utf8' });
    let installed = [];
    try { installed = JSON.parse(run.stdout).installed; } catch { }
    check('native Codex installation is current and enabled', installed.some((plugin) => plugin.pluginId === key && plugin.enabled && plugin.version === version()));
    check('Codex role agents are current', codexRoles().every((role) => existsSync(path.join(CODEX_AGENTS, role.file)) && readFileSync(path.join(CODEX_AGENTS, role.file), 'utf8') === role.text));
  }

  check('node resolves through the shell', spawnSync('node', ['--version'], { shell: true }).status === 0, 'hooks call bare node');

  const probe = mkdtempSync(path.join(tmpdir(), 'serio-doctor-'));
  const at = (dir, script, payload) => spawnSync(process.execPath, [path.join(dir, 'scripts', script)], {
    input: JSON.stringify(payload), encoding: 'utf8', env: { ...process.env, SERIO_OS_DIR: probe },
  });
  const session = () => `doctor-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const pre = (tool_name, tool_input) => ({ hook_event_name: 'PreToolUse', session_id: session(), cwd: probe, tool_name, tool_input });
  const spawn = (tool_input) => held(at(PLUGIN, 'guard.mjs', pre('Agent', tool_input)));

  check('a subagent call without model and effort is held', spawn({ prompt: 'p' }) && !spawn({ prompt: 'p', model: 'm', effort: 'low' }),
    'deterministic script probe; native hook trust and invocation are separate');
  check('the checkout card prints', at(PLUGIN, 'card.mjs', {}).stdout.trim().length > 0);

  rmSync(probe, { recursive: true, force: true });

  const failed = checks.filter((ok) => !ok).length;
  console.log(`  ${checks.length - failed} of ${checks.length} yes`);
  return { failed };
}

function released(text, version, date, note) {
  const lines = text.split('\n'), table = lines.findIndex((l) => l.startsWith('| Version |'));
  const last = table < 0 ? -1 : lines.findLastIndex((l) => /^\| \d/.test(l));
  const body = lines.slice(0, table < 0 ? lines.length : table), tail = last < 0 ? '' : lines.slice(last + 1).join('\n').trim();
  const at = body.indexOf('## Unreleased'), first = body.findIndex((l) => /^## /.test(l));
  const next = body.findIndex((l, i) => i > at && /^## /.test(l)), stop = at < 0 ? (first < 0 ? body.length : first) : next < 0 ? body.length : next;
  const fresh = at < 0 ? '' : body.slice(at + 1, stop).join('\n').trim();
  const older = body.slice(stop).join('\n').trim();
  const rows = lines.filter((l) => /^\| \d/.test(l));
  rows.unshift(`| ${version} | ${date} | ${note.replaceAll('|', '\\|')} |`);
  return ['# Changelog\n\n<!-- one row per version; `npm run release` updates -->\n\n## Unreleased\n\n',
    fresh ? `## ${version} (${date})\n\n${fresh}\n\n` : '', older ? `${older}\n\n` : '',
    `| Version | Date | Change |\n|---|---|---|\n${rows.join('\n')}\n`, tail ? `\n${tail}\n` : ''].join('');
}

function releasedSelfTest() {
  const top = '# Changelog\n\n<!-- one row per version; `npm run release` updates -->\n\n';
  const rows = '| Version | Date | Change |\n|---|---|---|\n| 2.1.0 | 2026-11-17 | old |\n';
  const one = released(`${top}## Unreleased\n\n- A change\n\n${rows}`, '2.1.1', '2026-12-08', 'n');
  assert.equal(one, `${top}## Unreleased\n\n## 2.1.1 (2026-12-08)\n\n- A change\n\n| Version | Date | Change |\n|---|---|---|\n| 2.1.1 | 2026-12-08 | n |\n| 2.1.0 | 2026-11-17 | old |\n`, 'the Unreleased notes become the version section');
  assert.equal(released(`${top}## Unreleased\n\n${rows}`, '2.1.1', '2026-12-08', 'n'), `${top}## Unreleased\n\n| Version | Date | Change |\n|---|---|---|\n| 2.1.1 | 2026-12-08 | n |\n| 2.1.0 | 2026-11-17 | old |\n`, 'an empty Unreleased adds only the row');
  assert.ok(released(one, '2.1.2', '2026-12-09', 'm').includes('## 2.1.1 (2026-12-08)\n\n- A change\n\n| Version'), 'a later release keeps a released section');
  const odd = released(`${top}## 2.0.0 (2026-10-01)\n\n- Kept\n\n${rows}\nFooter\n`, '2.1.1', '2026-12-08', 'n');
  assert.ok(odd.includes('## 2.0.0 (2026-10-01)\n\n- Kept\n') && odd.endsWith('\nFooter\n'), 'a file without Unreleased keeps its sections and footer');
  assert.ok(released(`${top}## Unreleased\n\n### Added\n\n- A\n\n- B\n\n${rows}`, '2.1.1', '2026-12-08', 'n').includes('## 2.1.1 (2026-12-08)\n\n### Added\n\n- A\n\n- B\n\n'), 'blank lines inside the notes stay');
  console.log('release self-test: pass');
}

function release(args) {
  if (args.selfTest) return releasedSelfTest();
  const BUMPS = {
    major: ([a]) => [a + 1, 0, 0],
    minor: ([a, b]) => [a, b + 1, 0],
    patch: ([a, b, c]) => [a, b, c + 1],
  };
  const [first, ...rest] = args._;
  const bump = BUMPS[first] ? first : 'patch';
  const note = (BUMPS[first] ? rest : args._).join(' ').trim()
    || (spawnSync('git', ['-C', REPO, 'log', '-1', '--format=%s'], { encoding: 'utf8' }).stdout || '').trim();
  if (!note) fail(`usage: npm run release [${Object.keys(BUMPS).join('|')}] "one-line note" — no note given and no commit to borrow one from`);
  if (spawnSync(process.execPath, ['--test'], { cwd: REPO, stdio: 'inherit' }).status !== 0) fail('the suite is red');

  const pluginPath = path.join(PLUGIN, '.claude-plugin', 'plugin.json');
  const plugin = readJsonFile(pluginPath);
  plugin.version = BUMPS[bump](plugin.version.split('.').map(Number)).join('.');
  writeJson(pluginPath, plugin);
  const pkgPath = path.join(REPO, 'package.json');
  const pkg = readJsonFile(pkgPath);
  pkg.version = plugin.version;
  writeJson(pkgPath, pkg);
  const changelog = path.join(REPO, 'CHANGELOG.md');
  writeFileSync(changelog, released(existsSync(changelog) ? readFileSync(changelog, 'utf8') : '', plugin.version, new Date().toISOString().slice(0, 10), note), 'utf8');
  upkeep();
  row('released', plugin.version);
  report();
}

function prove() {
  const suite = path.join('tooling', 'test', 'guard.test.mjs');
  const failing = (cwd) => {
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { cwd, encoding: 'utf8' });
    if (run.error || run.signal || (run.status !== 0 && !/failureType: 'testCodeFailure'/.test(run.stdout))) throw new Error('suite execution failed before behavioral proof');
    return { status: run.status, cases: [...new Set([...run.stdout.matchAll(/^\s*not ok \d+ - (.+)$/gm)].map((hit) => hit[1]))] };
  };
  const box = mkdtempSync(path.join(tmpdir(), 'serio-prove-'));
  let head;
  let tree;
  try {
    if (spawnSync('git', ['-C', REPO, 'archive', '--format=tar', '-o', path.join(box, 'head.tar'), 'HEAD']).status !== 0) throw new Error('cannot archive HEAD');
    if (spawnSync('tar', ['-xf', 'head.tar'], { cwd: box }).status !== 0) throw new Error('cannot unpack HEAD');
    copyFileSync(path.join(REPO, suite), path.join(box, suite));
    head = failing(box);
    tree = failing(REPO);
  } finally { rmSync(box, { recursive: true, force: true }); }
  row('fails on HEAD', head.cases.join(' · ') || 'nothing — no case proves the change');
  row('fails on tree', tree.cases.join(' · ') || 'nothing');
  report();
  if (head.status === 0 || !head.cases.length || tree.status !== 0 || tree.cases.length) process.exitCode = 1;
}

const OWNER_FILES = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];
const LABELS = ['spec-review', 'spec-ok', 'needs-human'];
const adopterSha = () => {
  const sha = process.env.SERIO_RELEASE_SHA || spawnSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) fail(`release sha must be 40 hex characters: ${sha}`);
  return sha;
};
const adopterOwner = (owner) => {
  if (typeof owner === 'string' && !/^[A-Za-z0-9-]+$/.test(owner)) fail(`invalid owner: ${owner}`);
  return owner;
};
const gh = (dir, argv) => spawnSync(...(process.env.SERIO_GH ? [process.execPath, [process.env.SERIO_GH, ...argv]] : ['gh', argv]), { cwd: dir, encoding: 'utf8' });
const adopterFiles = (owner, sha) => ({
  '.github/ISSUE_TEMPLATE/spec.yml': 'name: Spec\ndescription: A task with acceptance criteria\nlabels: [spec-review]\nbody:\n  - type: textarea\n    id: criteria\n    attributes:\n      label: Acceptance criteria\n      description: "AC1 Given ..., When ..., Then ..."\n    validations:\n      required: true\n',
  '.github/CODEOWNERS': `* @${owner}\n`,
  '.github/workflows/serio-verify.yml': `name: serio-verify\n\non:\n  pull_request:\n\npermissions:\n  contents: read\n  issues: read\n  pull-requests: write\n  packages: read\n\njobs:\n  gate:\n    uses: serio-ngo/serio-focus/.github/workflows/lifecycle-gate.yml@${sha}\n    with:\n      focus_ref: ${sha}\n`,
});
const adopterLabels = (dir) => {
  const argv = ['label', 'list', '--json', 'name'];
  const run = gh(dir, [...argv, '--limit', '1000']);
  try { return JSON.parse(run.stdout).map((label) => label.name.toLowerCase()); } catch { return []; }
};

function adopterSetup(args) {
  if (typeof args.owner !== 'string') fail('usage: setup --adopter <dir> --owner <login>');
  adopterOwner(args.owner);
  const dir = path.resolve(args.adopter);
  for (const [file, text] of Object.entries(adopterFiles(args.owner, adopterSha()))) {
    const target = path.join(dir, file);
    const held = file === '.github/CODEOWNERS' ? OWNER_FILES.map((f) => path.join(dir, f)).find(existsSync) : undefined;
    if (held || existsSync(target)) { console.log(`kept ${held || target}`); continue; }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text, 'utf8');
    console.log(`wrote ${target}`);
  }
  const have = adopterLabels(dir);
  for (const name of LABELS.filter((label) => !have.includes(label))) {
    const argv = ['label', 'create', name];
    const run = gh(dir, argv);
    if (run.error || run.status !== 0) fail(`cannot create label ${name}`);
    console.log(`created label ${name}`);
  }
}

function adopterDoctor(args) {
  const dir = path.resolve(args.adopter);
  const read = (file) => existsSync(path.join(dir, file)) ? readFileSync(path.join(dir, file), 'utf8') : '';
  const text = read(OWNER_FILES.find((f) => existsSync(path.join(dir, f))) || '.github/CODEOWNERS');
  const owner = adopterOwner(args.owner) ?? text.match(/@([A-Za-z0-9-]+)/)?.[1];
  const sha = adopterSha();
  const have = adopterLabels(dir);
  const checks = [
    ['spec.yml present', existsSync(path.join(dir, '.github/ISSUE_TEMPLATE/spec.yml')), 'run setup --adopter <dir> --owner <login>'],
    [`CODEOWNERS names @${owner || '<owner>'}`, !!owner && owners(text).has(owner.toLowerCase()), 'edit .github/CODEOWNERS or pass --owner'],
    [`serio-verify.yml pinned to ${sha}`, read('.github/workflows/serio-verify.yml').includes(`@${sha}`) && read('.github/workflows/serio-verify.yml').includes(`focus_ref: ${sha}`), 'run setup or repin the workflow'],
    ...LABELS.map((name) => [`label ${name} exists`, have.includes(name), `gh label create ${name}`]),
  ];
  for (const [question, ok, next] of checks) console.log(ok ? `yes ${question}` : `NO ${question} — ${next}`);
  return { failed: checks.filter(([, ok]) => !ok).length };
}

function setup(args) {
  if (args.adopter) return adopterSetup(args);
  install(args);
  report();
  console.log('Installed. Review and trust the hooks in the native host, then start a fresh session.');
}

const args = parse(process.argv.slice(2));
const command = args._.shift() || 'setup';
if (!['sync', 'install', 'uninstall', 'upkeep', 'doctor', 'release', 'setup', 'prove'].includes(command)) fail(`unknown command: ${command}`);

if (command === 'setup') await setup(args);
else if (command === 'sync') { sync(args); report(); }
else if (command === 'install') { install(args); report(); }
else if (command === 'uninstall') { install(args, true); report(); }
else if (command === 'upkeep') {
  upkeep(args);
  report();
}
else if (command === 'doctor') process.exit((args.adopter ? adopterDoctor(args) : doctor(args)).failed ? 1 : 0);
else if (command === 'release') release(args);
else if (command === 'prove') prove();

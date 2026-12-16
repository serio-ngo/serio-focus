#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EFFORT } from '../lib/lifecycle.mjs';

const WRITE = 'Read,Glob,Grep,Edit,Write,Agent,Skill,Bash';
const NOTE = 'End your last message with one line that starts with Note: and holds at most 2 sentences and 280 characters in plain words: what this step did, and the one thing the person must know.';
const READ = 'Read,Glob,Grep';
const schema = () => JSON.stringify(JSON.parse(readFileSync(new URL('../lib/spec-review.schema.json', import.meta.url), 'utf8')));

export function build({ stage, issue, pr, turns, model }) {
  const prompts = {
    'spec-review': `/serio-focus:spec-review ${issue}`,
    'write-tests': `/serio-focus:write-tests ${issue}`,
    deliver: pr ? `/serio-focus:deliver task issue #${issue} on pull request #${pr}` : `/serio-focus:deliver task issue #${issue} on a new branch`,
    'pr-loop': `/serio-focus:pr-loop ${pr}`,
  };
  if (!Object.hasOwn(prompts, stage)) throw new Error(`unknown stage: ${stage}`);
  const review = stage === 'spec-review';
  const extra = review ? `--tools "${READ}" --json-schema '${schema()}'` : `--append-system-prompt "${NOTE}"`;
  return { prompt: prompts[stage], args: `--max-turns ${turns} --model ${model} --effort ${EFFORT[stage]} --allowedTools "${review ? READ : WRITE}" ${extra}` };
}

function selfTest() {
  const base = { issue: 7, pr: 9, turns: 30, model: 'm1' };
  const run = (stage) => build({ ...base, stage });
  const wt = run('write-tests');
  assert.equal(wt.prompt, '/serio-focus:write-tests 7');
  assert.equal(wt.args, `--max-turns 30 --model m1 --effort high --allowedTools "${WRITE}" --append-system-prompt "${NOTE}"`);
  const sr = run('spec-review');
  assert.equal(sr.prompt, '/serio-focus:spec-review 7');
  assert.ok(sr.args.includes('--allowedTools "Read,Glob,Grep"') && sr.args.includes('--tools "Read,Glob,Grep"'));
  const json = /--json-schema '(.*)'$/.exec(sr.args)[1];
  assert.deepEqual(JSON.parse(json), JSON.parse(readFileSync(new URL('../lib/spec-review.schema.json', import.meta.url), 'utf8')));
  assert.equal(run('deliver').prompt, '/serio-focus:deliver task issue #7 on pull request #9'); assert.equal(build({ ...base, pr: '', stage: 'deliver' }).prompt, '/serio-focus:deliver task issue #7 on a new branch', 'a checks-only task starts deliver without a pull request');
  assert.equal(run('pr-loop').prompt, '/serio-focus:pr-loop 9');
  assert.throws(() => run('nope'), /unknown stage/);
  const dir = mkdtempSync(join(tmpdir(), 'args-')), out = join(dir, 'out'), env = join(dir, 'env');
  writeFileSync(out, ''); writeFileSync(env, '');
  spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, STAGE: 'write-tests', ISSUE: '7', TURNS: '30', MODEL: 'm1', GITHUB_OUTPUT: out, GITHUB_ENV: env, RUNNER_TEMP: dir } });
  assert.ok(readFileSync(out, 'utf8').startsWith('prompt=/serio-focus:write-tests 7\n'), 'main writes the prompt');
  assert.equal(readFileSync(env, 'utf8'), `CLAUDE_ENV_FILE=${dir}/serio-shell.sh\n`, 'main points CLAUDE_ENV_FILE at the shell file');
  assert.equal(readFileSync(`${dir}/serio-shell.sh`, 'utf8'), 'unset CLAUDECODE\n', 'the shell file unsets the agent marker');
  rmSync(dir, { recursive: true, force: true });
  console.log('args self-test: 11 checks passed');
}

function main() {
  const { STAGE, ISSUE, PR, TURNS, MODEL } = process.env;
  const { prompt, args } = build({ stage: STAGE, issue: ISSUE, pr: PR, turns: TURNS, model: MODEL });
  appendFileSync(process.env.GITHUB_OUTPUT, `prompt=${prompt}\nargs=${args}\n`);
  const shell = `${process.env.RUNNER_TEMP}/serio-shell.sh`;
  writeFileSync(shell, 'unset CLAUDECODE\n');
  appendFileSync(process.env.GITHUB_ENV, `CLAUDE_ENV_FILE=${shell}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { (process.argv.includes('--self-test') ? selfTest : main)(); } catch (e) { console.error(e.message); process.exit(1); }
}

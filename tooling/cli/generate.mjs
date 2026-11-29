import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PLUGIN = path.join(REPO, 'plugins', 'serio-focus');

export const read = (...parts) => readFileSync(path.join(REPO, ...parts), 'utf8');
export const readJsonFile = (file, fallback) => {
  if (!existsSync(file)) {
    if (fallback !== undefined) return fallback;
    throw new Error(`cannot read ${file}`);
  }
  try {
    const text = readFileSync(file, 'utf8');
    return text.trim() === '' ? fallback ?? {} : JSON.parse(text);
  } catch (error) {
    throw new Error(`failed to parse ${file} as valid JSON: ${error.message}`);
  }
};

export const walk = (dir, base = '') => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [])
  .flatMap((entry) => {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    return entry.isDirectory() ? walk(path.join(dir, entry.name), rel) : [rel];
  });

const HEADING = /^#{1,6}\s/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const FENCE = /^\s*(?:```|~~~)/;

export function markdown(text) {
  const lines = text.split('\n');
  const out = [];
  let fence = false;
  let frontmatter = lines[0] === '---';

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (frontmatter || fence || FENCE.test(line)) {
      if (frontmatter) { if (i > 0 && line === '---') frontmatter = false; }
      else if (FENCE.test(line)) fence = !fence;
      out.push(line);
      continue;
    }
    const previous = out.at(-1) ?? '';
    const next = lines[i + 1];
    if (!line.trim() && out.length && !previous.trim()) continue;
    const heading = HEADING.test(line);
    const list = LIST_ITEM.test(line);
    if (previous.trim() && (heading || (list && !LIST_ITEM.test(previous) && !/^\s+\S/.test(previous)))) out.push('');
    out.push(line.trim() ? line : '');
    if ((heading && next !== undefined && next.trim())
      || (list && !(next !== undefined && (LIST_ITEM.test(next) || /^\s+\S/.test(next) || !next.trim())))) out.push('');
  }
  return `${out.join('\n').replace(/\n+$/, '')}\n`;
}

const documents = (root, folder, pattern) => {
  const dir = path.join(root, 'plugins', 'serio-focus', folder);
  return walk(dir).filter((file) => pattern.test(file)).map((file) => {
    const [, head = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n')) || [];
    const field = (key) => (new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(head) || [])[1] || '';
    return { dir: path.dirname(file), name: field('name'), description: field('description'), tools: field('tools'), manual: field('disable-model-invocation') === 'true', body: body.trim() };
  }).sort((a, b) => (a.name < b.name ? -1 : 1));
};

export const skills = (root = REPO) => documents(root, 'skills', /(?:^|\/)SKILL\.md$/);
export const agents = (root = REPO) => documents(root, 'agents', /\.md$/);

export const codexRoles = (root = REPO) => agents(root).map((agent) => {
  const head = `name = "serio-${agent.name}"\ndescription = ${JSON.stringify(agent.description)}\n`;
  const body = `developer_instructions = '''\n${agent.body}\n'''\n`;
  return { file: `serio-${agent.name}.toml`, text: head + body,
    legacy: head + (/\b(?:Edit|Write)\b/.test(agent.tools) ? '' : 'sandbox_mode = "read-only"\n') + body };
});

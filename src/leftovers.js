// Takes out what Solo wrote for AI agents up to version 0.6.0: a text, hooks in their settings, and copies of rules.
// It touches nothing but Solo's own part, and no file that is in the repository.
import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { askGit } from './git.js';

const TEXTS = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'];
const SETTINGS = [
  '.claude/settings.local.json',
  '.codex/hooks.json',
  '.gemini/settings.json',
  '.github/hooks/solo.json',
  '.cursor/hooks.json',
];

const TEXT = /<!-- solo:start, written by "solo agents"[\s\S]*?<!-- solo:end -->/;
const LEFT_OUT = /# solo agents:start\n([\s\S]*?)# solo agents:end\n/;

/** @typedef {{ command?: string, args?: string[], hooks?: Handler[] }} Handler */

/** Whether a file is there, and not in the repository. @param {string} file */
const isLocal = (file) => existsSync(file) && askGit('ls-files', '--', `:(literal)${file}`) === '';

/** Deletes a file, and the folders that are empty without it. @param {string} file */
function remove(file) {
  rmSync(file);

  for (let folder = dirname(file); folder !== '.' && readdirSync(folder).length === 0; folder = dirname(folder)) {
    rmdirSync(folder);
  }
}

/** @param {string} file */
function cleanText(file) {
  const before = readFileSync(file, 'utf8');

  if (!TEXT.test(before)) {
    return;
  }

  const rest = before.replace(TEXT, '').trim();

  if (rest === '') {
    remove(file);
  } else {
    writeFileSync(file, `${rest}\n`);
  }
}

/** @param {Handler} handler */
const isOurs = ({ command = '', args = [] }) =>
  /require\.resolve\('(?:@tedem\/solo\/guard|\.\/bin\/guard\.js)'/.test(command) ||
  (Array.isArray(args) && args.some((arg) => /(?:@tedem\/solo|\})\/bin\/guard\.js$/.test(arg)));

/** The entries of an event without Solo's. @param {Handler[]} entries @returns {Handler[]} */
const withoutOurs = (entries) =>
  entries.flatMap((entry) => {
    if (isOurs(entry)) {
      return [];
    }

    if (!Array.isArray(entry.hooks) || !entry.hooks.some(isOurs)) {
      return [entry];
    }

    const hooks = entry.hooks.filter((handler) => !isOurs(handler));

    return hooks.length > 0 ? [{ ...entry, hooks }] : [];
  });

/** @param {string} file */
function cleanSettings(file) {
  /** @type {Record<string, any>} */
  let settings;

  try {
    settings = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // Solo wrote valid JSON, so this isn't all its own.
    return;
  }

  const before = Object.entries(settings?.hooks ?? {});
  const after = before.map(([event, entries]) => [event, Array.isArray(entries) ? withoutOurs(entries) : entries]);

  if (JSON.stringify(after) === JSON.stringify(before)) {
    return;
  }

  const hooks = Object.fromEntries(
    after.filter(([, entries], index) => entries.length !== 0 || !before[index][1].length),
  );
  const { hooks: _, ...others } = settings;
  const rest = { ...others, ...(Object.keys(hooks).length > 0 ? { hooks } : {}) };

  // The version is the one of the form, which Solo wrote too.
  if (Object.keys(rest).every((key) => key === 'version')) {
    remove(file);
  } else {
    writeFileSync(file, `${JSON.stringify(rest, null, 2)}\n`);
  }
}

/** Takes it all out. Where there is nothing, nothing happens. */
export function removeLeftovers() {
  const path = askGit('rev-parse', '--git-path', 'info/exclude');
  const exclude = path && existsSync(path) ? readFileSync(path, 'utf8') : '';
  const [block = '', listed = ''] = LEFT_OUT.exec(exclude) ?? [];
  // The list also names the files a project chose itself.
  const named = listed.split('\n').flatMap((line) => (line.startsWith('/') ? line.slice(1) : []));

  new Set([...TEXTS, ...named.filter((file) => !SETTINGS.includes(file))]).forEach((file) => {
    if (isLocal(file)) {
      cleanText(file);
    }
  });
  SETTINGS.filter(isLocal).forEach(cleanSettings);
  rmSync('node_modules/.cache/solo', { recursive: true, force: true });

  if (block) {
    writeFileSync(
      path,
      exclude.replace(block, () => ''),
    );
  }
}

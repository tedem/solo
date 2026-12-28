// The settings that have AI agents ask `bin/guard.js` before each command. Each agent has a file, a form, and names of
// its own for this.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { foundConfig } from './config.js';
import { askGit } from './git.js';
import { isGuarded } from './guard.js';

/**
 * @typedef {'before' | 'after' | 'turn' | 'summary'} Moment Before a command, after a tool showed something, when the
 *   person sends a message, and when the conversation is about to be summarized.
 * @typedef {{ event: string, matcher?: string }} Hook
 * @typedef {{ command?: string, args?: string[], hooks?: Handler[] }} Handler
 *
 * @typedef {object} Agent
 * @property {string} reads The file it reads the text from.
 * @property {string} file Its settings.
 * @property {boolean} [flat] Whether an event lists its commands, without groups.
 * @property {Partial<Record<Moment, Hook>>} hooks
 */

/** @type {Record<string, Agent>} */
const AGENTS = {
  // Its transcript says what it read, so one hook is enough.
  claude: {
    reads: 'CLAUDE.md',
    file: '.claude/settings.local.json',
    hooks: { before: { event: 'PreToolUse', matcher: 'Bash' } },
  },
  codex: {
    reads: 'AGENTS.md',
    file: '.codex/hooks.json',
    hooks: {
      before: { event: 'PreToolUse', matcher: 'Bash' },
      after: { event: 'PostToolUse', matcher: 'Bash' },
      turn: { event: 'UserPromptSubmit' },
      summary: { event: 'PreCompact' },
    },
  },
  gemini: {
    reads: 'GEMINI.md',
    file: '.gemini/settings.json',
    hooks: {
      before: { event: 'BeforeTool', matcher: 'run_shell_command' },
      after: { event: 'AfterTool', matcher: 'run_shell_command|read_file|read_many_files' },
      turn: { event: 'BeforeAgent' },
      summary: { event: 'PreCompress' },
    },
  },
  copilot: {
    reads: 'AGENTS.md',
    file: '.github/hooks/solo.json',
    flat: true,
    hooks: {
      before: { event: 'PreToolUse', matcher: 'Bash' },
      after: { event: 'PostToolUse' },
      turn: { event: 'UserPromptSubmit' },
      summary: { event: 'PreCompact' },
    },
  },
  cursor: {
    reads: 'AGENTS.md',
    file: '.cursor/hooks.json',
    flat: true,
    hooks: {
      before: { event: 'preToolUse', matcher: 'Shell' },
      after: { event: 'postToolUse', matcher: 'Shell|Read' },
      turn: { event: 'beforeSubmitPrompt' },
      summary: { event: 'preCompact' },
    },
  },
};

/**
 * The names of the agents the project uses: all of them, unless it says which.
 *
 * @param {import('../types/index.js').SoloConfig} config
 */
function inUse({ agents }) {
  const names = Object.keys(AGENTS);
  const use = typeof agents === 'object' ? agents.use : undefined;

  if (use === undefined || use === 'all') {
    return names;
  }

  const unknown = Array.isArray(use) ? use.find((name) => !names.includes(name)) : use;

  if (unknown !== undefined || use.length === 0) {
    throw new Error(`agents.use in ${foundConfig()} takes 'all', or a list with one or more of: ${names.join(', ')}`);
  }

  return use;
}

/** The files the agents in use read. @param {import('../types/index.js').SoloConfig} config */
export const readByAgents = (config) => new Set(inUse(config).map((name) => AGENTS[name].reads));

/** Solo's own repository has no installed copy to run. */
function guardModule() {
  try {
    if (JSON.parse(readFileSync('package.json', 'utf8')).name === '@tedem/solo') {
      return './bin/guard.js';
    }
  } catch {
    // Not a package, so not Solo.
  }

  return '@tedem/solo/guard';
}

/**
 * The command an agent runs. It reads the same in `sh`, PowerShell, and `cmd`, works from a folder inside the project,
 * and stops nothing when Solo isn't installed: Some agents refuse every command when theirs fails.
 *
 * @param {string} agent @param {string} moment
 */
const commandFor = (agent, moment) =>
  `node -e "Promise.resolve().then(()=>import(require('url').pathToFileURL(require.resolve('${guardModule()}',{paths:[process.env.CLAUDE_PROJECT_DIR||'.']})))).catch(()=>{})" ${agent} ${moment}`;

/** Whether Solo wrote it, now or in an earlier version. @param {Handler} handler */
const isOurs = ({ command = '', args = [] }) =>
  /require\.resolve\('(?:@tedem\/solo\/guard|\.\/bin\/guard\.js)'/.test(command) ||
  (Array.isArray(args) && args.some((arg) => /(?:@tedem\/solo|\})\/bin\/guard\.js$/.test(arg)));

/** The entries of an event without Solo's. @param {Handler[]} entries */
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

/** @param {Record<string, any>} settings */
function takenOut(settings) {
  const { hooks: before = {}, ...rest } = settings;
  const hooks = Object.fromEntries(
    Object.entries(before)
      .map(([event, entries]) => [event, Array.isArray(entries) ? withoutOurs(entries) : entries, entries])
      .filter(([, after, entries]) => after.length !== 0 || entries.length === 0)
      .map(([event, after]) => [event, after]),
  );

  return { ...rest, ...(Object.keys(hooks).length > 0 ? { hooks } : {}) };
}

/** @param {Record<string, any>} settings @param {string} name @param {Agent} agent */
function added(settings, name, { flat, hooks }) {
  const all = { ...settings.hooks };

  for (const [moment, { event, matcher }] of Object.entries(hooks)) {
    const handler = { type: 'command', command: commandFor(name, moment) };
    const match = matcher === undefined ? {} : { matcher };
    all[event] = [...(all[event] ?? []), flat ? { ...match, ...handler } : { ...match, hooks: [handler] }];
  }

  return { ...(flat ? { version: 1 } : {}), ...settings, hooks: all };
}

/** Whether nothing but the version of the form is left. @param {Record<string, any>} settings */
const isEmpty = (settings) => Object.keys(settings).every((key) => key === 'version');

/**
 * Adds the guard to the settings of one agent, or takes it out. The rest of the file stays.
 *
 * @param {string} name @param {Agent} agent @param {boolean} on
 * @returns {{ file: string, done: string, own: boolean } | undefined} Nothing when there is nothing to say. `own` says
 *   whether the file is for this computer only.
 */
function writeOne(name, agent, on) {
  const { file } = agent;
  const before = existsSync(file) ? readFileSync(file, 'utf8') : '';

  if (!on && !before.includes('guard')) {
    return undefined;
  }

  if (name !== 'claude' && askGit('ls-files', '--', `:(literal)${file}`) !== '') {
    return { file, done: 'in the repository, left as it is', own: false };
  }

  /** @type {Record<string, any>} */
  let settings;

  try {
    settings = before.trim() ? JSON.parse(before) : {};
  } catch {
    return { file, done: 'not valid JSON, left as it is', own: name === 'claude' };
  }

  const theirs = takenOut(settings);
  const after = on ? added(theirs, name, agent) : theirs;
  const own = on && (name === 'claude' || isEmpty(theirs));

  if (JSON.stringify(after) === JSON.stringify(settings)) {
    return on ? { file, done: 'already there', own } : undefined;
  }

  if (isEmpty(after)) {
    rmSync(file);

    for (let folder = dirname(file); folder !== '.' && readdirSync(folder).length === 0; folder = dirname(folder)) {
      rmdirSync(folder);
    }
  } else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(after, null, 2)}\n`);
  }

  return { file, done: on ? (before ? 'updated' : 'added') : 'guard taken out', own };
}

/**
 * Adds the guard to the settings of each agent in use, or takes it out when it is off.
 *
 * @param {import('../types/index.js').SoloConfig} config
 */
export function writeGuards(config) {
  const used = isGuarded(config) ? inUse(config) : [];

  return Object.entries(AGENTS).flatMap(([name, agent]) => writeOne(name, agent, used.includes(name)) ?? []);
}

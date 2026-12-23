// Keeps an AI agent from skipping the hooks: Claude Code asks `bin/guard.js` before each command it runs.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Claude Code's settings for one project on one computer. */
export const GUARD_FILE = '.claude/settings.local.json';

/** Words that run the command after them. */
const RUNNERS = new Set(
  '! { bunx command do elif else env exec if node nohup npx pnpm sudo then time timeout until while xargs yarn'.split(
    ' ',
  ),
);
const SHELLS = new Set(['bash', 'dash', 'sh', 'zsh']);

/** Options of `git` itself with a value of their own after them. */
const GIT_VALUES = new Set(['-C', '-c', '--attr-source', '--config-env', '--git-dir', '--namespace', '--work-tree']);

/** The commands with hooks to skip, and their short options that take a value. */
const SHORT_VALUES = /** @type {Record<string, string>} */ ({
  am: 'CpS',
  'cherry-pick': 'mSsX',
  commit: 'CFSctmu',
  merge: 'FSXms',
  push: 'o',
  rebase: 'CSXsx',
  revert: 'mSX',
});

/** Where `-n` is short for `--no-verify`; elsewhere it is something else, such as `--dry-run`. */
const SHORT_FORM = ['am', 'commit'];

/** Long options with a value after them, which may read like an option. */
const LONG_VALUES =
  /^--(?:author|cleanup|date|exec|file|fixup|message|onto|pathspec-from-file|push-option|re(?:edit|use)-message|repo|squash|strategy(?:-option)?|template|trailer)$/;

const HOOKS_PATH = /core\.hookspath/i;

/**
 * The commands in a line of shell, as words without their quotes. Text given to a command, such as a message that
 * names an option, stays one word.
 *
 * @param {string} line
 */
function commandsIn(line) {
  const text = line
    .replace(/\\\r?\n/g, ' ')
    // What a here-document holds is text.
    .replace(/<<-?[ \t]*(['"]?)([\w-]+)\1([^\n]*)\n(?:[\s\S]*?\n)??[ \t]*\2(?![\w-])/g, '$3');
  /** @type {string[][]} */
  const commands = [[]];
  let word = '';
  let begun = false;
  let quote = '';

  const endWord = () => {
    if (begun) {
      commands.at(-1)?.push(word);
    }

    word = '';
    begun = false;
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (quote) {
      if (char === quote) {
        quote = '';
      } else if (char === '\\' && quote === '"' && /["\\$`]/.test(text[index + 1] ?? '')) {
        word += text[(index += 1)];
      } else {
        word += char;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
      begun = true;
    } else if (char === '\\') {
      word += text[(index += 1)] ?? '';
      begun = true;
    } else if (char === '#' && !begun) {
      while (index + 1 < text.length && text[index + 1] !== '\n') {
        index += 1;
      }
    } else if (/[;|()`\n]/.test(char) || (char === '&' && text[index - 1] !== '>' && text[index + 1] !== '>')) {
      endWord();
      commands.push([]);
    } else if (/\s/.test(char)) {
      endWord();
    } else {
      word += char;
      begun = true;
    }
  }

  endWord();

  return commands;
}

/** The name of a program without its folder. @param {string} word */
const nameOf = (word) => (word.split(/[\\/]/).at(-1) ?? '').replace(/\.(?:exe|cmd|js)$/i, '');

/** Whether the options of a command skip its hooks. @param {string} command @param {string[]} args */
function skips(command, args) {
  const values = SHORT_VALUES[command];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === '--') {
      return false;
    }

    // Git takes a long option by its first letters too.
    if (arg.startsWith('--no-veri') && '--no-verify'.startsWith(arg)) {
      return true;
    }

    if (LONG_VALUES.test(arg)) {
      index += 1;
    } else if (/^-[^-]/.test(arg)) {
      const letters = arg.slice(1);
      const taken = letters.search(new RegExp(`[${values}]`));
      const options = taken < 0 ? letters : letters.slice(0, taken);

      if (SHORT_FORM.includes(command) && options.includes('n')) {
        return true;
      }

      // The value of the last letter is the next word; `-S` and `-u` only take one written with them.
      if (taken === letters.length - 1 && !'Su'.includes(letters[taken])) {
        index += 1;
      }
    }
  }

  return false;
}

/** What `pushes` finds. */
const PUSH = 'git push';

/**
 * What a `git` command skips the hooks with, or an empty string.
 *
 * @param {string[]} args @param {boolean} pushes Whether to look for a push instead.
 */
function gitSkips(args, pushes) {
  let index = 0;

  for (; args[index]?.startsWith('-'); index += 1) {
    const value = GIT_VALUES.has(args[index]) ? args[(index += 1)] : args[index];

    if (!pushes && HOOKS_PATH.test(value ?? '')) {
      return 'core.hooksPath';
    }
  }

  const [command = '', ...rest] = args.slice(index);

  if (pushes) {
    return command === 'push' ? PUSH : '';
  }

  if (command === 'config') {
    const key = rest.findIndex((arg) => HOOKS_PATH.test(arg));
    const reads = rest.some((arg) => /^(?:get|--get(?:-all|-regexp)?)$/.test(arg));
    const changes = rest.some((arg) => /^(?:--unset(?:-all)?|unset|set)$/.test(arg)) || rest.length > key + 1;

    return key >= 0 && !reads && changes ? 'core.hooksPath' : '';
  }

  return Object.hasOwn(SHORT_VALUES, command) && skips(command, rest) ? '--no-verify' : '';
}

/**
 * What a line of shell skips the hooks with, or an empty string. It reads what is written there: a script that does
 * the same is not seen.
 *
 * @param {string} line @param {boolean} [pushes] Whether to look for a push instead.
 * @returns {string}
 */
export function skipsHooks(line, pushes = false) {
  for (const words of commandsIn(line)) {
    let index = 0;

    for (; index < words.length; index += 1) {
      const word = words[index];

      if (!pushes && /^SOLO=0$/.test(word)) {
        return 'SOLO=0';
      }

      if (!pushes && /^GIT_CONFIG\w*=/.test(word) && HOOKS_PATH.test(word)) {
        return 'core.hooksPath';
      }

      if (!/^(?:\w+=|-|\d+[smhd]?$)/.test(word) && word !== 'export' && !RUNNERS.has(nameOf(word))) {
        break;
      }
    }

    const name = nameOf(words[index] ?? '');
    const args = words.slice(index + 1);
    let found = '';

    if (name === 'git') {
      found = gitSkips(args, pushes);
    } else if (!pushes && name === 'solo' && args[0] === 'commit') {
      found = skips('commit', args.slice(1)) ? '--no-verify' : '';
    } else if (name === 'eval') {
      found = skipsHooks(args.join(' '), pushes);
    } else if (SHELLS.has(name)) {
      const script = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
      found = script < 0 ? '' : skipsHooks(args[script + 1] ?? '', pushes);
    }

    if (found) {
      return found;
    }
  }

  return '';
}

/** Whether a line of shell pushes. @param {string} line */
export const pushes = (line) => skipsHooks(line, true) !== '';

/** Whether the project asks for it. @param {import('../types/index.js').SoloConfig} config */
export const isGuarded = ({ agents }) => typeof agents === 'object' && agents.guard === true;

/** Whether agents leave pushing and the like to a person. @param {import('../types/index.js').SoloConfig} config */
export const hasLimits = ({ agents }) => typeof agents === 'object' && agents.limits === true;

/** @typedef {{ command?: string, args?: string[] }} Handler */

/** @param {Handler} handler */
const isOurs = ({ args }) =>
  Array.isArray(args) && args.some((arg) => /(?:@tedem\/solo|\})\/bin\/guard\.js$/.test(arg));

/** Solo's own repository has no installed copy to run. */
function guardPath() {
  try {
    if (JSON.parse(readFileSync('package.json', 'utf8')).name === '@tedem/solo') {
      return 'bin/guard.js';
    }
  } catch {
    // Not a package, so not Solo.
  }

  return 'node_modules/@tedem/solo/bin/guard.js';
}

/**
 * Adds the guard to Claude Code's settings, or takes it out when the project does not ask for it. The rest stays.
 *
 * @param {import('../types/index.js').SoloConfig} config
 * @returns {{ file: string, done: string }[]} Nothing when there is nothing to say.
 */
export function writeGuard(config) {
  const on = isGuarded(config);
  const before = existsSync(GUARD_FILE) ? readFileSync(GUARD_FILE, 'utf8') : '';

  if (!on && !before.includes('/bin/guard.js')) {
    return [];
  }

  /** @type {Record<string, any>} */
  let settings;

  try {
    settings = before.trim() ? JSON.parse(before) : {};
  } catch {
    return [{ file: GUARD_FILE, done: 'not valid JSON, left as it is' }];
  }

  const { PreToolUse = [], ...events } = settings.hooks ?? {};
  const groups = PreToolUse.map((/** @type {{ hooks?: Handler[] }} */ group) => ({
    ...group,
    hooks: (group.hooks ?? []).filter((handler) => !isOurs(handler)),
  })).filter((/** @type {{ hooks: Handler[] }} */ { hooks }) => hooks.length > 0);

  if (on) {
    groups.push({
      matcher: 'Bash',
      hooks: [{ type: 'command', command: 'node', args: [`\${CLAUDE_PROJECT_DIR}/${guardPath()}`] }],
    });
  }

  const hooks = { ...events, ...(groups.length > 0 ? { PreToolUse: groups } : {}) };
  const { hooks: _, ...rest } = settings;
  const after = { ...rest, ...(Object.keys(hooks).length > 0 ? { hooks } : {}) };

  if (JSON.stringify(after) === JSON.stringify(settings)) {
    return [{ file: GUARD_FILE, done: 'already there' }];
  }

  if (Object.keys(after).length === 0) {
    rmSync(GUARD_FILE);
  } else {
    mkdirSync(dirname(GUARD_FILE), { recursive: true });
    writeFileSync(GUARD_FILE, `${JSON.stringify(after, null, 2)}\n`);
  }

  return [{ file: GUARD_FILE, done: on ? (before ? 'updated' : 'added') : 'guard taken out' }];
}

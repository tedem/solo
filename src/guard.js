// What a command of an AI agent does: whether it skips the hooks, turns signing off, pushes, or commits, and in which
// folder. `bin/guard.js` asks before the agent runs it.
import { homedir } from 'node:os';
import { resolve } from 'node:path';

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

/** The settings that sign, and the values that turn them off. */
const SIGNING = /^(?:commit|tag)\.gpgsign$/i;
const OFF = /^(?:false|no|off|0|)$/i;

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

/** What to look for in a line of shell. @typedef {'skip' | 'unsign' | 'push' | 'commit'} Look */

/**
 * What turns signing off in a `git` command, or an empty string.
 *
 * @param {string[]} settings Those given with `-c`. @param {string} command @param {string[]} args
 */
function unsigns(settings, command, args) {
  const given = settings.find((one) => {
    const [key, value] = one.split('=');

    return SIGNING.test(key) && value !== undefined && OFF.test(value);
  });

  if (given) {
    return given;
  }

  if (command === 'config') {
    const key = args.findIndex((arg) => SIGNING.test(arg));
    const value = args[key + 1];
    const removes = args.some((arg) => /^(?:--unset(?:-all)?|unset)$/.test(arg));

    return key >= 0 && (removes || (value !== undefined && OFF.test(value))) ? args[key] : '';
  }

  const end = args.indexOf('--');

  // Git takes a long option by its first letters too.
  return (
    (end < 0 ? args : args.slice(0, end)).find(
      (arg) => /^--no-(?:g|si)/.test(arg) && ['--no-gpg-sign', '--no-sign'].some((option) => option.startsWith(arg)),
    ) ?? ''
  );
}

/**
 * What a `git` command skips the hooks or turns signing off with, or its name when that is what to look for; else an
 * empty string.
 *
 * @param {string[]} args @param {Look} look
 */
function foundInGit(args, look) {
  /** @type {string[]} */
  const settings = [];
  let index = 0;

  for (; args[index]?.startsWith('-'); index += 1) {
    const option = args[index];
    const value = GIT_VALUES.has(option) ? args[(index += 1)] : option;

    if (option === '-c') {
      settings.push(value ?? '');
    }

    if (look === 'skip' && HOOKS_PATH.test(value ?? '')) {
      return 'core.hooksPath';
    }
  }

  const [command = '', ...rest] = args.slice(index);

  if (look === 'unsign') {
    return unsigns(settings, command, rest);
  }

  if (look !== 'skip') {
    return command === look ? command : '';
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
 * What a command skips the hooks with, or the command that was looked for; else an empty string.
 *
 * @param {string[]} words @param {Look} look
 * @returns {string}
 */
function foundInWords(words, look) {
  let index = 0;

  for (; index < words.length; index += 1) {
    const word = words[index];

    if (look === 'skip' && /^SOLO=0$/.test(word)) {
      return 'SOLO=0';
    }

    if (look === 'skip' && /^GIT_CONFIG\w*=/.test(word) && HOOKS_PATH.test(word)) {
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
    found = foundInGit(args, look);
  } else if (look === 'commit' && name === 'solo') {
    found = /^commit(?:-msg)?$/.test(args[0] ?? '') ? args[0] : '';
  } else if (look === 'skip' && name === 'solo' && args[0] === 'commit') {
    found = skips('commit', args.slice(1)) ? '--no-verify' : '';
  } else if (name === 'eval') {
    found = foundIn(args.join(' '), look);
  } else if (SHELLS.has(name)) {
    const script = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
    found = script < 0 ? '' : foundIn(args[script + 1] ?? '', look);
  }

  return found;
}

/**
 * The same for a line of shell. It reads what is written there: A script that does the same isn't seen.
 *
 * @param {string} line @param {Look} look
 * @returns {string}
 */
function foundIn(line, look) {
  for (const words of commandsIn(line)) {
    const found = foundInWords(words, look);

    if (found) {
      return found;
    }
  }

  return '';
}

/**
 * The folders in which a line of shell does what is looked for. One that can't be told, such as that of a variable, is
 * given as it is written.
 *
 * @param {string} line @param {Look} look @param {string} cwd
 */
export function foldersOf(line, look, cwd) {
  /** @type {string[]} */
  const folders = [];
  let here = cwd;
  /** @param {string} from @param {string} to */
  const into = (from, to) => resolve(from, to.replace(/^~(?=\/|$)/, homedir()));

  for (const words of commandsIn(line)) {
    if (words[0] === 'cd') {
      here = into(here, words[1] ?? '~');
    } else if (foundInWords(words, look)) {
      let folder = here;

      // `git -C folder`, which may come more than once.
      for (
        let index = words.findIndex((word) => nameOf(word) === 'git') + 1;
        words[index]?.startsWith('-');
        index += 1
      ) {
        if (GIT_VALUES.has(words[index])) {
          folder = words[index] === '-C' ? into(folder, words[index + 1] ?? '') : folder;
          index += 1;
        }
      }

      folders.push(folder);
    }
  }

  return folders;
}

/** What a line of shell skips the hooks with, or an empty string. @param {string} line */
export const skipsHooks = (line) => foundIn(line, 'skip');

/** What a line of shell turns signing off with, or an empty string. @param {string} line */
export const turnsSigningOff = (line) => foundIn(line, 'unsign');

/** Whether a line of shell pushes. @param {string} line */
export const pushes = (line) => foundIn(line, 'push') !== '';

/** Whether a line of shell commits, or checks a commit message. @param {string} line */
export const commits = (line) => foundIn(line, 'commit') !== '';

/** Whether it is on: with `agents`, unless the project turns it off. @param {import('../types/index.js').SoloConfig} config */
export const isGuarded = ({ agents = false }) => (typeof agents === 'object' ? agents.guard !== false : agents);

/** Whether agents leave pushing and the like to a person. @param {import('../types/index.js').SoloConfig} config */
export const hasLimits = ({ agents }) => typeof agents === 'object' && agents.limits === true;

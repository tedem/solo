// `solo commit`: asks for the message step by step, then commits.
import { spawnSync } from 'node:child_process';
import { createInterface, emitKeypressEvents } from 'node:readline';
import { isStrict } from './config.js';
import { askGit } from './git.js';
import { HEADED } from './message-report.js';
import { ask, choice, print, problem, row } from './output.js';

/** What to write for each type, the most common ones first. */
export const TYPES = {
  feat: 'something new, or different on purpose',
  fix: 'something was wrong, and is not now',
  perf: 'the same, only faster or lighter',
  refactor: 'the same, in different code',
  docs: 'documentation or comments only',
  test: 'tests only',
  style: 'formatting only',
  build: 'dependencies, or how it is built',
  ci: 'automation',
  chore: 'none of these, and no code or tests',
  revert: 'takes back an earlier commit',
};

/** Ctrl+C or Escape: nothing is committed. */
class Cancelled extends Error {}

/**
 * Lets one of the options be chosen with the arrow keys, or by typing the start of its name.
 *
 * @param {string} title @param {[string, string][]} options
 * @returns {Promise<string>}
 */
function choose(title, options) {
  const { stdin, stdout } = process;
  const room = Math.max(...options.map(([name]) => name.length));
  let at = 0;
  const draw = () =>
    options.map(([name, about], index) => `${choice(index === at, name.padEnd(room), about)}\x1b[K\n`).join('');

  print(ask(title));
  stdout.write(`\x1b[?25l${draw()}`);
  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdin.resume();

  return new Promise((resolve, reject) => {
    const end = () => {
      stdin.off('keypress', press);
      stdin.setRawMode(false);
      stdin.pause();
      // The list gives way to the answer.
      stdout.write(`\x1b[${options.length + 1}A\x1b[J\x1b[?25h`);
    };

    /** @param {string | undefined} text @param {{ name?: string, ctrl?: boolean }} key */
    const press = (text, key) => {
      if (key.name === 'escape' || (key.ctrl && key.name === 'c')) {
        end();
        reject(new Cancelled());
      } else if (key.name === 'return') {
        end();
        print(ask(title, options[at][0]));
        resolve(options[at][0]);
      } else {
        const typed = text
          ? [...options.keys()]
              .map((step) => (at + 1 + step) % options.length)
              .find((index) => options[index][0].startsWith(text))
          : undefined;
        at =
          key.name === 'up'
            ? (at + options.length - 1) % options.length
            : key.name === 'down'
              ? (at + 1) % options.length
              : (typed ?? at);
        stdout.write(`\x1b[${options.length}A${draw()}`);
      }
    };

    stdin.on('keypress', press);
  });
}

/** @param {string} title @param {string} [before] What is there to edit. @returns {Promise<string>} */
function type(title, before = '') {
  const lines = createInterface({ input: process.stdin, output: process.stdout });

  return new Promise((resolve, reject) => {
    let answered = false;
    lines.on('close', () => answered || reject(new Cancelled()));
    lines.question(`${ask(title)} `, (answer) => {
      answered = true;
      lines.close();
      resolve(answer.trim());
    });
    lines.write(before);
  });
}

/** Breaks a text into lines of at most 72 characters. @param {string} text */
const wrap = (text) => text.replace(/(?![^\n]{1,72}$)([^\n]{1,72})\s/g, '$1\n');

/**
 * The message, from the answers.
 *
 * @param {Record<'kind' | 'scope' | 'subject' | 'body' | 'breaks' | 'takesBack', string>} answers Empty where there is none.
 */
export function messageFrom({ kind, scope, subject, body, breaks, takesBack }) {
  const head = `${kind}${scope && `(${scope})`}${breaks && '!'}: ${subject}`;
  const footer = [breaks && wrap(`BREAKING CHANGE: ${breaks}`), takesBack && `Refs: ${takesBack}`];

  return [head, wrap(body), footer.filter(Boolean).join('\n')].filter(Boolean).join('\n\n');
}

/**
 * @param {import('../types/index.js').SoloConfig} config
 * @param {(message: string) => number} check Says what is wrong with a message; 0 when nothing is.
 * @param {string[]} args For `git commit`.
 */
export async function commitStepByStep(config, check, args) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('solo commit asks questions, so it needs a terminal. Use "git commit -m" here');
  }

  if (
    askGit('diff', '--cached', '--name-only') === '' &&
    !args.some((arg) => /^(-a|--all|--amend|--allow-empty)$/.test(arg))
  ) {
    print(`${problem('nothing is staged', 'Add the files first, such as with "git add -p".')}\n`);
    return 1;
  }

  const { commitMessage, commit = {} } = config;
  const { types = TYPES, body: asksBody = true, breaking: asksBreaking = true } = commit;
  const scoped =
    typeof commitMessage === 'object' && commitMessage.style !== undefined && commitMessage.style !== 'strict';

  try {
    const kind = await choose('Type', Object.entries(types));
    let [scope, subject, body, breaks, takesBack] = ['', '', '', '', ''];
    let message;

    // Asked again, with the answers there to edit, until the message passes.
    do {
      scope = scoped ? await type('Scope (may be empty)', scope) : '';

      do {
        subject = await type('Subject', subject);
      } while (subject === '');

      body = asksBody ? await type('Why, if the change does not say (may be empty)', body) : '';
      breaks = asksBreaking ? await type('What breaks, and what to do (may be empty)', breaks) : '';
      // The strict style refuses a revert that does not name its commit.
      takesBack =
        kind === 'revert' && isStrict(config) ? await type('Hash of the commit it takes back', takesBack) : '';
      message = messageFrom({ kind, scope, subject, body, breaks, takesBack });
    } while (check(message) !== 0);

    print('');

    return (
      spawnSync('git', ['commit', ...args, '-F', '-'], {
        input: message,
        stdio: ['pipe', 'inherit', 'inherit'],
        env: { ...process.env, [HEADED]: '1' },
      }).status ?? 1
    );
  } catch (error) {
    if (error instanceof Cancelled) {
      print(`\n${row('warn', 'Nothing was committed.')}\n`);
      return 130;
    }

    throw error;
  }
}

// What commitlint found, in Solo's words: commitlint calls this as its formatter.
import { basename, relative } from 'node:path';
import { foundConfig } from './config.js';
import { alreadyHeaded, count, heading, problem, row, suggest } from './output.js';

/** Where the message of a refused commit is kept; set by `solo commit-msg` in a hook. */
export const MESSAGE_FILE = 'SOLO_MESSAGE_FILE';

/** Set when the hook before this one printed Solo's name. */
export const HEADED = 'SOLO_HEADED';

/** Set when a message that passes is not worth a line: the hook is about to say so. */
export const REFUSED_ONLY = 'SOLO_REFUSED_ONLY';

/** The file with the rules, named when a message is refused. */
export const GUIDE = 'SOLO_GUIDE';

/** Names the commit whose message it is, when it is made already. */
export const COMMIT = 'SOLO_COMMIT';

/** What is checked, when it is not the message of a commit. */
export const SUBJECT = 'SOLO_SUBJECT';

/**
 * commitlint's own rules name what is wrong; these say what to do. Each stands in for the one
 * message it fits, so that a rule set the other way round keeps its own words.
 *
 * @type {Record<string, [RegExp, string]>}
 */
const INSTEAD = {
  'type-empty': [/may not be empty/, 'start with a type: "fix: keep theme on reload"'],
  'type-case': [/must be lower-case/, 'write the type in lowercase: "fix", not "Fix"'],
  'scope-empty': [/must be empty/, 'leave out the scope: "feat: add page", not "feat(web): add page"'],
  'subject-empty': [/may not be empty/, 'say what the change does after the type: "fix: keep theme on reload"'],
  'subject-case': [/must not be .*sentence-case/, 'start the subject with a lowercase letter'],
  'subject-full-stop': [/may not end with/, 'leave out the period at the end'],
  'header-trim': [/must not/, 'remove the spaces around the first line'],
  'body-leading-blank': [/must have/, 'leave an empty line between the first line and the body'],
  'footer-leading-blank': [/must have/, 'leave an empty line before the footer'],
};

/** What to do about a message that is worth its own words. @type {Record<string, string>} */
const HINTS = {
  'type-enum': 'Choose by what the change does: "feat" adds something, "fix" repairs it, "docs" explains it.',
  'header-max-length': 'Say it shorter. Details go in the body, after an empty line.',
  // The one of radar, which leaves out the "(#12)" of a squash merge.
  'header-length': 'Say it shorter. Details go in the body, after an empty line.',
  'issue-footer': 'It goes last, after an empty line. "Closes" settles the issue, "Refs" only points to it.',
  'breaking-change-capital': 'A phrase, such as "new names for all keys", may stay in lowercase.',
  'numbers-in-words': 'A guess from the words alone. Leave it when it is a name or a measurement.',
  'serial-comma': 'A guess from the words alone. Leave it when this is no list.',
  'code-in-backticks':
    'In a terminal, put the message in single quotes: between double ones, the shell runs what is in backticks.',
};

/** @param {import('@commitlint/types').FormattableProblem} found @param {import('./output.js').Tone} tone */
function explain({ name: rule, message }, tone) {
  const name = `${rule}`;
  const [fits, instead] = INSTEAD[name] ?? [];

  if (fits?.test(message)) {
    return problem(`${instead}`, '', name, tone);
  }

  if (name === 'type-fits-files' && message.includes('but this commit changes neither')) {
    return problem(
      message,
      `If these are the app's files, name their folder in ${foundConfig() || 'solo.config.js'}, under commitMessage.rules:\n'type-fits-files': [2, 'always', { add: { app: ['src/**'] } }]`,
      name,
      tone,
    );
  }

  // The rules of radar say what is wrong, then what else may be done.
  const [text, more] = name.startsWith('subject-starts') ? message.split('; ') : [message];

  return problem(text, HINTS[name] ?? (more && `${more[0].toUpperCase()}${more.slice(1)}.`), name, tone);
}

/** @param {import('@commitlint/types').FormattableProblem[]} errors */
function explained(errors) {
  const names = errors.map(({ name }) => `${name}`);

  // Without "type: subject" commitlint finds both missing; it is one mistake.
  if (names.includes('type-empty') && names.includes('subject-empty')) {
    return [
      problem('write it as "type: subject", such as "fix: keep theme on reload"', '', 'type-empty, subject-empty'),
      ...errors
        .filter(({ name }) => !['type-empty', 'subject-empty'].includes(`${name}`))
        .map((error) => explain(error, 'bad')),
    ];
  }

  return errors.map((error) => explain(error, 'bad'));
}

/** @type {import('@commitlint/types').Formatter} */
export default function report({ results = [] }) {
  if (process.env[HEADED]) {
    alreadyHeaded();
  }

  const lines = [];
  let refused = false;

  for (const { input = '', errors = [], warnings = [] } of results) {
    const found = explained(errors);
    const all = [...found, ...warnings.map((warning) => explain(warning, 'warn'))];
    const first = input.split('\n', 1)[0] || '(empty)';
    const commit = process.env[COMMIT];
    const problems = count(found.length, 'problem') + (commit ? ` in ${commit}: ${first}` : '');
    refused ||= found.length > 0;
    lines.push(
      row(
        found.length === 0 ? 'good' : 'bad',
        process.env[SUBJECT] || 'Commit message',
        found.length === 0 ? first : results.length > 1 || process.env[SUBJECT] ? `${problems}: ${first}` : problems,
      ),
    );

    if (all.length > 0) {
      lines.push('', ...all, '');
    }
  }

  if (!refused && process.env[REFUSED_ONLY]) {
    return '';
  }

  // Git runs the hook at the top of the repository; the command is typed where the person is.
  const kept = process.env[MESSAGE_FILE] ?? '';
  const file = basename(kept) === 'COMMIT_EDITMSG' ? relative(process.env.GIT_PREFIX ?? '', kept) : '';

  if (refused && process.env[GUIDE]) {
    lines.push(`    The rules are in ${process.env[GUIDE]}.`, '');
  }

  if (refused && file) {
    lines.push(
      suggest('Edit and commit again:', `git commit -e -F ${/[^\w./\\:-]/.test(file) ? `"${file}"` : file}`),
      '',
    );
  }

  if (lines.at(-1) !== '') {
    lines.push('');
  }

  return heading() + lines.join('\n');
}

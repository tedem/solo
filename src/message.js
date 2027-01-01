// The message of a commit being made, as Git will keep it, and the rules `COMMIT_SKIP` may name.
import { readFileSync } from 'node:fs';
import { BREAKING } from './commitlint.config.js';
import { askGit, git } from './git.js';

/** The line Git puts above what isn't part of the message, such as the changes of `git commit --verbose`. */
const SCISSORS = '------------------------ >8 ------------------------';

/** What a comment starts with. The last one set counts, and "auto" is taken as Git's own. */
function commentSign() {
  let sign = '';

  try {
    // As it is, for it may end in a space.
    const set = git(['config', '--get-regexp', '^core\\.comment(char|string)$']).split('\n').filter(Boolean);
    sign = set.at(-1)?.replace(/^\S+ /, '') ?? '';
  } catch {
    // Not set.
  }

  return !sign || sign === 'auto' ? '#' : sign;
}

/**
 * A message without the files of a conflict, which Git lists at its end, and which stay there when nobody edits it.
 *
 * @param {string} message
 */
export function withoutConflicts(message) {
  if (!message.includes(' Conflicts:\n')) {
    return message;
  }

  const sign = commentSign();
  const lines = message.split('\n');
  const start = lines.indexOf(`${sign} Conflicts:`);
  const end = lines.findIndex((line, index) => index > start && !line.startsWith(`${sign}\t`));

  return start === -1 ? message : [...lines.slice(0, start), ...(end === -1 ? [] : lines.slice(end))].join('\n');
}

/**
 * Whether the comments that Git writes for an editor are there. They hold the state of the repository, which begins as
 * `git status` does, in the language of the person. Lines that only start with the sign may be a person's own.
 *
 * @param {string[]} lines @param {string} sign
 */
function hasTemplate(lines, sign) {
  if (!lines.some((line) => line.trimEnd() === sign.trimEnd())) {
    return false;
  }

  const plain = ['--no-optional-locks', '-c', 'color.status=false', '-c', 'status.displayCommentPrefix=false'];
  const [state] = askGit(...plain, 'status', '--long', '--untracked-files=no', '--ignore-submodules=all').split('\n');

  return state !== '' && lines.includes(`${sign} ${state}`);
}

/**
 * The message in a file of Git, without the lines Git will take out. It keeps those with a "#" when nobody edits the
 * message, as with `git commit -m`: They are part of it then. For a hook, the editor is ":" in that case. A person may
 * have named that one too, and then Git's own comments are there.
 *
 * @param {string} file
 */
export function writtenMessage(file) {
  const sign = commentSign();
  const lines = readFileSync(file, 'utf8').split('\n');
  const cut = lines.indexOf(`${sign} ${SCISSORS}`);
  const above = cut === -1 ? lines : lines.slice(0, cut);
  const edits = process.env.GIT_EDITOR !== ':' || hasTemplate(lines, sign);
  const set = askGit('config', 'commit.cleanup');
  const mode = set && set !== 'default' ? set : edits ? 'strip' : 'whitespace';
  const kept = edits ? above : lines;

  return withoutConflicts((mode === 'strip' ? kept.filter((line) => !line.startsWith(sign)) : kept).join('\n'));
}

/** Stops at a name in `COMMIT_SKIP` that is no rule to skip, before radar does so in the middle of a message. */
export async function checkSkip() {
  const names = (process.env.COMMIT_SKIP ?? '').split(/[\s,]+/).filter(Boolean);

  if (names.length === 0) {
    return;
  }

  const { rules } = await import('@tedem/commitlint-plugin-radar');
  const known = ['all', BREAKING, ...Object.keys(rules)];
  const unknown = names.find((name) => !known.includes(name));

  if (unknown !== undefined) {
    throw new Error(`COMMIT_SKIP names no rule of radar or Solo: ${unknown} (known: ${known.join(', ')})`);
  }
}

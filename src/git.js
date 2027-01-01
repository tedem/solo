import { spawnSync } from 'node:child_process';
import { join, relative, resolve } from 'node:path';

/** What tells Git where a repository is, whatever folder it runs in. Git gives it to a hook in a linked worktree. */
const PLACES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_PREFIX',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_SHALLOW_FILE',
  'GIT_GRAFT_FILE',
];

/**
 * The environment for a command of the project: A test that makes a repository of its own would write to this one
 * otherwise.
 */
export const envOfCommands = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !PLACES.includes(name)));

/**
 * Runs what starts commands from the environment of Solo, which is then as in `envOfCommands`. An index of Git's own
 * for this commit alone, as in `git commit <file>`, has to stay, since lint-staged adds to it. Its path is then one from
 * here, so that a command in another repository doesn't find it: It fails there, but leaves this one as it is.
 *
 * @template Result
 * @param {() => Promise<Result>} run
 */
export async function withoutPlaces(run) {
  const kept = PLACES.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]));
  const index = process.env.GIT_INDEX_FILE;
  const usual = join(askGit('rev-parse', '--absolute-git-dir'), 'index');
  kept.forEach(([name]) => delete process.env[`${name}`]);

  if (index !== undefined && resolve(index) !== resolve(usual)) {
    process.env.GIT_INDEX_FILE = relative(process.cwd(), index);
  }

  try {
    return await run();
  } finally {
    Object.assign(process.env, Object.fromEntries(kept));
  }
}

/**
 * Keeps the signature of a commit out of what `git log` and `git show` print: Someone may have asked Git for it in
 * their own config. Set for every Git that runs from here, also the one commitlint starts.
 */
export function hideSignatures() {
  const count = Number(process.env.GIT_CONFIG_COUNT) || 0;
  Object.assign(process.env, {
    GIT_CONFIG_COUNT: `${count + 1}`,
    [`GIT_CONFIG_KEY_${count}`]: 'log.showSignature',
    [`GIT_CONFIG_VALUE_${count}`]: 'false',
  });
}

/**
 * What a Git command prints. Throws when it fails.
 *
 * @param {string[]} args @param {string} [input]
 */
export function git(args, input) {
  const { error, status, stdout, stderr } = spawnSync('git', args, {
    encoding: 'utf8',
    input,
    maxBuffer: 2 ** 30,
    // Options for a diff that go over those Solo gives.
    env: { ...process.env, GIT_DIFF_OPTS: undefined },
  });

  if (error || status !== 0) {
    throw new Error(error ? `git ${args[0]}: ${error.message}` : stderr.trim() || `git ${args[0]} failed`);
  }

  return stdout;
}

/** The same, as it is: for the content of a file. @param {string[]} args */
export function gitBytes(args) {
  const { error, status, stdout } = spawnSync('git', args, { maxBuffer: 2 ** 30 });

  if (error || status !== 0) {
    throw new Error(`git ${args[0]} failed`);
  }

  return stdout;
}

/** The same as `git`, or an empty string when it fails: for questions whose answer may be "there is none". @param {string[]} args */
export function askGit(...args) {
  try {
    return git(args).trim();
  } catch {
    return '';
  }
}

/** The commits before one: more than one for a merge. @param {string} commit */
export const parentsOf = (commit) => askGit('rev-list', '--parents', '--max-count=1', commit).split(' ').slice(1);

/**
 * How a rebase begins that changes a commit and keeps the merges above it.
 *
 * @param {string} commit @param {string[]} tips The last commits that may be above it. `--branches` stands for all here.
 * @returns {{ keep: string, base: string, merges: boolean }} `merges`: Some are above it, and are made again without
 *   what a person changed in them.
 */
export function rebaseFrom(commit, ...tips) {
  const parents = parentsOf(commit);
  const merges = askGit('rev-list', '--merges', '--max-count=1', '--ancestry-path', `^${commit}`, ...tips) !== '';

  return {
    keep: merges || parents.length > 1 ? '--rebase-merges ' : '',
    base: parents.length > 0 ? `${commit}~1` : '--root',
    merges,
  };
}

/** Said with such a rebase. */
export const ADD_AGAIN = 'What was changed only in a merge has to be added again';

/**
 * Whether the commit being made takes the place of the last one. Git doesn't tell a hook about `--amend`, but it passes
 * on the date of the commit it amends.
 */
export function amendsLast() {
  const date = process.env.GIT_AUTHOR_DATE;

  return Boolean(date) && date === askGit('show', '-s', '--date=raw', '--format=@%ad', 'HEAD');
}

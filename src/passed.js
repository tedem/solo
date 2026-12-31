// The commands of `prePush` that passed, for `remember`: One that did isn't run again for the same commit.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { askGit, git } from './git.js';

/** How many are kept; the oldest go first. */
const KEPT = 100;

/** What says which packages are installed. Git leaves them out, so a commit doesn't tell. */
const INSTALLED = [
  'node_modules/.package-lock.json',
  'node_modules/.pnpm/lock.yaml',
  'node_modules/.yarn-state.yml',
  'node_modules/.yarn-integrity',
  'vendor/composer/installed.json',
];

/**
 * What a command runs on: the commit, the packages, and Node.js. An empty string when it can't be told, or when the
 * files aren't those of the commit.
 *
 * @param {import('./push.js').Command} command One that runs in a folder may have packages of its own there.
 */
function state({ cwd = '' }) {
  try {
    if (git(['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none']) !== '') {
      return '';
    }

    return JSON.stringify([
      git(['rev-parse', '--verify', 'HEAD']),
      process.version,
      process.arch,
      [...INSTALLED, ...(cwd ? INSTALLED.map((file) => join(cwd, file)) : [])].map((file) =>
        existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : '',
      ),
    ]);
  } catch {
    return '';
  }
}

/** The list, in Git's own folder: Each worktree has one. */
const listPath = () => askGit('rev-parse', '--git-path', 'solo/passed');

/** @param {string} path */
function readList(path) {
  try {
    return readFileSync(path, 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/** @param {string} before @param {import('./push.js').Command} command */
const idOf = (before, { command, cwd = '' }) =>
  createHash('sha256')
    .update(JSON.stringify([before, command, cwd]))
    .digest('hex');

/** What passed before, and a way to add to it. */
export function passedBefore() {
  return {
    /** @param {import('./push.js').Command} command */
    has(command) {
      const now = state(command);

      return now !== '' && readList(listPath()).includes(idOf(now, command));
    },

    /**
     * Runs a command, and remembers it when it passes. One that changed a file, or during which one was changed,
     * isn't remembered.
     *
     * @template {{ code: number }} Result
     * @param {import('./push.js').Command} command @param {() => Promise<Result>} run
     */
    async during(command, run) {
      const before = state(command);
      const result = await run();

      if (result.code === 0 && before !== '' && state(command) === before) {
        const path = listPath();

        try {
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, `${[...readList(path), idOf(before, command)].slice(-KEPT).join('\n')}\n`);
        } catch {
          // It runs again the next time, no more than that.
        }
      }

      return result;
    },
  };
}

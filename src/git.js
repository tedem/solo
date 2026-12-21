import { spawnSync } from 'node:child_process';

/**
 * What a Git command prints. Throws when it fails.
 *
 * @param {string[]} args @param {string} [input]
 */
export function git(args, input) {
  const { error, status, stdout, stderr } = spawnSync('git', args, { encoding: 'utf8', input, maxBuffer: 2 ** 30 });

  if (error || status !== 0) {
    throw new Error(error ? `git ${args[0]}: ${error.message}` : stderr.trim() || `git ${args[0]} failed`);
  }

  return stdout;
}

/** The same, or an empty string when it fails: for questions whose answer may be "there is none". @param {string[]} args */
export function askGit(...args) {
  try {
    return git(args).trim();
  } catch {
    return '';
  }
}

import { spawnSync } from 'node:child_process';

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

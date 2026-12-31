// What a push brings: the refs Git gives the hook, the branches they may change, and the files.
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import picomatch from 'picomatch';
import { askGit } from './git.js';

/**
 * @typedef {{ id: string, ref: string, before: string }} Pushed `id` or `before` is empty when there is none.
 * @typedef {{ command: string, title: string, cwd?: string }} Command
 */

/** @param {string} id */
const orNone = (id = '') => (/^0*$/.test(id) ? '' : id);

/** @param {string} input "local-ref local-id remote-ref remote-id" in each line. @returns {Pushed[]} */
export const readPushed = (input) =>
  input
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [, id, ref, before] = line.split(' ');
      return { id: orNone(id), ref, before: orNone(before) };
    });

/**
 * Stops a push to a protected branch. The push that makes the branch goes through.
 *
 * @param {import('../types/index.js').SoloConfig['protect']} setting @param {Pushed[]} pushed
 * @returns {{ text: string, hint: string }[]}
 */
export function checkProtected(setting, pushed) {
  if (!setting) {
    return [];
  }

  const { branches = ['main', 'master'], direct = false } = setting === true ? {} : setting;

  return pushed.flatMap(({ id, ref, before }) => {
    const name = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : '';

    if (name === '' || before === '' || !branches.some((branch) => picomatch.isMatch(name, branch))) {
      return [];
    }

    if (id === '') {
      return [{ text: `this push deletes ${name}`, hint: 'The branch is protected.' }];
    }

    // Without the commit that is there, nothing says it would stay: Fetch first.
    if (askGit('merge-base', before, id) !== before) {
      return [
        {
          text: `this push rewrites the history of ${name}`,
          hint: 'Others may have it already. Bring in what is there with "git pull --rebase", and push again.',
        },
      ];
    }

    return direct
      ? []
      : [
          {
            text: `this push goes straight to ${name}`,
            hint: 'Push a branch of its own, and open a pull request:\ngit push origin HEAD:refs/heads/<name>',
          },
        ];
  });
}

/** The files two commits differ in, from where they part. @param {string} from @param {string} to */
export const filesBetween = (from, to) =>
  askGit('diff', '--name-only', '--no-renames', '-z', `${from}...${to}`).split('\0').filter(Boolean);

/**
 * The files a push changes, or nothing when it can't be told: Then all count as changed.
 *
 * @param {Pushed[]} pushed
 */
export function pushedFiles(pushed) {
  /** @type {string[]} */
  const files = [];

  for (const { id, before } of pushed.filter(({ id }) => id !== '')) {
    // A new branch parts from one the remote has.
    const known =
      before && askGit('merge-base', before, id)
        ? before
        : askGit('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/HEAD');

    if (known === '' || askGit('merge-base', known, id) === '') {
      return undefined;
    }

    // A push that rewrites a branch also takes away what was there, so both ends count, not where they part.
    files.push(
      ...(known === before && askGit('merge-base', before, id) !== before
        ? askGit('diff', '--name-only', '--no-renames', '-z', before, id).split('\0').filter(Boolean)
        : filesBetween(known, id)),
    );
  }

  return pushed.length > 0 ? files : undefined;
}

/**
 * The commands to run: one with `files` when one of them changed, one with `in` once in each
 * folder with a change.
 *
 * @param {import('../types/index.js').SoloConfig['prePush']} setting
 * @param {() => string[] | undefined} changed
 * @returns {Command[]}
 */
export function commandsFor(setting, changed) {
  return (setting ? [setting].flat() : []).flatMap((entry) => {
    if (typeof entry === 'string') {
      return [{ command: entry, title: entry }];
    }

    const { run, files, in: folders } = entry;

    if (typeof run !== 'string') {
      throw new Error('a command in prePush with settings needs "run", the command itself');
    }

    const all = changed() ?? askGit('ls-files', '-z').split('\0').filter(Boolean);
    const fits = files ? picomatch(files, { dot: true }) : () => true;
    const touched = all.filter((file) => fits(file));

    if (!folders) {
      return touched.length > 0 ? [{ command: run, title: run }] : [];
    }

    const isFolder = picomatch(folders);
    /** @type {Set<string>} */
    const found = new Set();

    for (const file of touched) {
      for (let folder = dirname(file); folder !== '.'; folder = dirname(folder)) {
        if (isFolder(folder)) {
          found.add(folder);
        }
      }
    }

    return [...found]
      .sort()
      .filter((folder) => existsSync(folder))
      .map((cwd) => ({ command: run, title: `${cwd}: ${run}`, cwd }));
  });
}

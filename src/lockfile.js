// Whether the lock file fits the dependencies a project names: by what it holds where Solo can read it, and otherwise by
// whether both are in the commit.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import picomatch from 'picomatch';
import { askGit } from './git.js';

/** The lock files of each package manager, by its name in `packageManager` of `package.json`. @type {Record<string, string[]>} */
const LOCKS_OF = {
  npm: ['package-lock.json', 'npm-shrinkwrap.json'],
  pnpm: ['pnpm-lock.yaml'],
  yarn: ['yarn.lock'],
  bun: ['bun.lock', 'bun.lockb'],
};

/** What npm writes into its lock file as the project has it. */
const NPM_KEYS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

/** What Composer makes its hash of, beside `config.platform`. */
const COMPOSER_KEYS = [
  'name',
  'version',
  'require',
  'require-dev',
  'conflict',
  'replace',
  'provide',
  'minimum-stability',
  'prefer-stable',
  'repositories',
  'extra',
];

/** What each package manager locks, and where. */
const LOCKS = [
  {
    manifest: 'package.json',
    files: Object.values(LOCKS_OF).flat(),
    keys: [...NPM_KEYS, 'overrides', 'resolutions', 'workspaces'],
    needed: NPM_KEYS,
  },
  {
    manifest: 'composer.json',
    files: ['composer.lock'],
    keys: ['require', 'require-dev', 'conflict', 'replace', 'provide'],
    needed: ['require', 'require-dev'],
  },
];

/**
 * Dependencies in one order, and none when there are none: npm and the others lock the same for both.
 *
 * @param {unknown} value @returns {unknown}
 */
const inOrder = (value) =>
  value === null || typeof value !== 'object' || Array.isArray(value)
    ? value
    : Object.keys(value).length === 0
      ? null
      : Object.fromEntries(
          Object.entries(value)
            .sort(([one], [other]) => (one < other ? -1 : 1))
            .map(([key, inside]) => [key, inOrder(inside)]),
        );

const isThere = (/** @type {string} */ name) => askGit('rev-parse', '--verify', '--quiet', name) !== '';

/** The object in a JSON file: `null` when there is no such file, and nothing when it holds none. @param {string} name @returns {any} */
function readJson(name) {
  const text = askGit('show', name);

  if (text === '' && !isThere(name)) {
    return null;
  }

  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The dependencies npm locks. One that is optional too counts only there. @param {any} json */
function npmDependencies(json) {
  const optional = json.optionalDependencies ?? {};
  const needed = Object.fromEntries(Object.entries(json.dependencies ?? {}).filter(([name]) => !(name in optional)));

  return JSON.stringify(NPM_KEYS.map((key) => inOrder(key === 'dependencies' ? needed : json[key]) ?? null));
}

/**
 * Whether PHP would read and write a value as JavaScript does: It makes a list of an empty object, orders no numbers, and
 * writes very large and small ones in its own way.
 *
 * @param {unknown} value @returns {boolean}
 */
function readsTheSame(value) {
  if (typeof value === 'number') {
    return value === 0 || (Math.abs(value) >= 1e-4 && Math.abs(value) < 1e15);
  }

  if (value === null || typeof value !== 'object') {
    return true;
  }

  const names = Array.isArray(value) ? [] : Object.keys(value);

  return (
    (Array.isArray(value) || names.length > 0) &&
    !names.some((name) => /^\d+$/.test(name)) &&
    Object.values(value).every(readsTheSame)
  );
}

/**
 * The hash Composer keeps of `composer.json`, or nothing when it can't be told.
 *
 * @param {any} json @param {string[]} settings Those of `config` that count.
 */
function composerHash(json, settings) {
  const config = Object.fromEntries(
    settings
      .map((key) => [key, json.config?.[key]])
      .filter(([key, value]) => (key === 'platform' ? value : value != null)),
  );
  const content = Object.fromEntries(
    [
      ...COMPOSER_KEYS.filter((key) => json[key] !== undefined && json[key] !== null).map((key) => [key, json[key]]),
      ...(Object.keys(config).length > 0 ? [['config', config]] : []),
    ].sort(([one], [other]) => (one < other ? -1 : 1)),
  );

  if (!Object.values(content).every(readsTheSame)) {
    return undefined;
  }

  const text = JSON.stringify(content)
    .replaceAll('/', '\\/')
    .replace(/[\u007F-\uFFFF]/g, (sign) =>
      sign === '\u007F' ? sign : `\\u${sign.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );

  return createHash('md5').update(text).digest('hex');
}

/**
 * Whether a folder is a workspace of the project that npm locked there.
 *
 * @param {any} held The lock file. @param {string} folder From there.
 */
function isWorkspace(held, folder) {
  const given = held.packages?.['']?.workspaces;
  const globs = [given?.packages ?? given ?? []].flat().map((glob) => `${glob}`.replace(/^(!?)\.?\//, '$1'));
  const fitsOne = (/** @type {string[]} */ some) =>
    some.some((glob) => picomatch.isMatch(folder, glob.replace(/\/$/, '')));

  return (
    fitsOne(globs.filter((glob) => !glob.startsWith('!'))) &&
    !fitsOne(globs.filter((glob) => glob.startsWith('!')).map((glob) => glob.slice(1)))
  );
}

/**
 * Whether a lock file holds what the project names now, or nothing when Solo can't tell.
 *
 * @param {any} manifest @param {string} path Its path. @param {string} lock The path of the lock file. @param {string} from
 * @returns {boolean | undefined}
 */
function fits(manifest, path, lock, from) {
  const held = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|composer\.lock)$/.test(lock)
    ? readJson(from + lock)
    : undefined;

  if (!held) {
    return undefined;
  }

  if (lock.endsWith('composer.lock')) {
    // The hash is that of the project beside it. What a package below asks for isn't told by it.
    if (dirname(lock) !== dirname(path)) {
      return undefined;
    }

    // Composer counts `policy` only since a later version.
    const hashes = [['platform'], ['platform', 'policy']].map((settings) => composerHash(manifest, settings));
    return held['content-hash'] && !hashes.includes(undefined) ? hashes.includes(held['content-hash']) : undefined;
  }

  const folderIn = (/** @type {string} */ file) => relative(dirname(file), dirname(path)).replaceAll('\\', '/');
  const holds = (/** @type {any} */ entry) => npmDependencies(entry) === npmDependencies(manifest);
  // A folder that is no workspace of this one isn't in it.
  const entry = held.packages?.[folderIn(lock)];

  if (entry && holds(entry)) {
    return true;
  }

  // npm doesn't read a lock file that lies in a workspace, but the one above.
  for (let folder = dirname(lock); folder !== '.';) {
    folder = dirname(folder);

    for (const file of LOCKS_OF.npm) {
      const name = folder === '.' ? file : `${folder}/${file}`;
      const above = readJson(from + name);
      const other = above?.packages?.[folderIn(name)];

      if (other && isWorkspace(above, folderIn(name)) && holds(other)) {
        return true;
      }
    }
  }

  return entry ? false : undefined;
}

/**
 * Whether the lock file of Composer in a folder may hold what a package below it asks for: when the project there takes
 * the package from its folder. It counts too where that can't be told, such as when the merge plugin reads other files.
 *
 * @param {string} folder @param {string} path The `composer.json` of the package. @param {string} from
 */
function mayLock(folder, path, from) {
  const project =
    folder === dirname(path) ? undefined : readJson(`${from}${folder === '.' ? '' : `${folder}/`}composer.json`);
  const merged = project?.extra?.['merge-plugin'];

  if (!project || merged?.include || merged?.require) {
    return true;
  }

  const top = resolve(askGit('rev-parse', '--show-toplevel'), folder);
  const below = relative(folder, dirname(path)).replaceAll('\\', '/');

  return Object.values(project.repositories ?? {}).some((one) => one?.type === 'path' && mayTake(top, below, one.url));
}

/**
 * Whether a path repository may take a package from a folder.
 *
 * @param {string} top The folder of the project. @param {string} below That of the package, from there.
 * @param {unknown} url
 */
function mayTake(top, below, url) {
  // A variable of the system.
  if (typeof url !== 'string' || /^[~%]|\$/.test(url)) {
    return true;
  }

  const glob = relative(top, resolve(top, url)).replaceAll('\\', '/');

  // The project itself is no package below it.
  if (glob === '') {
    return false;
  }

  try {
    const { base } = picomatch.scan(glob);
    const folder = join(top, base);

    return (
      picomatch.isMatch(below, glob) ||
      // An address of its own may be a link to here, and a folder here one to another.
      (isAbsolute(url) && glob.startsWith('..')) ||
      (existsSync(folder) &&
        (relative(realpathSync.native(top), realpathSync.native(folder)) !== join(base) ||
          (base !== glob && readdirSync(folder, { withFileTypes: true }).some((one) => one.isSymbolicLink()))))
    );
  } catch {
    return true;
  }
}

/**
 * The nearest lock files of a project in the repository; in a workspace they are in a folder above.
 *
 * @param {string} path @param {string[]} files @param {string} from
 * @param {boolean} [any] Whether the lock file of another project above counts too.
 */
function locksOf(path, files, from, any = false) {
  for (let folder = dirname(path); ; folder = dirname(folder)) {
    const prefix = folder === '.' ? '' : `${folder}/`;
    const locks = files
      .map((file) => prefix + file)
      .filter(
        (file) => isThere(from + file) && (any || !file.endsWith('composer.lock') || mayLock(folder, path, from)),
      );

    // Of two, the one of the package manager that the project names.
    if (locks.length > 1) {
      const [manager] = `${readJson(`${from}${prefix}package.json`)?.packageManager ?? ''}`.split('@', 1);
      const named = locks.filter((lock) => LOCKS_OF[manager]?.some((file) => lock === prefix + file));
      return named.length > 0 ? named : locks;
    }

    if (locks.length > 0 || folder === '.') {
      return locks;
    }
  }
}

/** Whether a lock file is for this project, not only for one in a folder above. @param {string} lock @param {string} path @param {string} from */
const isOf = (lock, path, from) =>
  dirname(lock) === dirname(path) ||
  Boolean(
    lock.endsWith('.json') &&
    readJson(from + lock)?.packages?.[relative(dirname(lock), dirname(path)).replaceAll('\\', '/')],
  );

/** How to write a lock file again. @param {string} lock */
const again = (lock) =>
  lock.endsWith('composer.lock')
    ? 'Run "composer update --lock", then add it.'
    : 'Install again if the file is out of date, then add it.';

/**
 * @param {import('./diff.js').Source} source @param {(path: string) => boolean} ignored
 * @returns {{ text: string, hint?: string }[]}
 */
export function checkLocks(source, ignored) {
  const changed = new Set(source.paths());
  // What a link holds is a path, and the file it points to is checked by itself.
  const links = new Set(source.lines().flatMap(({ path, link }) => (link ? [path] : [])));

  return LOCKS.flatMap(({ manifest, files, keys, needed }) => {
    const isOne = (/** @type {string} */ path, /** @type {string[]} */ names) =>
      names.some((name) => path === name || path.endsWith(`/${name}`));
    // A lock file that was changed alone may no longer fit either.
    const beside = [...changed]
      .filter((path) => isOne(path, files))
      .map((path) => (dirname(path) === '.' ? manifest : `${dirname(path)}/${manifest}`))
      .filter((path) => !changed.has(path) && isThere(source.after + path));
    const paths = [...changed].filter((path) => isOne(path, [manifest]));

    return [...new Set([...paths, ...beside])]
      .filter((path) => !ignored(path) && !links.has(path))
      .flatMap((path) => {
        const after = readJson(source.after + path);

        const locks = locksOf(path, files, source.after);
        const gone = locks.length === 0 ? locksOf(path, files, source.before) : [];

        if (after === undefined) {
          // Without a lock file of its own it may be a template, or an example that is broken on purpose, unless it was
          // right before. Bun reads comments in it.
          const isWrong =
            changed.has(path) &&
            ![...locks, ...gone].some((lock) => /bun\.lockb?$/.test(lock)) &&
            (locks.some((lock) => isOf(lock, path, source.after)) ||
              gone.some((lock) => isOf(lock, path, source.before)) ||
              (locksOf(path, files, source.after, true).length > 0 && Boolean(readJson(source.before + path))));

          return isWrong
            ? [{ text: `${path} is no valid JSON object`, hint: 'Nothing can be installed from it.' }]
            : [];
        }

        const before = readJson(source.before + path);
        const locked = (/** @type {any} */ json) =>
          // Composer locks a hash of the file, in which the order counts.
          keys.map((key) => JSON.stringify((manifest === 'package.json' ? inOrder(json?.[key]) : json?.[key]) ?? null));
        // What was there before may have been broken, so that nothing can be compared with it.
        const [old, now] = [locked(before), locked(after)];
        const changes = before === undefined ? [] : keys.filter((_, index) => old[index] !== now[index]);
        const differs = changes.length > 0;

        if (locks.length === 0) {
          // A project may also stop locking, or go on with another tool.
          const needs = needed.some((key) => Object.keys(after[key] ?? {}).length > 0);
          const isMeant =
            isThere(`${source.after}${dirname(path) === '.' ? '' : `${dirname(path)}/`}deno.lock`) ||
            gone.every((lock) => askGit('check-ignore', '--', lock) !== '');

          return differs && needs && gone.length > 0 && !isMeant
            ? [
                {
                  text: `${path} changes dependencies, and ${gone.join(' and ')} is deleted`,
                  hint: 'Without it, everyone installs other versions. Install again, then add it.',
                },
              ]
            : [];
        }

        const told = locks.map((lock) => fits(after, path, lock, source.after));

        if (differs && !locks.some((lock) => changed.has(lock))) {
          // What npm takes from the others can't be told from its lock file.
          const isTold = manifest !== 'package.json' || changes.every((key) => NPM_KEYS.includes(key));

          return isTold && told.includes(true)
            ? []
            : [
                {
                  text: `${path} changes dependencies, but ${locks.join(' or ')} isn't in the commit`,
                  hint: again(locks[0]),
                },
              ];
        }

        // Of two lock files, one that fits is enough. One that didn't fit before is no matter of this commit.
        return told.every((one) => one === false) && (differs || locks.some((lock) => changed.has(lock)))
          ? [{ text: `${locks.join(' and ')} doesn't fit ${path}`, hint: again(locks[0]) }]
          : [];
      });
  });
}

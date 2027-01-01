// The config commitlint is run with: `solo.config.js` in commitlint's own terms. It lives in
// this package so that what it extends is found here, not in the project.
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readConfig } from './config.js';
import { amendsLast, askGit, parentsOf } from './git.js';

/** @type {Record<import('../types/index.js').Style, string>} */
const STYLES = {
  conventional: '@commitlint/config-conventional',
  radar: '@tedem/commitlint-plugin-radar/config',
  strict: '@tedem/commitlint-plugin-radar/config/strict',
};

/** Solo's own rule, beside those of the sets. */
export const BREAKING = 'breaking-change-form';

/**
 * Whether the message says that something breaks, but not in the form that counts: `solo release` would then give the
 * release too low a version. Only where a footer may stand: at the start of a paragraph, or after another footer.
 *
 * @param {string} raw
 */
function misformsBreaking(raw) {
  const lines = raw.split('\n');

  // It counts already, by the mark or by a right footer.
  if (/^\w+(?:\([^)]*\))?!: /.test(raw) || /^BREAKING[ -]CHANGE:\s+\S/m.test(raw)) {
    return false;
  }

  return lines.some((line, index) => {
    const before = lines[index - 1] ?? 'x';
    const opens = before.trim() === '' || /^(?:[\w-]+|BREAKING CHANGE)(?:: | #)/.test(before);
    const [word] = /^breaking[ -]changes?/i.exec(line) ?? [];

    if (index === 0 || !opens || !word) {
      return false;
    }

    const rest = line.slice(word.length);

    // A sentence may open with these words, so in lowercase only the colon tells. "Breaking changes: none" is fine.
    return (word === word.toUpperCase() || rest.startsWith(':')) && !/^:\s*(?:no|none)\b\W*$/i.test(rest);
  });
}

/**
 * Whether `COMMIT_SKIP` names Solo's own rule, or all. The name is taken out, since radar stops at one it doesn't know.
 */
function skipsBreaking() {
  const names = (process.env.COMMIT_SKIP ?? '').split(/[\s,]+/).filter(Boolean);
  process.env.COMMIT_SKIP = names.filter((name) => name !== BREAKING).join(',');

  return names.includes('all') || names.includes(BREAKING);
}

/** Whether the message is that of a merge: one that is made, being made, or amended. @param {string} first Its first line. */
function isMerge(first) {
  const { COMMIT_REF: made } = process.env;

  if (made) {
    return parentsOf(made).length > 1;
  }

  return (
    askGit('rev-parse', '--verify', '--quiet', 'MERGE_HEAD') !== '' ||
    // With another date, an amended merge is known by its message.
    (parentsOf('HEAD').length > 1 && (amendsLast() || first === askGit('show', '-s', '--format=%s', 'HEAD')))
  );
}

/**
 * The messages that nobody writes, which pass as they are. commitlint has a list of its own, but it goes by how a
 * message starts: "Revert the stuff" would pass every rule.
 *
 * @param {boolean} strict @returns {(message: string) => boolean}
 */
const leaves = (strict) => (message) => {
  const [first] = message.split('\n', 1);

  return (
    // Joined with another commit later, or stopped at the push.
    /^(?:amend|fixup|squash)! /.test(first) ||
    (/^(?:Merge|Merged|Auto-merged|Automatic merge)\b/.test(first) && isMerge(first)) ||
    // What Azure DevOps and Bitbucket write for a squash merge.
    (Boolean(process.env.COMMIT_REF) && /^Merged (?:PR \d+: |in .+ \(pull request #\d+\)$)/.test(first)) ||
    // What `git revert` and `npm version` write; the strict style has a form of its own for both.
    (!strict && /^(?:(?:Revert|Reapply) ".+"(?: \(#\d+\))?|v?\d+\.\d+\.\d+(?:-[\w.-]+)?)$/.test(first))
  );
};

/**
 * Where a package or a file named in the config is, for the project that installed it:
 * commitlint would look beside itself.
 *
 * @param {string} name @param {'config' | 'plugin'} kind For the short names commitlint takes: "x" and "@me/x".
 * @param {string} [from] The file that names it.
 */
function inProject(name, kind, from = join(process.cwd(), 'package.json')) {
  const { resolve } = createRequire(from);
  const [, scope = '', rest] = /^(@[^/]+(?:\/|$))?(.*)$/.exec(name) ?? [];
  const full = `${scope}${scope && !scope.endsWith('/') ? '/' : ''}commitlint-${kind}${rest && `-${rest}`}`;

  for (const candidate of name.startsWith('.') ? [name] : [full, name]) {
    try {
      return resolve(candidate);
    } catch {
      // Not under this name.
    }
  }

  return undefined;
}

/** A plugin named in the config. One that isn't there is left to commitlint, which says so. @param {unknown} plugin */
async function load(plugin) {
  const path = typeof plugin === 'string' ? inProject(plugin, 'plugin') : undefined;

  if (path === undefined) {
    return plugin;
  }

  const found = await import(pathToFileURL(path).href);

  return found.default ?? found;
}

/**
 * The sets of rules a project names, and those they build on, which come before them.
 *
 * @param {string[]} paths @returns {Promise<Record<string, any>[]>}
 */
async function loadSets(paths) {
  const all = await Promise.all(
    paths.filter(isAbsolute).map(async (path) => {
      try {
        const found = await import(pathToFileURL(path).href);
        const named = found.default ?? found;
        const set = typeof named === 'function' ? await named() : named;
        const under = [set.extends ?? []].flat().map((name) => inProject(name, 'config', path) ?? '');

        return [...(await loadSets(under)), set];
      } catch {
        // commitlint says so.
        return [];
      }
    }),
  );

  return all.flat();
}

/**
 * A length set for `header-max-length` is the one that counts: The strict style has a rule of its own for it, which
 * would hold the message to another.
 *
 * @param {Record<string, unknown>} [rules]
 */
const withOneLength = (rules) =>
  rules && 'header-max-length' in rules && !('header-length' in rules) ? { ...rules, 'header-length': [0] } : rules;

export default async () => {
  const { commitMessage } = await readConfig();
  const { style, extends: own, ...settings } = typeof commitMessage === 'object' ? commitMessage : {};

  // Sets of rules of the project's own stand in for Solo's, or go over the style it names too.
  const sets =
    own === undefined ? [] : /** @type {string[]} */ ([own].flat()).map((name) => inProject(name, 'config') ?? name);
  const base = style ?? (own === undefined ? 'strict' : undefined);

  // What is given here goes over what a set says, so that has to come along.
  const { ignores, defaultIgnores } = { ...Object.assign({}, ...(await loadSets(sets))), ...settings };

  const rules = {
    ...(base ? { [BREAKING]: [2, 'always'] } : {}),
    ...(base === 'strict' ? withOneLength(settings.rules) : settings.rules),
  };
  const skipped = skipsBreaking();
  /** @type {any[]} */
  const plugins = await Promise.all([settings.plugins ?? []].flat().map(load));

  return {
    formatter: fileURLToPath(new URL('message-report.js', import.meta.url)),
    ...settings,
    // A project that sets this chooses the list of commitlint, or none.
    defaultIgnores: defaultIgnores ?? false,
    ignores: [...(ignores ?? []), ...(defaultIgnores === undefined ? [leaves(base === 'strict')] : [])],
    rules,
    plugins: [
      ...plugins,
      {
        rules: {
          [BREAKING]: (/** @type {{ raw?: string }} */ { raw = '' }) => [
            skipped || !misformsBreaking(raw),
            'write "BREAKING CHANGE: ..." in capitals, with a colon and what breaks',
          ],
        },
      },
    ],
    extends: [...(base ? [STYLES[base]] : []), ...sets],
  };
};

// The config commitlint is run with: `solo.config.js` in commitlint's own terms. It lives in
// this package so that what it extends is found here, not in the project.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readConfig } from './config.js';

/** @type {Record<string, string>} */
const STYLES = {
  conventional: '@commitlint/config-conventional',
  radar: '@tedem/commitlint-plugin-radar/config',
  strict: '@tedem/commitlint-plugin-radar/config/strict',
};

/** Solo's own rule, beside those of the sets. */
const BREAKING = 'breaking-change-form';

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

/**
 * Where a package or a file named in the config is, for the project that installed it:
 * commitlint would look beside itself.
 *
 * @param {string} name @param {'config' | 'plugin'} kind For the short names commitlint takes: "x" and "@me/x".
 */
function inProject(name, kind) {
  const { resolve } = createRequire(join(process.cwd(), 'package.json'));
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

  if (style !== undefined && !Object.hasOwn(STYLES, style)) {
    throw new Error(`commitMessage.style is ${style}, not one of: ${Object.keys(STYLES).join(', ')}`);
  }

  // Sets of rules of the project's own stand in for Solo's, or go over the style it names too.
  const sets =
    own === undefined ? [] : /** @type {string[]} */ ([own].flat()).map((name) => inProject(name, 'config') ?? name);
  const base = style ?? (own === undefined ? 'strict' : undefined);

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

// The config commitlint is run with: `solo.config.js` in commitlint's own terms. It lives in
// this package so that what it extends is found here, not in the project.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import radar from '@tedem/commitlint-plugin-radar';
import { readConfig } from './config.js';

/** @type {Record<string, string>} */
const STYLES = {
  conventional: '@commitlint/config-conventional',
  radar: '@tedem/commitlint-plugin-radar/config',
  strict: '@tedem/commitlint-plugin-radar/config/strict',
};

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

/** A plugin named in the config. One that is not there is left to commitlint, which says so. @param {unknown} plugin */
async function load(plugin) {
  const path = typeof plugin === 'string' ? inProject(plugin, 'plugin') : undefined;

  if (path === undefined) {
    return plugin;
  }

  const found = await import(pathToFileURL(path).href);

  return found.default ?? found;
}

/**
 * A length set for `header-max-length` is the one that counts: the strict style has a rule of its own for it, which
 * would hold the message to another. An older radar doesn't know that rule, and commitlint refuses one it doesn't know.
 *
 * @param {Record<string, unknown>} [rules]
 */
const withOneLength = (rules) =>
  rules && 'header-max-length' in rules && !('header-length' in rules) && 'header-length' in radar.rules
    ? { ...rules, 'header-length': [0] }
    : rules;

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

  const rules = base === 'strict' ? withOneLength(settings.rules) : settings.rules;

  return {
    formatter: fileURLToPath(new URL('message-report.js', import.meta.url)),
    ...settings,
    ...(rules ? { rules } : {}),
    ...(settings.plugins ? { plugins: await Promise.all([settings.plugins].flat().map(load)) } : {}),
    extends: [...(base ? [STYLES[base]] : []), ...sets],
  };
};

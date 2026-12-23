// Runs textlint, by its engine: the package `textlint` itself is a command with a server in it that Solo has no use for.
import { basename, dirname, resolve } from 'node:path';
import { loadConfig } from '@textlint/config-loader';
import { TextlintKernel } from '@textlint/kernel';
import patternRule from '@textlint-rule/textlint-rule-pattern';
import markdown from '@textlint/textlint-plugin-markdown';
import plain from '@textlint/textlint-plugin-text';
// @ts-expect-error -- It has no types.
import comments from 'textlint-filter-rule-comments';

/** @typedef {{ name: string, message: string, line: number, range: readonly [number, number], warns: boolean, fix?: { range: readonly [number, number], text: string } }} Message */

/**
 * What a package exports: older ones are written in CommonJS and have it one level down.
 *
 * @param {any} loaded
 */
const moduleOf = (loaded) => loaded.default ?? loaded;

const MARKDOWN = /^\.(?:md|markdown|mdown|mkdn?|mdwn|mkdown|mdx)$/;

/** Texts of others, addresses, and words that are spoken of as words. Code is left out by the rule itself. */
const NOT_READ = ['BlockQuote', 'Link', 'LinkReference', 'Definition', 'Emphasis'];

const plugins = [
  { pluginId: '@textlint/textlint-plugin-markdown', plugin: moduleOf(markdown), options: true },
  { pluginId: '@textlint/textlint-plugin-text', plugin: moduleOf(plain), options: true },
];

const kernel = new TextlintKernel();

/**
 * The rules, filters and plugins of the project's own config.
 *
 * @param {string} rc
 */
async function readOwn(rc) {
  const loaded = await loadConfig({
    cwd: process.cwd(),
    // The one in package.json is found from the folder.
    ...(basename(rc) === 'package.json' ? {} : { configFilePath: resolve(rc) }),
    node_modulesDir: resolve('node_modules'),
  });

  if (loaded.ok) {
    return { ...loaded.config, configBaseDir: dirname(loaded.configFilePath) };
  }

  const missing = loaded.error.errors.flatMap(({ message }) => {
    const [, kind = '', name = ''] =
      /textlint's (filter rule|rule|plugin|preset) module: "([^"]+)" is not found/.exec(message) ?? [];
    const prefix = `textlint-${kind.replace(' ', '-').replace('preset', 'rule')}-`;

    return name
      ? [/^@[^/]+\/.*textlint-|^textlint-/.test(name) ? name : name.replace(/^(@[^/]+\/)?/, `$1${prefix}`)]
      : [];
  });

  throw new Error(
    missing.length > 0
      ? `${rc} names rules that are not installed. Install them:\nnpm install --save-dev ${[...new Set(missing)].join(' ')}`
      : `${rc} cannot be read: ${loaded.error.errors.map(({ message }) => message).join('\n')}`,
  );
}

/** @type {Map<string, ReturnType<typeof readOwn>>} */
const own = new Map();

/** @param {string} rc */
function ownConfig(rc) {
  const known = own.get(rc) ?? readOwn(rc);
  own.set(rc, known);

  return known;
}

/**
 * A pattern as textlint takes it: it adds "g" and "u", and with "u" only what has a meaning may have a backslash.
 *
 * @param {RegExp} pattern
 */
const asText = ({ source, flags }) =>
  `/${source.replace(/\\([\s\S])/g, (escape, sign) => (/[\w^$\\.*+?()[\]{}|/-]/.test(sign) ? escape : sign))}/${flags.replace(/[gu]/g, '')}`;

/**
 * What textlint finds in a text.
 *
 * @param {{ path: string, extension: string, text: string }} file
 * @param {Record<string, import('./text-checks.js').TextCheck>} checks @param {string} rc The project's own config, or an empty string.
 * @returns {Promise<Message[]>}
 */
export async function lint({ path, extension, text }, checks, rc) {
  const { rules = [], filterRules = [], ...more } = rc ? await ownConfig(rc) : {};
  const { messages } = await kernel.lintText(text, {
    filePath: path,
    // A plugin of the project's own may read other kinds of files. Without one they are plain text.
    ext: MARKDOWN.test(extension) ? '.md' : 'plugins' in more && more.plugins.length > 0 ? extension : '.txt',
    ...more,
    plugins: [...plugins, ...('plugins' in more ? more.plugins : [])],
    filterRules: [
      { ruleId: 'comments', rule: moduleOf(comments), options: true },
      ...filterRules.filter(({ ruleId }) => ruleId !== 'comments'),
    ],
    rules: [
      ...Object.entries(checks).map(([name, { pattern, english }]) => ({
        ruleId: name,
        rule: moduleOf(patternRule),
        options: {
          patterns: [pattern].flat().map((one) => ({
            pattern: asText(one),
            message: name,
            allowNodeTypes: english ? NOT_READ : [],
          })),
        },
      })),
      ...rules.filter(({ ruleId }) => !Object.hasOwn(checks, ruleId)),
    ],
  });

  return messages.map(({ ruleId, message, loc, range, severity, fix }) => ({
    name: ruleId,
    message,
    line: loc.start.line,
    range,
    warns: severity === 1,
    fix,
  }));
}

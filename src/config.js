import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isPlain, wrongSettings } from './settings.js';

/** @typedef {import('../types/index.js').SoloConfig} SoloConfig */

/** The second is for a project whose package.json says `"type": "commonjs"`: There, a `.js` file takes no `import`. */
const CONFIG_FILES = ['solo.config.js', 'solo.config.mjs'];

/** The config file the project has, or an empty string. */
export const foundConfig = (cwd = process.cwd()) => CONFIG_FILES.find((name) => existsSync(join(cwd, name))) ?? '';

/** The name for a new one. @param {{ type?: string }} manifest */
export const newConfig = ({ type }) => CONFIG_FILES[type === 'commonjs' ? 1 : 0];

/** Whether the messages are held to the strict style, which is the one without a setting. @param {SoloConfig} config */
export const isStrict = ({ commitMessage = true }) =>
  commitMessage === true ||
  (commitMessage !== false && (commitMessage.style ?? (commitMessage.extends ? '' : 'strict')) === 'strict');

/** What package.json says of its `.js` files. @param {string} cwd */
function typeOf(cwd) {
  try {
    return JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).type;
  } catch {
    return undefined;
  }
}

/**
 * Reads `solo.config.js` in `cwd`, where Git runs hooks: the top of the repository. Without
 * the file everything keeps its default. A setting Solo doesn't know is an error, so a typo doesn't
 * turn a check off unseen.
 *
 * @param {string} [cwd]
 * @returns {Promise<SoloConfig>}
 */
export async function readConfig(cwd = process.cwd()) {
  const name = foundConfig(cwd);

  if (name === '') {
    return {};
  }

  if (
    name.endsWith('.js') &&
    typeOf(cwd) === 'commonjs' &&
    /^\s*(?:import|export)\b/m.test(readFileSync(join(cwd, name), 'utf8'))
  ) {
    throw new Error(
      `${name} uses import and export, which package.json turns off with "type": "commonjs". Rename it to ${CONFIG_FILES[1]}`,
    );
  }

  // It may be a promise, as from an async function: Then what comes of it is the config.
  const config = await (await import(pathToFileURL(join(cwd, name)).href)).default;

  if (!isPlain(config)) {
    throw new Error(`${name} must export a plain object by default`);
  }

  if ('agents' in config) {
    throw new Error(`Solo has no setting for agents anymore. Take it out of ${name}`);
  }

  const wrong = wrongSettings(config);

  if (wrong.length > 0) {
    throw new Error([`${name} has ${wrong.length === 1 ? 'a mistake' : 'mistakes'}:`, ...wrong].join('\n'));
  }

  return config;
}

/**
 * Whether commands that pass show what they print too. `SOLO_OUTPUT` is for one person or one
 * run, over the project's setting.
 *
 * @param {SoloConfig} config
 */
export function showsAll({ output = 'failed' }) {
  const value = process.env.SOLO_OUTPUT || output;

  if (value !== 'failed' && value !== 'all') {
    throw new Error(`SOLO_OUTPUT is "${value}", not "failed" or "all"`);
  }

  return value === 'all';
}

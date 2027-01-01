// Which texts are checked, and what is said of them. textlint itself is loaded only when there is one to read.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import picomatch from 'picomatch';
import { ALLOW, matcher } from './checks.js';
import { addedLines, changedPaths } from './diff.js';
import { askGit, gitBytes } from './git.js';

/**
 * @typedef {import('../types/index.js').SoloConfig} SoloConfig
 * @typedef {import('./text-checks.js').TextCheck} TextCheck
 * @typedef {Partial<TextCheck> & { house?: import('./text-checks.js').HouseCheck, ignore?: (string | RegExp)[] }} Check A pattern, or a rule of the house style.
 * @typedef {{ path: string, text: string, lines?: Set<number>, unread?: boolean }} Text `lines` are those that count; all when there are none. `unread`: It isn't in UTF-8.
 * @typedef {{ name: string, text: string, hint: string, stops: boolean, fix?: { range: readonly [number, number], text: string } }} Found
 */

const FILES = ['*.md', '*.markdown', '*.txt'];

/** Written by others, kept as they are for a test, or read by programs. */
const NO_TEXT = [
  '**/{vendor,node_modules,third_party,fixtures,__fixtures__,__snapshots__,snapshots,testdata}/**',
  '{LICENSE,LICENCE,COPYING,NOTICE,UNLICENSE}*',
  '{robots,ads,app-ads,requirements*,constraints*,CMakeLists}.txt',
];

/** Where textlint looks for the config of a project. */
const RC_FILES = ['', '.json', '.yml', '.yaml', '.js', '.cjs', '.mjs'].map((ending) => `.textlintrc${ending}`);

/** The project's own config for textlint, or an empty string. */
export function foundTextlintrc(cwd = process.cwd()) {
  const file = RC_FILES.find((name) => existsSync(join(cwd, name)));

  if (file) {
    return file;
  }

  try {
    return JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).textlint ? 'package.json' : '';
  } catch {
    return '';
  }
}

/**
 * What the config asks for. A project with a config for textlint has made its choice: Solo's checks aren't added to
 * it unless they are asked for by name, and without a setting nothing runs, since the project runs textlint itself.
 *
 * @param {SoloConfig} config
 */
export function textSettings({ text: setting }) {
  const own = typeof setting === 'object' ? setting : {};
  const rc = own.textlintrc === false ? '' : typeof own.textlintrc === 'string' ? own.textlintrc : foundTextlintrc();
  const { style = 'basic' } = own;

  return {
    ...own,
    style,
    rc,
    on: setting !== false && (setting !== undefined || rc === ''),
    solo: rc === '' || own.style !== undefined || own.checks !== undefined,
  };
}

/** The paths among these that are texts to check. @param {SoloConfig} config @param {string[]} paths */
export function textPaths(config, paths) {
  const { on, files = FILES, ignore = [] } = textSettings(config);

  if (!on) {
    return [];
  }

  const isText = matcher(files);
  const isLeftOut = matcher([...NO_TEXT, ...ignore]);
  const inside = paths.filter((path) => isText(path) && !isLeftOut(path));

  if (inside.length === 0 || !existsSync('.textlintignore')) {
    return inside;
  }

  const isIgnored = picomatch(
    readFileSync('.textlintignore', 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '' && !line.trim().startsWith('#')),
    { dot: true },
  );

  return inside.filter((path) => !isIgnored(path));
}

/**
 * Reads the texts of files: those staged, or those of a commit. One in another encoding than UTF-8 is without its text,
 * since its letters can't be told.
 *
 * @param {string[]} paths @param {string} [from] What stands before the path, such as `HEAD:`; the files here without it.
 * @returns {Text[]}
 */
export const readTexts = (paths, from) =>
  paths.flatMap((path) => {
    /** @type {Buffer} */
    let bytes;

    try {
      bytes = from === undefined ? readFileSync(path) : gitBytes(['show', `${from}${path}`]);
    } catch {
      // Git lists it, but it is deleted here.
      return [];
    }

    try {
      // The mark some editors on Windows put first is left out.
      return [{ path, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }];
    } catch {
      return [{ path, text: '', unread: true }];
    }
  });

/** The languages that a file may be named after, where the name doesn't mean something else. */
const LANGUAGES =
  'ar|bg|bn|cs|da|de|el|es|et|fa|fi|fr|he|hi|hr|hu|ja|ko|lt|lv|ms|nb|nl|nn|pl|pt|ro|ru|sk|sl|sr|sv|ta|th|tr|uk|ur|vi|zh';
const OTHER_LANGUAGE = new RegExp(
  // `README.tr.md`, `README_tr-TR.md`, `docs/tr/page.md`. British English is another language here.
  String.raw`(?:^|[./_-])(?:(?:${LANGUAGES})(?:[-_][a-z]{2,4})?|en[-_]gb)(?=\.\w+$|\/)|\.(?:id|it|no)\.\w+$`,
  'i',
);

/** Short words of other languages that English doesn't have. */
const FOREIGN =
  /^(?:und|der|das|nicht|ist|ein|eine|les|des|est|une|dans|pour|que|para|los|una|del|het|een|och|att|som|ve|bir|bu|için|ile|il|di|che|não|uma|w|nie|jest)$/;

/** Whether a text is in English, by its name, what it says of itself, and its words. @param {Text} file */
function isEnglish({ path, text }) {
  const [, language] = /^---\r?\n(?:.*\r?\n)*?lang(?:uage)?: *["']?([\w-]+)/.exec(text) ?? [];

  if (OTHER_LANGUAGE.test(path) || (language && !/^en(?!-gb)/i.test(language))) {
    return false;
  }

  const words = text.replace(/```[\s\S]*?```|`[^`\n]*`/g, '').match(/[\p{L}'’]+/gu) ?? [];
  const letters = words.join('').replace(/['’]/g, '');
  const accented = letters.replace(/[a-z]/gi, '').length;
  const foreign = words.filter((word) => FOREIGN.test(word.toLowerCase())).length;

  return accented <= letters.length * 0.02 && (foreign < 2 || foreign <= words.length * 0.03);
}

/** What is written as it is on purpose: a quotation, up to the end of its paragraph, and an address on the web. */
const EXACT = /"(?:[^"\n]|\n(?!\s*\n))*"|“[^”]*”|\b[a-z][\w+.-]*:\/\/[^\s<>]+/gi;

/**
 * The message of a rule in two: what to do, and what comes behind the colon, such as the reason or the word.
 *
 * @param {string} message
 */
function split(message) {
  const [, said = message, hint = ''] =
    /^(write ['"] \(U\+\d+\), not .|(?:"[^"]*"|[^":])+): ([\s\S]+)$/.exec(message) ?? [];

  return { said, hint };
}

/**
 * Whether a text is in Azerbaijani, which has the letters that tell Turkish from others, and "ə" in many of its words
 * besides. One word with it, such as a name, says nothing.
 *
 * @param {string} text
 */
function isAzerbaijani(text) {
  const words = text.match(/\p{L}+/gu) ?? [];

  return words.filter((word) => /ə/i.test(word)).length > words.length * 0.1;
}

/**
 * The language that the house style is told: None where the config leaves it open, since the rules tell it themselves.
 * Only Azerbaijani is always told, which they take for Turkish.
 *
 * @param {Text} file @param {boolean | undefined} english What the config says of the file.
 */
const languageOf = ({ path, text }, english) =>
  english === undefined
    ? isAzerbaijani(text)
      ? 'other'
      : undefined
    : english
      ? 'en'
      : /(?:^|[./_-])tr(?:[-_][a-z]{2,4})?(?=\.\w+$|\/)/i.test(path) || (/[ğışİ]/.test(text) && !isAzerbaijani(text))
        ? 'tr'
        : 'other';

/**
 * A check a project writes in its config.
 *
 * @param {string} name @param {RegExp} pattern @param {import('../types/index.js').TextCheckConfig} setting
 * @returns {Check}
 */
function ownCheck(name, pattern, { message, replace }) {
  const once = new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''));

  return {
    pattern,
    say: () => message ?? `there is something "${name}" looks for`,
    // What stands around it isn't seen here, so a pattern that asks for it takes the text as it is.
    ...(replace === undefined ? {} : { write: (found) => (once.test(found) ? found.replace(once, replace) : replace) }),
  };
}

/** The project's checks, by name. @param {ReturnType<typeof textSettings>} settings @returns {Promise<Record<string, Check>>} */
async function checksOf({ solo, style, checks: own = {} }) {
  const { BASIC, STRICT } = await import('./text-checks.js');
  /** @type {Record<string, Check>} */
  const known = {
    ...BASIC,
    ...Object.fromEntries(Object.entries(STRICT).map(([name, house]) => [name, { house }])),
  };
  /** @type {Record<string, Check>} */
  const checks = !solo ? {} : style === 'strict' ? { ...known } : { ...BASIC };

  for (const [name, setting] of Object.entries(own)) {
    const level = typeof setting === 'object' ? setting.level : setting === true ? undefined : setting;

    if (level === false) {
      delete checks[name];
      continue;
    }

    checks[name] = {
      ...(typeof setting === 'object' && setting.pattern ? ownCheck(name, setting.pattern, setting) : known[name]),
      ...(typeof setting === 'object' && setting.ignore ? { ignore: setting.ignore } : {}),
      ...(level ? { level } : {}),
    };
  }

  return checks;
}

/**
 * Checks texts.
 *
 * @param {SoloConfig} config @param {Text[]} files
 * @returns {Promise<Found[]>}
 */
export async function checkTexts(config, files) {
  if (files.length === 0) {
    return [];
  }

  const settings = textSettings(config);
  const checks = await checksOf(settings);
  const { lint } = await import('./textlint.js');
  const { english: chosen } = settings;
  const isChosen = Array.isArray(chosen) ? matcher(chosen) : undefined;
  /** @type {Found[]} */
  const all = files
    .filter(({ unread }) => unread)
    .map(({ path }) => ({
      name: 'encoding',
      text: `${path} isn't in UTF-8, so nothing in it was checked`,
      hint: 'Save it in UTF-8, or add it to text.ignore.',
      stops: false,
    }));

  for (const { path, text, lines } of files.filter(({ unread }) => !unread)) {
    const said = isChosen ? isChosen(path) : typeof chosen === 'boolean' ? chosen : undefined;
    const english = said ?? isEnglish({ path, text });
    const mine = Object.fromEntries(Object.entries(checks).filter(([, check]) => english || !check.english));
    const messages = await lint(
      { path: resolve(path), extension: extname(path), text, language: languageOf({ path, text }, said) },
      mine,
      settings.rc,
    );
    const kept = [...text.matchAll(EXACT)].map(({ index, 0: { length } }) => [index, index + length]);
    const rows = text.split('\n');
    const order = Object.keys(mine);
    /** Where something is said already: "10-11 AM" is one problem, not two. @type {(readonly [number, number])[]} */
    const taken = [];
    /** @type {(Found & { line: number })[]} */
    const here = [];

    for (const message of messages.sort((one, other) => order.indexOf(one.name) - order.indexOf(other.name))) {
      const { name } = message;

      // A rule of the project's own reads the file as textlint has it.
      if (!Object.hasOwn(mine, name)) {
        here.push({
          line: message.line,
          name,
          text: `${message.message} in ${path}:${message.line}`,
          hint: '',
          stops: !message.warns,
          fix: message.fix,
        });
        continue;
      }

      const check = mine[name];
      const found = text.slice(...message.range).replace(/[^\S\uFEFF]+/g, ' ');
      const right = check.write?.(found);
      const { said, hint } = check.house
        ? split(message.message)
        : {
            said:
              right === undefined ? check.say?.(found) : right === found ? null : `write "${right}", not "${found}"`,
            hint: check.hint ?? '',
          };

      if (!said) {
        continue;
      }

      const { range } = message;
      const [from, to] = range;
      const fix = check.house ? message.fix : right === undefined ? undefined : { range, text: right };
      const line = text.slice(0, from).split('\n').length;
      const last = line + text.slice(from, to).split('\n').length - 1;
      const overlaps = (/** @type {readonly number[]} */ [start, end]) => start < to && from < end;

      if (
        rows.slice(line - 1, last).some((row) => row.includes(ALLOW)) ||
        (lines && !rows.some((_, index) => index + 1 >= line && index + 1 <= last && lines.has(index + 1))) ||
        // A letter that is broken inside a quotation is as wrong as outside of it; a word there is quoted.
        (check.english && kept.some(overlaps)) ||
        (check.ignore ?? []).some((one) => found.search(one) !== -1) ||
        taken.some(overlaps)
      ) {
        continue;
      }

      taken.push(range);
      here.push({
        line,
        name,
        text: `${said} in ${path}:${line}`,
        hint,
        stops: check.house ? !message.warns : check.level !== 'warn',
        ...(fix ? { fix } : {}),
      });
    }

    all.push(
      ...here
        .sort((one, other) => one.line - other.line)
        .map(({ text, hint, name, stops, fix }) => ({ text, hint, name, stops, fix })),
    );
  }

  return all;
}

/**
 * Corrects what can be corrected without a person, and writes the files.
 *
 * @param {SoloConfig} config @param {string[]} paths
 * @returns {Promise<string[]>} The files that changed.
 */
export async function fixTexts(config, paths) {
  /** @type {string[]} */
  const changed = [];

  for (const { path, text: before } of readTexts(paths).filter(({ unread }) => !unread)) {
    let text = before;

    // What one correction makes may be found again: "3pm" in a list of times.
    for (let round = 0; round < 3; round += 1) {
      let start = text.length;
      let after = text;
      const fixes = (await checkTexts(config, [{ path, text }])).flatMap(({ fix }) => (fix ? [fix] : []));

      for (const { range, text: right } of fixes.sort((one, other) => other.range[0] - one.range[0])) {
        // One that overlaps the last waits for the next round.
        if (range[1] <= start) {
          after = after.slice(0, range[0]) + right + after.slice(range[1]);
          [start] = range;
        }
      }

      if (after === text) {
        break;
      }

      text = after;
    }

    if (text !== before) {
      const mark = readFileSync(path).subarray(0, 3).toString('hex') === 'efbbbf' ? '\uFEFF' : '';
      writeFileSync(path, `${mark}${text}`);
      changed.push(path);
    }
  }

  return changed;
}

/** How long the paths for one command may be together: Windows takes 32,767 characters for all of it. */
const ROOM = 20_000;

/** Paths in groups that fit in one command each. @param {string[]} paths */
function inGroups(paths) {
  /** @type {string[][]} */
  const groups = [];
  let room = 0;

  for (const path of paths) {
    if (path.length > room) {
      groups.push([]);
      room = ROOM;
    }

    groups[groups.length - 1].push(path);
    room -= path.length + 1;
  }

  return groups;
}

/**
 * The texts a commit or a range of commits changes, with the lines it adds.
 *
 * @param {SoloConfig} config
 * @param {string[]} [diff] For `git diff`; what is staged unless given.
 * @param {string} [from] What stands before a path to read it, such as `HEAD:`.
 */
export function changedTexts(config, diff = ['--cached'], from = ':0:') {
  const paths = textPaths(config, changedPaths(diff));

  if (paths.length === 0) {
    return [];
  }

  /** The lines of each text. @type {Map<string, Set<number>>} */
  const added = new Map(paths.map((path) => [path, new Set()]));

  for (const some of inGroups(paths.map((path) => `:(top,literal)${path}`))) {
    for (const { path, line } of addedLines([...diff, '--', ...some])) {
      added.get(path)?.add(line);
    }
  }

  return readTexts(paths, from).map((file) => ({ ...file, lines: added.get(file.path) ?? new Set() }));
}

/** All texts of the project that Git doesn't ignore. @param {SoloConfig} config */
export const allTexts = (config) =>
  textPaths(config, [
    ...new Set(askGit('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0')),
  ]).filter((path) => existsSync(path));

// The checks of texts, by name. textlint finds what they look for: each is a pattern for a rule it has already.
import * as radar from '@tedem/commitlint-plugin-radar';

/** Version 0.1.1 has fewer of these: what it lacks is left out here. @type {any} */
const { defaults, britishProblem, commaProblem, numberProblem } = radar;

/**
 * `write` gives the right form of what is found; one that is right already is no problem. `say` is for a problem
 * without one, or null for none. `english` is for a check that reads English only.
 *
 * @typedef {object} TextCheck
 * @property {RegExp | RegExp[]} pattern
 * @property {(found: string) => string} [write]
 * @property {(found: string) => string | null} [say]
 * @property {string} [hint]
 * @property {boolean} [english]
 * @property {import('../types/index.js').Level} [level] `stop` unless set.
 */

/** Scripts written without spaces, where a zero-width one shows where a line may break. */
const UNSPACED = String.raw`[\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}\p{scx=Tibetan}\p{scx=Javanese}\p{scx=Balinese}]`;

const code = (/** @type {string} */ found) =>
  `U+${(found.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * What everyone agrees is a mistake. On unless a project turns it off, so nothing that may be right belongs here.
 *
 * @type {Record<string, TextCheck>}
 */
export const BASIC = {
  // Only words that never stand twice, so no "had had" and no "that that". Two capitals are a name, such as "The The".
  repeatedWords: {
    pattern:
      /(?<![\w'’-])(?:[Tt]he\s+the|[Aa]nd\s+and|[Oo]ur\s+our|[Yy]our\s+your|[Tt]heir\s+their|[Aa]n\s+an|a\s+a(?=\s+[a-z]{2}))(?![\w'’-])/g,
    write: (found) => found.split(' ', 1)[0],
    english: true,
  },
  // The joiners U+200C and U+200D stay: emoji and many scripts need them.
  invisible: {
    pattern: new RegExp(String.raw`(?<!${UNSPACED})\u200B(?!${UNSPACED})|[\u2060\uFEFF]`, 'gu'),
    say: (found) => `there is an invisible character, ${code(found)},`,
    hint: 'Delete it. If it is meant, write it so that it can be seen, such as "&#x200B;" in Markdown.',
  },
  // Tabs, line ends, and the page breaks of old text files are no mistake.
  control: {
    // eslint-disable-next-line no-control-regex -- They are what it looks for.
    pattern: /[\u0001-\u0008\u000B\u000E-\u001F\u007F-\u0084\u0086-\u009F]/g,
    say: (found) => `there is a control character, ${code(found)},`,
    hint: 'Delete it: it cannot be seen, and comes from a terminal or a broken copy.',
  },
  broken: {
    pattern: /[\uFFFD\uFFFE\uFFFF]+/g,
    say: (found) => `there is a broken character, ${code(found)},`,
    hint: 'A letter was lost when the text was saved or copied. Write it again.',
  },
};

/** The kinds of radar's `writing-style` that hold for documentation as they do for commit messages. */
const SHARED = [
  'timeRanges',
  'noon',
  'times',
  'minutes',
  'days',
  'years',
  'decades',
  'ordinals',
  'millions',
  'percentages',
  'abbreviations',
  'examples',
  'explanations',
  'ok',
  'contractions',
  'unusualContractions',
  'dashes',
  'ranges',
  'ellipses',
];

const MONTHS = 'January February March April May June July August September October November December'.split(' ');

/** Months are shortened in commit messages only. @param {string} text */
const wholeMonth = (text) =>
  text.replace(
    /\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)t?\b\.?/,
    (_, short) => MONTHS.find((month) => month.startsWith(short)) ?? short,
  );

/**
 * The kinds of the radar that is installed. Version 0.1.1 has none yet.
 *
 * @type {Record<string, { pattern: RegExp, write: (found: string, options?: { dates?: boolean }) => string }>}
 */
const STYLE = defaults.STYLE ?? {};

/** For what radar reads in whole sentences. */
const SENTENCE = /[^\s.!?](?:[^.!?]|[.!?](?!\s))*[.!?]?/g;

/**
 * The house style, over the basic checks: what radar looks for in commit messages, by the same names.
 *
 * @type {Record<string, TextCheck>}
 */
export const STRICT = {
  ...Object.fromEntries(
    SHARED.filter((kind) => Object.hasOwn(STYLE, kind)).map((kind) => [
      kind,
      {
        pattern: STYLE[kind].pattern,
        write: (/** @type {string} */ found) =>
          kind === 'days' || kind === 'years'
            ? wholeMonth(STYLE[kind].write(found, { dates: false }))
            : STYLE[kind].write(found),
        english: true,
      },
    ]),
  ),
  months: {
    pattern: /\b(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b\.?(?=\s\d{1,2}\b|\s\d{4}\b)/g,
    write: wholeMonth,
    english: true,
  },
  americanEnglish: {
    pattern: defaults.BRITISH,
    say: (found) => britishProblem(found),
    english: true,
  },
  // These two are guesses from the words, so they only warn, as in radar's strict preset.
  ...(numberProblem
    ? {
        numbersInWords: {
          pattern: SENTENCE,
          say: (/** @type {string} */ found) => numberProblem(found),
          english: true,
          level: 'warn',
        },
      }
    : {}),
  ...(commaProblem
    ? {
        serialComma: {
          pattern: SENTENCE,
          say: (/** @type {string} */ found) => commaProblem(found),
          english: true,
          level: 'warn',
        },
      }
    : {}),
};

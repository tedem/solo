// The checks of texts, by name. textlint finds what they look for: Each is a pattern for a rule it has already, or a rule
// of radar's preset.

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
const UNSPACED = String.raw`[\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}\p{scx=Tibetan}\p{scx=Javanese}\p{scx=Balinese}\p{scx=Han}\p{scx=Hira}\p{scx=Kana}]`;

/** A place where a line may break. Beside a script without spaces it is meant, also with a tag or a name between. */
export const ZERO_WIDTH_SPACE = String.raw`\u200B(?<!${UNSPACED}[^\n]{0,80}\u200B)(?![^\n]{0,80}${UNSPACED})`;

/** How a character is named that can't be seen. @param {string} found */
export const codePoint = (found) => `U+${(found.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;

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
    write: (found) => found.split(/\s+/, 1)[0],
    english: true,
  },
  // The joiners U+200C and U+200D stay: Emoji and many scripts need them.
  invisible: {
    pattern: new RegExp(`${ZERO_WIDTH_SPACE}|[\\u2060\\uFEFF]`, 'gu'),
    say: (found) => `there is an invisible character, ${codePoint(found)},`,
    hint: 'Delete it. If it is meant, write it so that it can be seen, such as "&#x200B;" in Markdown.',
  },
  // Tabs, line ends, and the page breaks of old text files are no mistake.
  control: {
    // eslint-disable-next-line no-control-regex -- They are what it looks for.
    pattern: /[\u0001-\u0008\u000B\u000E-\u001F\u007F-\u0084\u0086-\u009F]/g,
    say: (found) => `there is a control character, ${codePoint(found)},`,
    hint: "Delete it: It can't be seen, and comes from a terminal or a broken copy.",
  },
  broken: {
    pattern: /[\uFFFD\uFFFE\uFFFF]+/g,
    say: (found) => `there is a broken character, ${codePoint(found)},`,
    hint: 'A letter was lost when the text was saved or copied. Write it again.',
  },
};

/**
 * The house style, over the basic checks: the rules of radar's preset for textlint, by the names they have here. A rule
 * with parts, such as `writing-style`, has a check for each. Of two that find the same place, the first one counts.
 *
 * @typedef {{ rule: import('@tedem/textlint-rule-preset-radar').RuleName, part?: string }} HouseCheck
 * @type {Record<string, HouseCheck>}
 */
export const STRICT = {
  ...Object.fromEntries(
    [
      'timeRanges',
      'noon',
      'times',
      'minutes',
      'days',
      'years',
      'months',
      'decades',
      'ordinals',
      'millions',
      'thousands',
      'decimals',
      'percentages',
      'abbreviations',
      'plurals',
      'examples',
      'explanations',
      'ok',
      'contractions',
      'unusualContractions',
      'ranges',
      'dashes',
      'ellipses',
      'quotes',
    ].map((part) => [part, { rule: /** @type {const} */ ('writing-style'), part }]),
  ),
  americanEnglish: { rule: 'american-english' },
  namesSpelledByMakers: { rule: 'names-spelled-by-makers' },
  numbersInWords: { rule: 'numbers-in-words' },
  serialComma: { rule: 'serial-comma' },
  capitalAfterColon: { rule: 'capital-after-colon' },
  joinedSentences: { rule: 'joined-sentences' },
  quotationMarks: { rule: 'quotation-marks' },
  possessives: { rule: 'possessives' },
  listItemPeriods: { rule: 'list-item-periods' },
  headingCapitals: { rule: 'heading-capitals' },
  figureAtStart: { rule: 'figure-at-start' },
  turkishComma: { rule: 'turkish-comma' },
};

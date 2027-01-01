// What each setting of `solo.config.js` may be. A name or a value Solo doesn't know is said at once: Passed over, it
// would leave a check off, or weaker than the project thinks.
import { LEFTOVERS, SECRETS, SIZE } from './checks.js';
import { BASIC, STRICT } from './text-checks.js';

/**
 * What a value may be. `inside` looks further into one that fits: at the settings of an object, or the entries of a list.
 *
 * @typedef {{ what: string, fits: (value: any) => boolean, inside?: (value: any, path: string) => string[] }} Kind
 */

/**
 * One kind for each setting of a type in `types/index.d.ts`, so that the type check finds one that is missing here.
 *
 * @template T @typedef {{ [Key in keyof Required<T>]: Kind[] }} Kinds
 */

/** @param {string[]} parts */
const either = (parts) =>
  parts.length < 3 ? parts.join(' or ') : `${parts.slice(0, -1).join(', ')}, or ${parts[parts.length - 1]}`;

/**
 * Whether it is an object as written with braces. What a `Map`, a promise, or an instance of a class holds wouldn't be
 * seen as settings.
 *
 * @param {any} value
 */
export const isPlain = (value) =>
  value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));

/** Any object but a list, for what goes on to another tool. @param {unknown} value */
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The most characters shown of a value. */
const ROOM = 60;

/** A value as it stands in the config, as far as that is short. @param {unknown} value */
function shown(value) {
  if (Array.isArray(value)) {
    return 'a list';
  }

  if (typeof value === 'function') {
    return 'a function';
  }

  if (isObject(value) && !(value instanceof RegExp)) {
    return isPlain(value) ? 'an object' : 'an object of another kind';
  }

  const text = typeof value === 'string' ? JSON.stringify(value) : String(value);

  return text.length > ROOM ? `${text.slice(0, ROOM)}...` : text;
}

/** The path of a setting. A name that is no word is in quotes, as in the config. @param {string} path @param {string} key */
const under = (path, key) =>
  /^[\w$]+$/.test(key) ? (path ? `${path}.${key}` : key) : `${path}[${JSON.stringify(key)}]`;

/** What is wrong with a value. @param {Kind[]} kinds @param {unknown} value @param {string} path */
function wrongWith(kinds, value, path) {
  const kind = kinds.find(({ fits }) => fits(value));

  return kind
    ? (kind.inside?.(value, path) ?? [])
    : [`${path} is ${shown(value)}, not ${either(kinds.map(({ what }) => what))}`];
}

/** Just these values. @param {(string | boolean | number)[]} values @returns {Kind[]} */
const only = (...values) => values.map((one) => ({ what: shown(one), fits: (value) => value === one }));

const FLAG = only(true, false);
const OFF = only(false);
/** @type {Kind} */
const TEXT = { what: 'a string', fits: (value) => typeof value === 'string' };
/** @type {Kind} */
const GLOB = { what: 'a glob', fits: (value) => typeof value === 'string' && value !== '' };
/** @type {Kind} */
const COMMAND = { what: 'a command', fits: (value) => typeof value === 'string' && value.trim() !== '' };
/** @type {Kind} */
const PATTERN = { what: 'a regular expression', fits: (value) => value instanceof RegExp };
/** @type {Kind} */
const MAKER = { what: 'a function', fits: (value) => typeof value === 'function' };
/** @type {Kind} */
const WORDS = { what: 'a number of words such as 5', fits: (value) => Number.isInteger(value) && value > 0 };
/** @type {Kind} */
const BYTES = {
  what: 'a size such as "5 MB"',
  fits: (value) => ['string', 'number'].includes(typeof value) && SIZE.test(`${value}`),
};
const LEVEL = only('stop', 'warn', false);

/** @param {string} what @param {...Kind} kinds @returns {Kind} */
const list = (what, ...kinds) => ({
  what: `a list of ${what}`,
  fits: Array.isArray,
  inside: (values, path) =>
    [...values].flatMap((/** @type {unknown} */ value, /** @type {number} */ index) =>
      wrongWith(kinds, value, `${path}[${index}]`),
    ),
});

const GLOBS = list('globs', GLOB);
const TEXTS = list('strings', TEXT);
const NAMES = list('globs and regular expressions', GLOB, PATTERN);

/**
 * An object whose names the project chooses. `known` is for those that turn off one of Solo's own, which has to be there.
 *
 * @param {string} what @param {Kind[]} kinds @param {{ names: string[], takesNew: (value: any) => boolean }} [known]
 * @returns {Kind}
 */
const byName = (what, kinds, known) => ({
  what: `an object with ${what} by name`,
  fits: isPlain,
  inside: (values, path) =>
    Object.entries(values).flatMap(([name, value]) => {
      const wrong = wrongWith(kinds, value, under(path, name));

      return wrong.length === 0 && known && !known.names.includes(name) && !known.takesNew(value)
        ? [`${path} has nothing named ${name} (known: ${known.names.join(', ')})`]
        : wrong;
    }),
});

/**
 * An object of settings. One that is `undefined` counts as not set.
 *
 * @param {Record<string, Kind[]>} kinds @param {string[]} [needed] @returns {Kind}
 */
const object = (kinds, needed = []) => ({
  what: 'an object with settings',
  fits: isPlain,
  inside: (values, path) => [
    ...needed.filter((key) => values[key] === undefined).map((key) => `${path} needs ${key}`),
    ...Object.entries(values).flatMap(([key, value]) =>
      !Object.hasOwn(kinds, key)
        ? [`unknown key: ${under(path, key)} (known: ${Object.keys(kinds).join(', ')})`]
        : value === undefined
          ? []
          : wrongWith(kinds[key], value, under(path, key)),
    ),
  ],
});

const IGNORE = /** @satisfies {Kinds<import('../types/index.js').IgnoreConfig>} */ ({ ignore: [GLOBS] });

/** A rule of commitlint. What it takes as its value is up to the rule. @type {Kind[]} */
const RULE = [
  {
    what: 'a list such as [2, "always"]',
    fits: Array.isArray,
    inside: ([level, condition = 'always', , ...more], path) => [
      ...wrongWith(only(0, 1, 2), level, `${path}[0]`),
      ...wrongWith(only('always', 'never'), condition, `${path}[1]`),
      ...(more.length > 0 ? [`${path} has more than a level, a condition, and a value`] : []),
    ],
  },
  MAKER,
];

/** @type {Kind} */
const PLUGIN = {
  what: 'an object with rules',
  fits: isObject,
  inside: ({ rules }, path) => (isObject(rules) ? [] : [`${path} needs rules`]),
};

/** What is in it is left to commitlint. @type {Kind} */
const OBJECT = { what: 'an object', fits: isObject };

const COMMIT_MESSAGE = /** @satisfies {Kinds<import('../types/index.js').CommitMessageConfig>} */ ({
  style: only('conventional', 'radar', 'strict'),
  extends: [TEXT, TEXTS],
  rules: [byName('rules', RULE)],
  plugins: [TEXT, list('names and plugins', TEXT, PLUGIN), PLUGIN],
  ignores: [list('functions', MAKER)],
  defaultIgnores: FLAG,
  helpUrl: [TEXT],
  formatter: [TEXT],
  parserPreset: [TEXT, OBJECT, MAKER],
  prompt: [OBJECT],
  $schema: [TEXT],
});

/** A task of lint-staged, which may hold more. @type {Kind} */
const TASK = {
  what: 'an object with title and task',
  fits: isObject,
  inside: ({ title, task }, path) => [
    ...wrongWith([TEXT], title, `${path}.title`),
    ...wrongWith([MAKER], task, `${path}.task`),
  ],
};
const TASKS = list('commands', COMMAND, MAKER, list('commands', COMMAND, MAKER));

const PUSH_COMMAND = object(
  /** @satisfies {Kinds<import('../types/index.js').PushCommand>} */ ({
    run: [COMMAND],
    files: [GLOB, GLOBS],
    in: [GLOB, GLOBS],
  }),
  ['run'],
);

const TEXT_CHECK = /** @satisfies {Kinds<import('../types/index.js').TextCheckConfig>} */ ({
  level: LEVEL,
  ignore: [list('strings and regular expressions', TEXT, PATTERN)],
  pattern: [PATTERN],
  message: [TEXT],
  replace: [TEXT],
});

const SETTINGS = /** @satisfies {Kinds<import('../types/index.js').SoloConfig>} */ ({
  commitMessage: [...FLAG, object(COMMIT_MESSAGE)],
  secrets: [
    ...FLAG,
    object(
      /** @satisfies {Kinds<import('../types/index.js').SecretsConfig>} */ ({
        ...IGNORE,
        files: [GLOBS],
        patterns: [
          byName('regular expressions', [PATTERN, ...OFF], { names: Object.keys(SECRETS), takesNew: Boolean }),
        ],
      }),
    ),
  ],
  conflicts: [...FLAG, object(IGNORE)],
  invisible: [...FLAG, object(IGNORE)],
  debug: [
    ...FLAG,
    object(
      /** @satisfies {Kinds<import('../types/index.js').DebugConfig>} */ ({
        ...IGNORE,
        patterns: [
          byName(
            'regular expressions',
            [PATTERN, ...OFF, object({ files: [GLOB, GLOBS], pattern: [PATTERN] }, ['pattern'])],
            { names: Object.keys(LEFTOVERS), takesNew: Boolean },
          ),
        ],
      }),
    ),
  ],
  todos: [
    ...FLAG,
    object(
      /** @satisfies {Kinds<import('../types/index.js').TodosConfig>} */ ({
        ...IGNORE,
        pattern: [PATTERN],
        issue: [PATTERN],
      }),
    ),
  ],
  whitespace: [
    ...FLAG,
    object(
      /** @satisfies {Kinds<import('../types/index.js').WhitespaceConfig>} */ ({
        ...IGNORE,
        trailing: FLAG,
        finalNewline: FLAG,
        eol: only('lf', 'crlf', false),
      }),
    ),
  ],
  fileNames: [
    ...FLAG,
    object(/** @satisfies {Kinds<import('../types/index.js').FileNamesConfig>} */ ({ ...IGNORE, windows: FLAG })),
  ],
  fileSize: [
    ...FLAG,
    BYTES,
    object(/** @satisfies {Kinds<import('../types/index.js').FileSizeConfig>} */ ({ ...IGNORE, max: [BYTES] })),
  ],
  lockfile: [...FLAG, object(IGNORE)],
  author: [...FLAG, object(/** @satisfies {Kinds<import('../types/index.js').AuthorConfig>} */ ({ emails: [NAMES] }))],
  text: [
    ...FLAG,
    object(
      /** @satisfies {Kinds<import('../types/index.js').TextConfig>} */ ({
        ...IGNORE,
        style: only('basic', 'strict'),
        checks: [
          byName('checks', [...only(true), ...LEVEL, object(TEXT_CHECK)], {
            names: [...Object.keys(BASIC), ...Object.keys(STRICT)],
            takesNew: (value) => Boolean(value.pattern),
          }),
        ],
        files: [GLOBS],
        english: [...FLAG, GLOBS],
        textlintrc: [{ ...TEXT, what: 'the path of a file' }, ...OFF],
      }),
    ),
  ],
  branch: [
    ...FLAG,
    object(
      /** @satisfies {Kinds<import('../types/index.js').BranchConfig>} */ ({
        allow: [NAMES],
        add: [NAMES],
        words: [WORDS],
        forks: FLAG,
      }),
    ),
  ],
  staged: [...OFF, MAKER, byName('commands', [COMMAND, MAKER, TASKS, TASK])],
  prePush: [...OFF, COMMAND, list('commands', COMMAND, PUSH_COMMAND), PUSH_COMMAND],
  remember: FLAG,
  protect: [
    ...FLAG,
    object(/** @satisfies {Kinds<import('../types/index.js').ProtectConfig>} */ ({ branches: [GLOBS], direct: FLAG })),
  ],
  history: [
    ...FLAG,
    object(
      /** @satisfies {Kinds<import('../types/index.js').HistoryConfig>} */ ({
        merges: LEVEL,
        unfinished: LEVEL,
        pattern: [PATTERN],
        messages: LEVEL,
        unsigned: LEVEL,
        unverified: LEVEL,
        branches: LEVEL,
        main: [list('names of branches', TEXT)],
        ignore: [GLOBS],
      }),
    ),
  ],
  tags: [
    ...FLAG,
    object(
      /** @satisfies {Kinds<import('../types/index.js').TagsConfig>} */ ({
        message: [...FLAG, PATTERN],
        signed: FLAG,
        version: FLAG,
        name: [...FLAG, PATTERN],
        keep: FLAG,
        commit: FLAG,
        verify: FLAG,
      }),
    ),
  ],
  pullRequest: FLAG,
  output: only('failed', 'all'),
  commit: [
    object(
      /** @satisfies {Kinds<import('../types/index.js').CommitConfig>} */ ({
        types: [byName('strings', [TEXT])],
        body: FLAG,
        breaking: FLAG,
        issue: FLAG,
      }),
    ),
  ],
  release: [
    object(
      /** @satisfies {Kinds<import('../types/index.js').ReleaseConfig>} */ ({
        kinds: [byName('lists of types', [TEXTS])],
        message: [MAKER],
        prefix: [TEXT],
        notes: [byName('headings', [TEXT, ...OFF])],
        verbs: [...FLAG, byName('headings', [TEXT, ...OFF])],
      }),
    ),
  ],
});

/** Everything that is wrong in a config, one sentence each. @param {object} config */
export const wrongSettings = (config) => object(SETTINGS).inside?.(config, '') ?? [];

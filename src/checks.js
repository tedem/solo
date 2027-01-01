// The quick checks before a commit: what shouldn't get into the repository.
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative } from 'node:path';
import picomatch from 'picomatch';
import { askGit, git } from './git.js';

/**
 * @typedef {import('../types/index.js').SoloConfig} SoloConfig
 * @typedef {{ text: string, hint?: string }} Found
 * @typedef {{ path: string, line: number, text: string, open?: boolean, link?: boolean }} AddedLine `open`: The file ends here, without a newline. `link`: It is where a symbolic link points to.
 * @typedef {{ diff: string[], before: string, after: string, commit?: string, lines: () => AddedLine[] }} Source What is checked: arguments for `git diff`, and what stands before a path on each side.
 */

/** A test of whether a path matches one of the globs; one without a slash fits a name in any folder. @param {string[]} [globs] */
export const matcher = (globs = []) => {
  const tests = globs.map((glob) => picomatch(glob, { dot: true, basename: !glob.includes('/') }));

  return (/** @type {string} */ path) => tests.some((test) => test(path));
};

/** The settings of a check that may be only `true`. @template T @param {true | T} setting @returns {Partial<T>} */
const settings = (setting) => (setting === true ? {} : setting);

/** Files that are added or changed. @param {Pick<Source, 'diff'>} source */
export const changedPaths = ({ diff }) =>
  git(['diff', ...diff, '--name-only', '--no-renames', '--diff-filter=ACMT', '-z'])
    .split('\0')
    .filter(Boolean);

/** What Git writes for a character in a quoted path. @type {Record<string, string>} */
const ESCAPES = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };

/** A path as Git prints it in a diff, in quotes when there is a character in it that needs them. @param {string} name */
const unquoted = (name) =>
  name.startsWith('"')
    ? name
        .slice(1, -1)
        .replace(/\\(?:([0-7]{3})|(.))/g, (_, octal, sign) =>
          octal ? String.fromCharCode(Number.parseInt(octal, 8)) : (ESCAPES[sign] ?? sign),
        )
    : name;

/** The lines the commit adds. Counts the lines of each part, so that no added line is taken for a header. */
export function addedLines(/** @type {string[]} */ args) {
  const diff = git([
    '-c',
    'core.quotePath=false',
    'diff',
    '--unified=0',
    // Someone's own config may ask for lines between two parts, or for what changed inside a submodule.
    '--inter-hunk-context=0',
    '--submodule=short',
    '--no-color',
    '--no-ext-diff',
    '--no-renames',
    '--diff-filter=ACMT',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    ...args,
  ]);
  /** @type {AddedLine[]} */
  const added = [];
  let path = '';
  let line = 0;
  let removed = 0;
  let left = 0;
  let last = '';
  let link = false;

  for (const text of diff.split('\n')) {
    if (removed > 0 && text.startsWith('-')) {
      removed -= 1;
    } else if (left > 0 && text.startsWith('+')) {
      added.push({ path, line, text: text.slice(1), ...(link ? { link } : {}) });
      line += 1;
      left -= 1;
    } else if (removed > 0 && left > 0 && text.startsWith(' ')) {
      line += 1;
      removed -= 1;
      left -= 1;
    } else if (text.startsWith('\\ ') && added.length > 0 && left === 0 && last === '+') {
      added[added.length - 1].open = true;
    } else if (text.startsWith('diff --git ')) {
      link = false;
    } else if (/^(?:new file mode|index \S+) 120000$/.test(text)) {
      link = true;
    } else if (text.startsWith('+++ ')) {
      path = unquoted(text.slice(4).replace(/\t$/, '')).slice(2);
    } else {
      const part = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);

      if (part) {
        removed = Number(part[1] ?? 1);
        line = Number(part[2]);
        left = Number(part[3] ?? 1);
      }
    }

    last = text.charAt(0);
  }

  return added;
}

/** Files that hold secrets, whatever is in them. */
const SECRET_FILES = [
  '.env',
  '.env.*',
  '*.p12',
  '*.pfx',
  '*.jks',
  '*.keystore',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
];
const SECRET_FILES_FINE = ['.env.example', '.env.*.example', '.env.sample', '.env.dist', '.env.template'];

/** What stands where a password goes, and is none: filled in later, or made up for an example. */
const NO_SECRET =
  /^\$|\$[{(]|\{\{|#\{|%[({]|[<>]|\*{3}|\.{3}|x{4}|:\/\/|your|example|change|placeholder|dummy|fake|sample|redacted|test/i;

/** Passwords that stand for one in an address. */
const PLAIN = /^(?:pass(?:word|wd)?|pwd|pw|secret|token|root|admin|user(?:name)?|postgres|guest|x+|%s)$/i;

const ADDRESS =
  /\b[a-z][a-z0-9+.-]{1,20}:\/\/([^\s:@/'"`]{0,100}):([^\s@/'"`]{1,200})@(\[[^\]\s]*\]|[^\s:/?#'"`,)]+)/gi;
const THIS_COMPUTER = /^(?:localhost|.+\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|host\.docker\.internal)$/i;

/** Names that RFC 2606 keeps for examples, so nobody has a server there. */
const NO_HOST = /^(?:.+\.)?example\.(?:com|net|org)$|\.(?:example|test|invalid)$/i;

/** Where a key is, in place of the key: `/etc/ssl/app.pem`. */
const KEY_FILE = /^(?:~|\.{1,2})?\/[\w./-]+\.[a-z]{2,10}$/i;

/** Whether an address such as `postgres://name:password@host` has a password in it. @param {string} text */
const hasAddress = (text) =>
  [...text.matchAll(ADDRESS)].some(
    ({ index, 0: { length }, 1: user, 2: password, 3: host }) =>
      password !== user &&
      !THIS_COMPUTER.test(host) &&
      // Of several hosts, only the first is read here.
      !(NO_HOST.test(host) && !/^(?::\d+)?,\S/.test(text.slice(index + length))) &&
      !PLAIN.test(password) &&
      !NO_SECRET.test(password),
  );

/** A name that says its value is secret, and the value: in quotes, or alone to the end of the line as in YAML. */
const NAMED =
  /(?:passwords?|passwd|pwd|passphrase|secret|token|(?:api|access|secret|private|auth|encryption)[_-]?key)["'`]?\]?(?:[ \t]*:[ \t]*\w+)?[ \t]*(?:=>|:=|={1,3}|:)[ \t]*(?:(["'`])([^\s"'`]{12,500})\1|([^\s"'`,;()[\]{}]{12,500})[ \t]*$)/gi;

/**
 * Whether a text looks made by chance: letters and digits mixed, not words with a number after them, such as
 * `refreshTokenV2`.
 *
 * @param {string} value
 */
function looksRandom(value) {
  if (!/\d/.test(value) || !/[a-z]/i.test(value)) {
    return false;
  }

  const parts = value.match(/[A-Z]?[a-z]+\d*|[A-Z]+\d*|\d+/g) ?? [];
  const mixed = value.match(/\d(?=[a-z])|[A-Z]\d+(?=[A-Z])/g) ?? [];

  return mixed.length >= 2 || parts.join('').length / parts.length < 3;
}

/** @param {string} text */
const hasNamed = (text) =>
  [...text.matchAll(NAMED)].some(([, , quoted, bare]) => {
    const value = quoted ?? bare;

    return !NO_SECRET.test(value) && !KEY_FILE.test(value) && looksRandom(value);
  });

/** @type {Record<string, RegExp | ((text: string) => boolean)>} */
export const SECRETS = {
  'private key': /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/,
  // "untrusted comment: ... secret key" in base64, as Tauri and minisign write them.
  'signing key':
    /dW50cnVzdGVkIGNvbW1lbnQ6IHJzaWdu[I]GVuY3J5cHRlZCBzZWNyZXQga2V5|untrusted[ ]comment: (?:minisign|rsign) encrypted secret key/,
  // Not the one in the documentation of AWS.
  'AWS key': /\b(?:AKIA|ASIA)(?![0-9A-Z]{9}EXAMPLE\b)[0-9A-Z]{16}\b/,
  'GitHub token': /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/,
  'GitLab token': /\bglpat-[\w-]{20,}/,
  'npm token': /\bnpm_[A-Za-z0-9]{36}\b/,
  'Anthropic key': /\bsk-ant-[\w-]{20,}/,
  'OpenAI key': /\bsk-(?:proj|svcacct|admin)-[\w-]{20,}|\bsk-[A-Za-z0-9]{48}\b/,
  'Google key': /\bAIza[\w-]{35}/,
  'Slack token': /\bxox[abprs]-[\w-]{10,}/,
  'Stripe key': /\b[rs]k_live_[A-Za-z0-9]{20,}/,
  'SendGrid key': /\bSG\.[\w-]{22}\.[\w-]{43}/,
  'Laravel app key': /\bAPP_KEY\s*=\s*["']?base64:[A-Za-z0-9+/]{43}=/,
  // Those above say more, so they come first.
  'address with password': hasAddress,
  'password or key': hasNamed,
};

/** Written on a line whose secret is none. */
export const ALLOW = 'solo-allow';

/** @param {true | import('../types/index.js').SecretsConfig} setting @param {Source} source @returns {Found[]} */
function secrets(setting, source) {
  const { ignore, files = [], patterns = {} } = settings(setting);
  const ignored = matcher(ignore);
  const secretFile = matcher([...SECRET_FILES, ...files]);
  const fine = matcher(SECRET_FILES_FINE);
  const paths = changedPaths(source).filter((path) => secretFile(path) && !fine(path) && !ignored(path));
  const kinds = Object.entries({ ...SECRETS, ...patterns });
  /** @type {Found[]} */
  const found = paths.map((path) => ({
    text: `${path} is a file for secrets`,
    hint: `Take it out with "git rm --cached ${path}" and add it to .gitignore.`,
  }));

  // The secret itself is never shown: Terminals are shared and logged.
  for (const { path, line, text } of source.lines()) {
    const kind =
      !paths.includes(path) &&
      !ignored(path) &&
      !text.includes(ALLOW) &&
      kinds.find(
        ([, pattern]) => pattern && (typeof pattern === 'function' ? pattern(text) : text.search(pattern) !== -1),
      );

    if (kind) {
      found.push({
        text: `${kind[0]} in ${path}:${line}`,
        hint: `Take it out of the file. If it is no secret, write "${ALLOW}" on the line.`,
      });
    }
  }

  return found;
}

/** @param {true | import('../types/index.js').IgnoreConfig} setting @param {Source} source @returns {Found[]} */
function conflicts(setting, source) {
  const ignored = matcher(settings(setting).ignore);
  const left = source.lines().filter(({ path, text }) => /^(?:<{7}|>{7})(?: |$)/.test(text) && !ignored(path));

  return left.map(({ path, line, text }) => ({
    text: `conflict marker "${text.slice(0, 7)}" left in ${path}:${line}`,
  }));
}

const UNITS = { B: 1, KB: 1000, MB: 1000 ** 2, GB: 1000 ** 3 };

/** How a size is written: "5 MB", or a number of bytes. */
export const SIZE = /^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)?$/i;

/** @param {string | number} size */
function bytes(size) {
  const [, number, unit = 'B'] = SIZE.exec(`${size}`) ?? [];

  return Number(number) * UNITS[/** @type {keyof typeof UNITS} */ (unit.toUpperCase())];
}

/** @param {true | string | number | import('../types/index.js').FileSizeConfig} setting @param {Source} source @returns {Found[]} */
function fileSize(setting, source) {
  const { max = '5 MB', ignore } =
    typeof setting === 'object' ? setting : { max: setting === true ? undefined : setting };
  const limit = bytes(max);
  const ignored = matcher(ignore);
  // ":old-mode new-mode old-id new-id status", then the path.
  const parts = git(['diff', ...source.diff, '--raw', '--no-abbrev', '--no-renames', '--diff-filter=ACMT', '-z']).split(
    '\0',
  );
  const files = parts.flatMap((part, index) =>
    part.startsWith(':') && index % 2 === 0 && !part.startsWith('160000', 8)
      ? [{ id: part.split(' ')[3], path: parts[index + 1] }]
      : [],
  );

  if (files.length === 0) {
    return [];
  }

  const sizes = git(['cat-file', '--batch-check=%(objectsize)'], files.map(({ id }) => `${id}\n`).join(''))
    .trim()
    .split('\n')
    .map(Number);

  return files.flatMap(({ path }, index) =>
    sizes[index] > limit && !ignored(path)
      ? [
          {
            text: `${path} is ${(sizes[index] / UNITS.MB).toFixed(1)} MB, over ${max}`,
            hint: 'It would stay in the history for good. Make it smaller, or add it to fileSize.ignore.',
          },
        ]
      : [],
  );
}

/** The lock files of each package manager, by its name in `packageManager` of `package.json`. @type {Record<string, string[]>} */
const LOCKS_OF = {
  npm: ['package-lock.json', 'npm-shrinkwrap.json'],
  pnpm: ['pnpm-lock.yaml'],
  yarn: ['yarn.lock'],
  bun: ['bun.lock', 'bun.lockb'],
};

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

/** What each package manager locks, and where. */
const LOCKS = [
  {
    manifest: 'package.json',
    files: Object.values(LOCKS_OF).flat(),
    keys: [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
      'peerDependencies',
      'overrides',
      'resolutions',
      'workspaces',
    ],
  },
  {
    manifest: 'composer.json',
    files: ['composer.lock'],
    keys: ['require', 'require-dev', 'conflict', 'replace', 'provide'],
  },
];

/** The package manager a `package.json` names, or an empty string. @param {string} name */
function managerOf(name) {
  try {
    return `${JSON.parse(askGit('show', name)).packageManager ?? ''}`.split('@', 1)[0];
  } catch {
    return '';
  }
}

/** @param {true | import('../types/index.js').IgnoreConfig} setting @param {Source} source @returns {Found[]} */
function lockfile(setting, source) {
  const ignored = matcher(settings(setting).ignore);
  const changed = changedPaths(source);
  /** @type {Found[]} */
  const found = [];

  for (const { manifest, files, keys } of LOCKS) {
    for (const path of changed.filter(
      (path) => (path === manifest || path.endsWith(`/${manifest}`)) && !ignored(path),
    )) {
      const read = (/** @type {string} */ name) => {
        try {
          const json = JSON.parse(askGit('show', name) || '{}');
          // Composer locks a hash of the file, in which the order counts.
          return JSON.stringify(
            keys.map((key) => (manifest === 'package.json' ? inOrder(json[key]) : json[key]) ?? null),
          );
        } catch {
          return '';
        }
      };

      if (read(source.before + path) === read(source.after + path)) {
        continue;
      }

      // The nearest lock files in the repository; in a workspace they are in a folder above.
      /** @type {string[]} */
      let locks = [];

      for (let folder = dirname(path); locks.length === 0; folder = dirname(folder)) {
        const prefix = folder === '.' ? '' : `${folder}/`;
        locks = files
          .map((file) => prefix + file)
          .filter((file) => askGit('rev-parse', '--verify', '--quiet', source.after + file) !== '');

        // Of two, the one of the package manager that the project names.
        if (locks.length > 1) {
          const mine = (LOCKS_OF[managerOf(`${source.after}${prefix}package.json`)] ?? []).map((file) => prefix + file);
          const named = locks.filter((lock) => mine.includes(lock));
          locks = named.length > 0 ? named : locks;
        }

        if (folder === '.') {
          break;
        }
      }

      if (locks.length > 0 && !locks.some((lock) => changed.includes(lock))) {
        found.push({
          text: `${path} changes dependencies, but ${locks.join(' or ')} isn't in the commit`,
          hint: 'Install again if the file is out of date, then add it.',
        });
      }
    }
  }

  return found;
}

/** The types of a commit, then words in lowercase: `feat/dark-theme`. */
const WORK = /^(?:feat|fix|perf|refactor|docs|test|style|build|ci|chore|revert)\/([a-z0-9._-]+)$/;

/** The branch of a release or a hotfix, with the version alone: `release/1.4.0`. */
const VERSIONED = /^(?:release|hotfix)\/\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?$/;

/** Branches that tools name by themselves: Dependabot, Renovate, release tools, and "Revert" and the merge queue on GitHub. */
const TOOLS = /^(?:(?:dependabot|renovate|changeset-release|gh-readonly-queue)\/|release-please--|revert-\d+-)/;

/** @type {(string | RegExp)[]} */
const BRANCHES = ['main', 'master', WORK, VERSIONED, TOOLS];

/** Says nothing about the work when it is the whole name. */
const VAGUE = /^(?:changes?|fix|misc|new|stuff|temp|test|tmp|updates?|wip|work)$/;

/** A day or a month in a name: `2026-12-23`. */
const DATE = /(?:^|-)20\d{2}-?(?:0[1-9]|1[0-2])(?:-?(?:0[1-9]|[12]\d|3[01]))?(?:-|$)/;

/**
 * What is wrong with the short name of a branch, the part after the type, or an empty string.
 *
 * @param {string} name @param {number} words The most it may have. The number of an issue in front is none.
 */
function shortName(name, words) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    return 'Use lowercase letters and digits, with one hyphen between words.';
  }

  if (DATE.test(name)) {
    return 'Leave out the date.';
  }

  const rest = name.replace(/^\d+(?:-|$)/, '');

  if (rest === '' || VAGUE.test(rest)) {
    return 'Say what the work is, such as "feat/dark-theme".';
  }

  return rest.split('-').length > words ? `Say it in at most ${words} words.` : '';
}

/** Whether this is what GitHub checked out, not a repository that a test makes somewhere else. */
function inWorkspace() {
  const { GITHUB_WORKSPACE: folder } = process.env;

  if (!folder) {
    return true;
  }

  try {
    const path = relative(realpathSync(folder), realpathSync('.'));
    return !path.startsWith('..') && !isAbsolute(path);
  } catch {
    return true;
  }
}

/** Whether GitHub or GitLab runs this for a pull request from a fork, whose branch goes away on merging. */
function isFromFork() {
  const { CI_MERGE_REQUEST_SOURCE_PROJECT_ID: source, CI_MERGE_REQUEST_PROJECT_ID: target } = process.env;

  if (source && target) {
    return source !== target;
  }

  const { GITHUB_EVENT_PATH: path } = process.env;
  const { pull_request: found } = path ? JSON.parse(readFileSync(path, 'utf8')) : {};

  return Boolean(found?.base?.repo) && found.head?.repo?.full_name !== found.base.repo.full_name;
}

/** The branch that the commits here are for, or an empty string. */
function currentBranch() {
  // On a pull request GitHub checks out a commit of its own, on no branch, and GitLab does so every time.
  const {
    GITHUB_HEAD_REF: onGitHub = '',
    CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: ofMergeRequest,
    CI_COMMIT_BRANCH: onGitLab,
  } = process.env;

  return (
    (inWorkspace() ? onGitHub : '') ||
    askGit('symbolic-ref', '--quiet', '--short', 'HEAD') ||
    onGitHub ||
    ofMergeRequest ||
    onGitLab ||
    ''
  );
}

/** @param {true | import('../types/index.js').BranchConfig} setting @returns {Found[]} */
function branch(setting) {
  const { allow = BRANCHES, add = [], words, forks = true } = settings(setting);

  const name = currentBranch();
  const isOne = (/** @type {(string | RegExp)[]} */ patterns) =>
    patterns.some((pattern) =>
      pattern instanceof RegExp ? name.search(pattern) !== -1 : picomatch.isMatch(name, pattern),
    );
  const fits = isOne([...allow, ...add]);
  // Solo's own form for work is the one with words to count.
  const [, short] = WORK.exec(name) ?? [];
  const wrong = words && short && allow === BRANCHES && !isOne(add) ? shortName(short, words) : '';

  // Without a name nothing is on a branch, as in a rebase.
  if (name === '' || (fits && !wrong) || (!forks && isFromFork())) {
    return [];
  }

  const hint =
    wrong ||
    (allow !== BRANCHES
      ? `It may be: ${[...allow, ...add].join(', ')}. Rename it:`
      : /^(?:release|hotfix)\//.test(name)
        ? 'Name it by the version alone, such as "release/1.4.0":'
        : 'Name it by what it brings, such as "feat/dark-theme":');

  return [{ text: `the branch is named "${name}"`, hint: `${hint}\ngit branch -m <name>` }];
}

const SCRIPTS = '**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts,vue,svelte}';
const PHP = '**/*.php';

/**
 * What is written to look into a running program, and left behind.
 *
 * Scripts print with `console.log`, so it is no leftover there.
 *
 * @type {Record<string, { files: string | string[], except?: string[], pattern: RegExp }>}
 */
export const LEFTOVERS = {
  'console.log': {
    files: SCRIPTS,
    except: ['*.{mjs,cjs,mts,cts}', '**/{bin,scripts}/**'],
    pattern: /\bconsole\.(?:log|debug|dir|table|trace)\(/,
  },
  debugger: { files: SCRIPTS, pattern: /(?:^|[;{)\s])debugger\s*(?:;|$)/ },
  '.only': {
    files: '**/*.{test,spec,cy}.{js,jsx,ts,tsx,mjs,cjs}',
    pattern: /\b(?:it|test|describe|context|suite)\.only\(/,
  },
  dd: { files: PHP, pattern: /(?<!function\s+|::|->|[\w$\\])(?:dd|ddd)\(|->dd\(|@dd\(/ },
  dump: { files: PHP, pattern: /(?<!function\s+|::|->|[\w$\\])(?:dump|var_dump)\(|->dump\(\)|@dump\(/ },
  ray: { files: PHP, pattern: /(?<!function\s+|::|->|[\w$\\])ray\(/ },
  'dbg!': { files: '**/*.rs', pattern: /\bdbg!\(/ },
  breakpoint: { files: '**/*.py', pattern: /(?<![\w.]|def\s+)breakpoint\(\)|\bi?pdb\.set_trace\(/ },
  'binding.pry': { files: '**/*.{rb,erb,rake}', pattern: /\bbinding\.(?:pry|irb)\b|^\s*byebug\b/ },
};

/** A line that is a comment as a whole: What is in it doesn't run. */
const COMMENT = /^\s*(?:\/\/|#(?!\[)|\*|\/\*|\{\{--|<!--)/;

/** @param {true | import('../types/index.js').DebugConfig} setting @param {Source} source @returns {Found[]} */
function debug(setting, source) {
  const { ignore, patterns = {} } = settings(setting);
  const ignored = matcher(ignore);
  const kinds = Object.entries({ ...LEFTOVERS, ...patterns }).flatMap(([name, kind]) => {
    if (!kind) {
      return [];
    }

    const { files, except, pattern } =
      kind instanceof RegExp ? { files: undefined, except: undefined, pattern: kind } : { except: undefined, ...kind };
    const inside = files ? matcher([files].flat()) : () => true;
    const outside = matcher(except);

    return [{ name, pattern, fits: (/** @type {string} */ path) => inside(path) && !outside(path) }];
  });

  return source.lines().flatMap(({ path, line, text }) => {
    const kind =
      !ignored(path) &&
      !text.includes(ALLOW) &&
      !COMMENT.test(text) &&
      kinds.find(({ pattern, fits }) => fits(path) && text.search(pattern) !== -1);

    return kind
      ? [
          {
            text: `${kind.name} left in ${path}:${line}`,
            hint: `Take it out. If it belongs there, write "${ALLOW}" on the line, or add the file to debug.ignore.`,
          },
        ]
      : [];
  });
}

/** @param {true | import('../types/index.js').WhitespaceConfig} setting @param {Source} source @returns {Found[]} */
function whitespace(setting, source) {
  const { ignore, trailing = true, finalNewline = true, eol = 'lf' } = settings(setting);

  const ignored = matcher(ignore);
  // Two spaces at the end of a line break it in Markdown; a patch keeps the spaces of its lines.
  const meant = matcher(['*.md', '*.mdx', '*.patch', '*.diff']);
  // Written by drawing programs, which leave it out.
  const drawn = matcher(['*.svg']);
  /** One finding for each file and kind: A file saved with other line ends has thousands. @type {Map<string, { text: string, lines: number[] }>} */
  const found = new Map();
  const add = (/** @type {string} */ text, /** @type {AddedLine} */ { path, line }) => {
    const key = `${path}\0${text}`;
    found.set(key, { text: `${text} in ${path}`, lines: [...(found.get(key)?.lines ?? []), line] });
  };

  for (const added of source.lines()) {
    // The path a link points to is no text of a person.
    if (added.link || ignored(added.path)) {
      continue;
    }

    const crlf = added.text.endsWith('\r');

    if (trailing && !meant(added.path) && /[ \t]$/.test(crlf ? added.text.slice(0, -1) : added.text)) {
      add('spaces at the end of a line', added);
    }

    if (!added.open && ((eol === 'lf' && crlf) || (eol === 'crlf' && !crlf))) {
      add(eol === 'lf' ? 'Windows line ends (CRLF)' : 'Unix line ends (LF)', added);
    }

    if (finalNewline && added.open && !drawn(added.path)) {
      add('no newline at the end', added);
    }
  }

  return [...found.values()].map(({ text, lines }) => ({
    text: `${text}:${lines[0]}${lines.length > 1 ? ` and ${lines.length - 1} more` : ''}`,
  }));
}

/** @param {true | import('../types/index.js').IgnoreConfig} setting @param {Source} source @returns {Found[]} */
function fileNames(setting, source) {
  const ignored = matcher(settings(setting).ignore);
  const changed = changedPaths(source).filter((path) => !ignored(path));

  if (changed.length === 0) {
    return [];
  }

  const all = git(source.commit ? ['ls-tree', '-r', '--name-only', '-z', source.commit] : ['ls-files', '-z'])
    .split('\0')
    .filter(Boolean);
  /** Each folder and file by its name in lowercase, as macOS and Windows see it. @type {Map<string, Set<string>>} */
  const seen = new Map();
  const parts = (/** @type {string} */ path) =>
    path.split('/').map((_, index, names) => names.slice(0, index + 1).join('/'));

  for (const part of new Set(all.flatMap(parts))) {
    const key = part.toLowerCase();
    seen.set(key, (seen.get(key) ?? new Set()).add(part));
  }

  const clashes = new Set(
    changed.flatMap((path) => {
      // The first part that clashes says it all: What is in two such folders clashes as well.
      const part = parts(path).find((one) => (seen.get(one.toLowerCase())?.size ?? 0) > 1);
      return part ? [[...(seen.get(part.toLowerCase()) ?? [])].sort().join(' and ')] : [];
    }),
  );

  return [...clashes].map((names) => ({
    text: `${names} differ only in capitals`,
    hint: 'macOS and Windows take them for one, Linux for two. Rename one with "git mv".',
  }));
}

/**
 * A task in a comment, and what makes it one that can be found again: an issue, a ticket, or a link. What an opening
 * quotation mark stands before is a text, such as `"#TODO"`, `page#TODO` is an address, and `TODO.md` is a file.
 */
const TASK =
  /(?<!(?:^|[\s([{=,:])(?:`["']|["'`])[/*#<!-]{0,8})(?:\/\/|\/?\*|(?<!\w)#|#(?=\s)|<!--|(?<!\w)--|--(?=\s)|;)\s*@?(TODO|FIXME|HACK)\b(?!\.(?:md|markdown|mdx|txt|rst|org)\b)/;
const ISSUE = /#\d+|\b[A-Z][A-Z0-9]+-\d+\b|https?:\/\//;

/** @param {true | import('../types/index.js').TodosConfig} setting @param {Source} source @returns {Found[]} */
function todos(setting, source) {
  const { ignore = ['*.md', '*.markdown', '*.mdx'], pattern = TASK, issue = ISSUE } = settings(setting);
  const ignored = matcher(ignore);

  return source.lines().flatMap(({ path, line, text }) => {
    const match = text.match(pattern);
    const word = match?.[1] ?? match?.[0];

    return word && text.search(issue) === -1 && !text.includes(ALLOW) && !ignored(path)
      ? [
          {
            text: `${word} without an issue in ${path}:${line}`,
            hint: `Do it now, or name the issue: "TODO: #12 ...". If it is no task, write "${ALLOW}" on the line.`,
          },
        ]
      : [];
  });
}

/** Addresses Git makes up from the name of the computer when none is set. */
const MADE_UP = /^$|@(?:localhost|[^@.]*|.*\.(?:local|localdomain|lan|home|internal|\(none\)))$/i;

/** @param {true | import('../types/index.js').AuthorConfig} setting @param {Source} source @returns {Found[]} */
function author(setting, source) {
  const { emails } = settings(setting);
  const email = source.commit
    ? git(['show', '-s', '--format=%ae', source.commit]).trim()
    : (/<(.*)> \d+ [+-]\d+$/.exec(askGit('var', 'GIT_AUTHOR_IDENT'))?.[1] ?? '');
  const fits = emails
    ? emails.some((allowed) =>
        allowed instanceof RegExp ? email.search(allowed) !== -1 : picomatch.isMatch(email, allowed, { nocase: true }),
      )
    : !MADE_UP.test(email);

  // A bot writes under an address of its own.
  if (fits || email.endsWith('[bot]@users.noreply.github.com')) {
    return [];
  }

  return [
    {
      text: `the author's address is "${email}"`,
      hint: `${emails ? `It may be: ${emails.join(', ')}.` : 'It is made up from the name of the computer.'} Set it for this project:\ngit config user.email <address>`,
    },
  ];
}

/** @type {Record<string, (setting: any, source: Source) => Found[]>} */
const CHECKS = { secrets, conflicts, debug, todos, whitespace, fileNames, fileSize, lockfile, author, branch };

/**
 * Runs the checks the config turns on, for the staged files or for one commit.
 *
 * @param {SoloConfig} config @param {string} [commit]
 * @returns {{ ran: number, found: (Found & { name: string })[] }}
 */
export function quickChecks(config, commit) {
  const on = Object.entries(CHECKS).filter(([name]) => config[/** @type {keyof SoloConfig} */ (name)]);
  // A first commit has the empty tree before it.
  const parent =
    commit &&
    (askGit('rev-parse', '--verify', '--quiet', `${commit}^`) ||
      git(['hash-object', '-t', 'tree', '--stdin'], '').trim());
  const diff = commit && parent ? [parent, commit] : ['--cached'];
  /** @type {AddedLine[] | undefined} */
  let lines;
  const source = {
    diff,
    before: `${parent || 'HEAD'}:`,
    after: `${commit ?? ''}:`,
    commit,
    lines: () => (lines ??= addedLines(diff)),
  };

  return {
    ran: on.length,
    found: on.flatMap(([name, check]) =>
      check(config[/** @type {keyof SoloConfig} */ (name)], source).map((found) => ({ ...found, name })),
    ),
  };
}

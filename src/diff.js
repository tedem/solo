// What commits and the index bring: the paths, and the lines they add, also in files Git shows as binary.
import { askGit, git } from './git.js';

/**
 * @typedef {{ path: string, line: number, text: string, open?: boolean, link?: boolean }} AddedLine `open`: The file ends here, without a newline. `link`: It is where a symbolic link points to.
 * @typedef {AddedLine & { plain: boolean }} HiddenLine `plain`: It reads as text, not as the bytes of a program or a picture.
 * @typedef {{ lines: AddedLine[], hides: boolean }} Read `hides`: Git shows a file only as binary.
 */

/**
 * What is checked: the index, or a commit. `diff` is for `git diff`, and `before` and `after` stand before a path on
 * each side. Of a merge only what is in none of its parents counts, so its `diff` tells too much.
 *
 * @typedef {object} Source
 * @property {string[]} diff
 * @property {string} before
 * @property {string} after
 * @property {string} [commit]
 * @property {boolean} merges
 * @property {() => string} email The author's.
 * @property {() => string[]} paths Files that are added or changed.
 * @property {() => AddedLine[]} lines
 * @property {() => HiddenLine[]} hidden The lines of files Git shows as binary.
 */

/** Someone's own config may ask for something else, or an attribute for another form of a file. */
const FORM = [
  '--unified=0',
  // Lines between two parts, or what changed inside a submodule.
  '--inter-hunk-context=0',
  '--submodule=short',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--no-renames',
  '--diff-filter=ACMT',
  '--src-prefix=a/',
  '--dst-prefix=b/',
];
/**
 * For a merge: Without this, a file that one side renamed would be new to the other, with all that is in it. Git looks at
 * as many files when it merges.
 */
const FORM_OF_MERGE = [...FORM, '--find-renames', '-l7000', '--diff-filter=ACMRT'];
const CONFIG = ['-c', 'core.quotePath=false', '-c', 'log.showRoot=true', '-c', 'diff.relative=false'];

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

/**
 * The lines a diff adds, for each commit in it; without a commit they are under an empty name. Counts the lines of each
 * part, so that no added line is taken for a header. In the diff of a merge, each line has a sign for every parent, and
 * one that is new has a plus for all of them.
 *
 * @param {string} diff @param {boolean} [filled] Leaves out lines without a sign: In a picture there may be millions.
 */
function parse(diff, filled = false) {
  /** @type {Read} */
  let read = { lines: [], hides: false };
  const commits = new Map([['', read]]);
  let path = '';
  let line = 0;
  let link = false;
  let added = false;
  /** What is still to come of this part: lines of each parent, and of the result. @type {number[]} */
  let old = [];
  let left = 0;

  for (const text of diff.split('\n')) {
    // For a file that a merge leaves empty, Git writes a count that never ends.
    if (!/^[-+ \\]/.test(text)) {
      old = [];
      left = 0;
    }

    if ((left > 0 || old.some((lines) => lines > 0)) && !text.startsWith('\\ ')) {
      const signs = text.slice(0, old.length);
      const gone = signs.includes('-');
      const sign = gone ? '-' : ' ';
      old = old.map((lines, parent) => (signs[parent] === sign ? lines - 1 : lines));
      added = !gone && !signs.includes(' ') && !(filled && /^[\0\r]*$/.test(text.slice(old.length)));

      if (added) {
        read.lines.push({ path, line, text: text.slice(old.length), ...(link ? { link } : {}) });
      }

      if (!gone) {
        line += 1;
        left -= 1;
      }
    } else if (text.startsWith('\\ ')) {
      if (added && left === 0) {
        read.lines[read.lines.length - 1].open = true;
      }
    } else if (text.startsWith('diff --')) {
      link = false;
    } else if (/^(?:new file mode|index \S+) 120000$/.test(text)) {
      link = true;
    } else if (text.startsWith('+++ ')) {
      path = unquoted(text.slice(4).replace(/\t$/, '')).slice(2);
    } else if (text.startsWith('Binary files ')) {
      read.hides = true;
    } else {
      const [, ends = '', parents = '', start, room = '1'] =
        /^@@(@*) ((?:-\S+ )+)\+(\d+)(?:,(\d+))? @@\1/.exec(text) ?? [];
      const [, commit] = /^commit ([0-9a-f]{40,64})$/.exec(text) ?? [];

      if (start !== undefined) {
        old = parents
          .trim()
          .split(' ')
          .slice(0, ends.length + 1)
          .map((lines) => Number(lines.split(',')[1] ?? 1));
        line = Number(start);
        left = Number(room);
      } else if (commit) {
        read = { lines: [], hides: false };
        commits.set(commit, read);
      }
    }
  }

  return commits;
}

/** @param {string[]} args For `git diff`. */
const readDiff = (args) =>
  /** @type {Read} */ (parse(git([...CONFIG, 'diff', ...FORM, ...args]), args.includes('--text')).get(''));

/** The lines a commit adds. @param {string[]} args For `git diff`. */
export const addedLines = (args) => readDiff(args).lines;

/** Files that are added or changed. @param {string[]} args For `git diff`. */
export const changedPaths = (args) =>
  git([...CONFIG, 'diff', ...args, '--name-only', '--no-renames', '--diff-filter=ACMT', '-z'])
    .split('\0')
    .filter(Boolean);

/** Files with what they hold, by its name in Git. @param {string[]} args For `git diff`. */
export function changedFiles(args) {
  // ":old-mode new-mode old-id new-id status", then the path.
  const parts = git([
    ...CONFIG,
    'diff',
    ...args,
    '--raw',
    '--no-abbrev',
    '--no-renames',
    '--diff-filter=ACMT',
    '-z',
  ]).split('\0');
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

  return files.map(({ path }, index) => ({ path, size: sizes[index] }));
}

/** A file over this isn't read when Git shows it as binary, and so many bytes are read at once: 50 MB. */
const MOST = 50 * 1000 ** 2;

/** Signs that no text has: those that control a terminal, and what isn't UTF-8. */
// eslint-disable-next-line no-control-regex
const NO_TEXT = /[\x00-\x08\x0e-\x1a\x1c-\x1f\x7f\ufffd]/;

/**
 * The lines of files that Git shows as binary. One zero byte is enough for that, or a line in `.gitattributes`, so
 * there may be a text in it. In UTF-16, each letter of English has a zero beside it.
 *
 * @param {AddedLine[]} lines @returns {HiddenLine[]}
 */
function uncovered(lines) {
  const read = lines.map((one) => ({
    ...one,
    text: one.text.replaceAll('\0', '').replace(/^\ufffd\ufffd/, ''),
  }));
  const bytes = new Set(read.filter(({ text }) => NO_TEXT.test(text)).map(({ path }) => path));

  return read.map((one) => ({ ...one, plain: !bytes.has(one.path) }));
}

/** Names a file to Git. A sign that isn't UTF-8 is lost here, so any may stand in its place. @param {string} path */
const named = (path) =>
  path.includes('\ufffd')
    ? `:(top,glob)${path.replace(/[*?[\]\\]/g, String.raw`\$&`).replace(/\ufffd+/g, '*')}`
    : `:(top,literal)${path}`;

/** The lines Git shows only as binary in a diff. @param {string[]} args For `git diff`. */
function hiddenLines(args) {
  // "-" stands in place of the numbers of lines.
  const binary = new Set(
    git([...CONFIG, 'diff', ...args, '--numstat', '--no-textconv', '--no-renames', '--diff-filter=ACMT', '-z'])
      .split('\0')
      .flatMap((entry) => (entry.startsWith('-\t-\t') ? [entry.slice(4)] : [])),
  );
  /** @type {{ room: number, paths: string[] }[]} */
  const groups = [];

  for (const { path, size } of changedFiles(args).filter(({ path, size }) => binary.has(path) && size <= MOST)) {
    const last = groups[groups.length - 1];

    // Windows takes 32,767 characters for a command.
    if (last && last.room >= size && last.paths.join().length + path.length < 20_000) {
      last.paths.push(path);
      last.room -= size;
    } else {
      groups.push({ room: MOST - size, paths: [path] });
    }
  }

  return groups.flatMap(({ paths }) => uncovered(addedLines(['--text', ...args, '--', ...paths.map(named)])));
}

/** What is staged. @returns {Source} */
export function staged() {
  const diff = ['--cached'];
  /** @type {Read | undefined} */
  let read;

  return {
    diff,
    before: 'HEAD:',
    // With its stage, so that a name such as `2:30.js` isn't read as one.
    after: ':0:',
    merges: false,
    email: () => /<(.*)> \d+ [+-]\d+$/.exec(askGit('var', 'GIT_AUTHOR_IDENT'))?.[1] ?? '',
    paths: () => changedPaths(diff),
    lines: () => (read ??= readDiff(diff)).lines,
    hidden: () => ((read ??= readDiff(diff)).hides ? hiddenLines(diff) : []),
  };
}

/** How many commits are read at once. */
const AT_ONCE = 200;

/**
 * What `git log` says of commits, each by itself. Fewer at once when it is too much for one text.
 *
 * @param {string[]} args @param {string[]} commits @returns {string[]}
 */
function logged(args, commits) {
  if (commits.length > AT_ONCE) {
    return [...logged(args, commits.slice(0, AT_ONCE)), ...logged(args, commits.slice(AT_ONCE))];
  }

  try {
    return [git([...CONFIG, 'log', '--no-walk=unsorted', '--stdin', ...args], `${commits.join('\n')}\n`)];
  } catch (error) {
    if (commits.length < 2) {
      throw error;
    }

    const half = commits.length >> 1;
    return [...logged(args, commits.slice(0, half)), ...logged(args, commits.slice(half))];
  }
}

/** Commits, read in one go: A first push may bring thousands. @param {string[]} commits @returns {Source[]} */
export function sourcesOf(commits) {
  if (commits.length === 0) {
    return [];
  }

  /** The lines of some commits, not of all at once: They may be too many to keep. @type {Map<string, Read>} */
  let read = new Map();
  let group = -1;
  const readFor = (/** @type {number} */ index) => {
    const wanted = Math.floor(index / AT_ONCE);

    if (wanted !== group) {
      const some = commits.slice(wanted * AT_ONCE, (wanted + 1) * AT_ONCE);
      const joins = some.filter((_, place) => isMerge(wanted * AT_ONCE + place));
      const others = some.filter((_, place) => !isMerge(wanted * AT_ONCE + place));
      read = new Map(
        [
          ...(others.length > 0 ? logged(['--format=commit %H', '-p', ...FORM], others) : []),
          ...(joins.length > 0 ? logged(['--format=commit %H', '--cc', '-p', ...FORM_OF_MERGE], joins) : []),
        ].flatMap((log) => [...parse(log)]),
      );
      group = wanted;
    }

    return read;
  };
  const about = logged(['--format=%P%x00%ae'], commits)
    .flatMap((log) => log.trimEnd().split('\n'))
    .map((entry) => entry.split('\0'));
  const isMerge = (/** @type {number} */ index) => about[index][0].includes(' ');
  // A commit without such files isn't listed.
  const changed = new Map(
    logged(['--format=%x00%H', '-c', '--name-only', '--no-renames', '--diff-filter=ACMT'], commits)
      .flatMap((log) => log.split('\0').slice(1))
      .map((entry) => entry.split('\n').filter(Boolean))
      .map(([id, ...paths]) => [id, paths.map(unquoted)]),
  );

  return commits.map((commit, index) => {
    const [before, email] = about[index];
    const parents = before.split(' ').filter(Boolean);
    const merges = isMerge(index);
    // A first commit has the empty tree before it.
    const parent = () => parents[0] ?? git(['hash-object', '-t', 'tree', '--stdin'], '').trim();
    const mine = () => readFor(index).get(commit) ?? { lines: [], hides: false };

    return {
      get diff() {
        return [parent(), commit];
      },
      get before() {
        return `${parent()}:`;
      },
      after: `${commit}:`,
      commit,
      merges,
      email: () => email,
      paths: () => changed.get(commit) ?? [],
      lines: () => mine().lines,
      hidden: () =>
        !mine().hides
          ? []
          : merges
            ? hiddenInMerge(commit, parents, changed.get(commit) ?? [])
            : hiddenLines([parent(), commit]),
    };
  });
}

/**
 * The old names of files that were renamed, by their new ones. One that isn't UTF-8 can't be given to Git.
 *
 * @param {string} before @param {string} after
 */
function renamesBetween(before, after) {
  // "R100", the old name, and the new one.
  const parts = git([
    ...CONFIG,
    'diff',
    '--find-renames',
    '-l7000',
    '--diff-filter=R',
    '--name-status',
    '-z',
    before,
    after,
  ]).split('\0');

  return new Map(
    parts.flatMap((_, index) =>
      index % 3 === 2 && !`${parts[index - 1]}${parts[index]}`.includes('\ufffd')
        ? [/** @type {[string, string]} */ ([parts[index], parts[index - 1]])]
        : [],
    ),
  );
}

/**
 * The same for a merge: what differs from each of its parents, for Git doesn't show such a file beside several.
 *
 * @param {string} commit @param {string[]} parents @param {string[]} paths Files that differ from all of them.
 */
function hiddenInMerge(commit, parents, paths) {
  const [first, ...others] = parents.map((parent) => {
    const renamed = renamesBetween(parent, commit);
    const lines = hiddenLines([parent, commit]).filter(({ path }) => paths.includes(path));
    const moved = new Set(lines.flatMap(({ path }) => (renamed.has(path) ? [path] : [])));

    return [
      ...lines.filter(({ path }) => !moved.has(path)),
      // Compared with what it was there, not with nothing.
      ...[...moved].flatMap((path) =>
        uncovered(
          addedLines(['--text', `${parent}:${renamed.get(path)}`, `${commit}:${path}`]).map((one) => ({
            ...one,
            path,
          })),
        ),
      ),
    ];
  });
  const seen = others.map((lines) => new Set(lines.map(({ path, line }) => `${line} ${path}`)));

  return first.filter(({ path, line }) => seen.every((lines) => lines.has(`${line} ${path}`)));
}

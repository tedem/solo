// What commits and the index bring: the paths, and the lines they add.
import { askGit, git } from './git.js';

/**
 * @typedef {{ path: string, line: number, text: string, open?: boolean, link?: boolean }} AddedLine `open`: The file ends here, without a newline. `link`: It is where a symbolic link points to.
 */

/**
 * What is checked: the index, or a commit. `diff` is for `git diff`, and `before` and `after` stand before a path on
 * each side.
 *
 * @typedef {object} Source
 * @property {string[]} diff
 * @property {string} before
 * @property {string} after
 * @property {string} [commit]
 * @property {() => string} email The author's.
 * @property {() => string[]} paths Files that are added or changed.
 * @property {() => AddedLine[]} lines
 */

/** Someone's own config may ask for something else. */
const FORM = [
  '--unified=0',
  // Lines between two parts, or what changed inside a submodule.
  '--inter-hunk-context=0',
  '--submodule=short',
  '--no-color',
  '--no-ext-diff',
  '--no-renames',
  '--diff-filter=ACMT',
  '--src-prefix=a/',
  '--dst-prefix=b/',
];
const CONFIG = ['-c', 'core.quotePath=false', '-c', 'log.showRoot=true'];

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
 * @param {string} diff
 */
function parse(diff) {
  /** @type {AddedLine[]} */
  let read = [];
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
      added = !gone && !signs.includes(' ');

      if (added) {
        read.push({ path, line, text: text.slice(old.length), ...(link ? { link } : {}) });
      }

      if (!gone) {
        line += 1;
        left -= 1;
      }
    } else if (text.startsWith('\\ ')) {
      if (added && left === 0) {
        read[read.length - 1].open = true;
      }
    } else if (text.startsWith('diff --')) {
      link = false;
    } else if (/^(?:new file mode|index \S+) 120000$/.test(text)) {
      link = true;
    } else if (text.startsWith('+++ ')) {
      path = unquoted(text.slice(4).replace(/\t$/, '')).slice(2);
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
        read = [];
        commits.set(commit, read);
      }
    }
  }

  return commits;
}

/** The lines a commit adds. @param {string[]} args For `git diff`. */
export const addedLines = (args) =>
  /** @type {AddedLine[]} */ (parse(git([...CONFIG, 'diff', ...FORM, ...args])).get(''));

/** Files that are added or changed. @param {string[]} args For `git diff`. */
export const changedPaths = (args) =>
  git(['diff', ...args, '--name-only', '--no-renames', '--diff-filter=ACMT', '-z'])
    .split('\0')
    .filter(Boolean);

/** What is staged. @returns {Source} */
export function staged() {
  const diff = ['--cached'];
  /** @type {AddedLine[] | undefined} */
  let read;

  return {
    diff,
    before: 'HEAD:',
    after: ':',
    email: () => /<(.*)> \d+ [+-]\d+$/.exec(askGit('var', 'GIT_AUTHOR_IDENT'))?.[1] ?? '',
    paths: () => changedPaths(diff),
    lines: () => (read ??= addedLines(diff)),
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

  /** The lines of some commits, not of all at once: They may be too many to keep. @type {Map<string, AddedLine[]>} */
  let read = new Map();
  let group = -1;
  const readFor = (/** @type {number} */ index) => {
    const wanted = Math.floor(index / AT_ONCE);

    if (wanted !== group) {
      const some = commits.slice(wanted * AT_ONCE, (wanted + 1) * AT_ONCE);
      read = new Map(logged(['--format=commit %H', '--cc', '-p', ...FORM], some).flatMap((log) => [...parse(log)]));
      group = wanted;
    }

    return read;
  };
  const about = logged(['--format=%P%x00%ae'], commits)
    .flatMap((log) => log.trimEnd().split('\n'))
    .map((entry) => entry.split('\0'));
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
    // A first commit has the empty tree before it.
    const parent = () => parents[0] ?? git(['hash-object', '-t', 'tree', '--stdin'], '').trim();

    return {
      get diff() {
        return [parent(), commit];
      },
      get before() {
        return `${parent()}:`;
      },
      after: `${commit}:`,
      commit,
      email: () => email,
      paths: () => changed.get(commit) ?? [],
      lines: () => readFor(index).get(commit) ?? [],
    };
  });
}

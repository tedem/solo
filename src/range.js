// The commits `solo check` and `solo commit-msg --from` look at.
import { existsSync, readFileSync } from 'node:fs';
import { askGit, git, parentsOf } from './git.js';

/** Whether GitLab made the commit it runs for: the branch merged into its target, to see how both work together. */
const isMergedByGitLab = () =>
  /^(?:merged_result|merge_train)$/.test(process.env.CI_MERGE_REQUEST_EVENT_TYPE ?? '') &&
  askGit('rev-parse', '--verify', '--quiet', 'HEAD^2') !== '';

/**
 * Whether GitHub made the commit it runs for: a pull request merged into its target. When the workflow checks out the
 * branch itself, the merge on top is one that a person made.
 */
function isMergedByGitHub() {
  const [, merged] = process.env.GITHUB_BASE_REF ? parentsOf('HEAD') : [];
  const { pull_request: found } = merged ? readEvent() : {};

  return (
    Boolean(merged) &&
    (merged === found?.head?.sha ||
      /^Merge [0-9a-f]{40,64} into [0-9a-f]{40,64}$/.test(askGit('show', '-s', '--format=%s', 'HEAD')))
  );
}

/** The commits a clone without the whole history ends at: What is before them is missing. Git also names the very first commit there. */
function cutOff() {
  const file = askGit('rev-parse', '--git-path', 'shallow');
  return file && existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter((id) => id && /^parent /m.test(askGit('cat-file', 'commit', id).split('\n\n', 1)[0]))
    : [];
}

/** How to get the whole history in a CI. */
const FETCH_ALL =
  'In a CI, fetch the whole history, such as with "fetch-depth: 0" in actions/checkout, or "GIT_DEPTH: 0" in GitLab';

/** Whether a commit is in this clone. @param {string} id */
const isHere = (id) => askGit('rev-parse', '--verify', '--quiet', `${id}^{commit}`) !== '';

/** What GitHub tells of the event it runs for, or nothing elsewhere. */
function readEvent() {
  const { GITHUB_EVENT_PATH: path } = process.env;
  return path ? JSON.parse(readFileSync(path, 'utf8')) : {};
}

/** The name of the main branch, as the CI tells it: Its clone doesn't know. */
const nameOfMain = () => process.env.CI_DEFAULT_BRANCH ?? readEvent().repository?.default_branch;

/** Whether the CI runs for the main branch itself. */
function isOnMain() {
  const { CI_COMMIT_BRANCH: branch, GITHUB_REF: ref } = process.env;
  const name = nameOfMain();

  return Boolean(name) && (branch === name || ref === `refs/heads/${name}`);
}

/** Where this branch left the main one: for one that has nothing before it. */
function mainBranch() {
  const name = nameOfMain();
  const found =
    (name && askGit('rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`)) ||
    askGit('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/HEAD');

  // All commits would count otherwise, those of the main one too.
  if (name && !found) {
    throw new Error(`the branch ${name} isn't here. ${FETCH_ALL}`);
  }

  return found;
}

/**
 * The commit a push came after. A new branch has none. A push that replaced commits left the old one on no branch, so
 * that not even a whole clone has it.
 *
 * @param {string | undefined} id As the CI names it, or nothing when no push started it. @param {boolean} [pushed]
 */
function pushedAfter(id, pushed = id !== undefined) {
  const first = /^0*$/.test(id ?? '');

  if (isOnMain()) {
    // Without a push, nothing is new on it, unless another branch is checked out. After its first one, or when what was before is gone, all is.
    return pushed ? (first || (isGone(`${id}`) && !isHere(`${id}`)) ? '' : `${id}`) : mainBranch();
  }

  return first || isGone(`${id}`) ? mainBranch() : `${id}`;
}

/** Whether a commit isn't before this one anymore. In a clone that is cut off, it can't be told. @param {string} id */
const isGone = (id) =>
  askGit('rev-parse', '--is-shallow-repository') === 'false' && askGit('merge-base', id, 'HEAD') !== id;

/** Where the commits begin that no remote has, for a branch without an upstream. Empty when it can't be told. */
function unpushed() {
  if (!askGit('symbolic-ref', '--quiet', 'HEAD') || !askGit('for-each-ref', '--count=1', 'refs/remotes')) {
    return '';
  }

  const [first] = askGit('rev-list', '--reverse', '--topo-order', 'HEAD', '--not', '--remotes').split('\n');

  // When the remote has them all, none is left to check.
  return first ? (parentsOf(first)[0] ?? '') : askGit('rev-parse', '--verify', '--quiet', 'HEAD');
}

/** The commit before the first to check, as the CI names it, or as this branch left its remote. Empty when all count. */
function before() {
  const { env } = process;

  if (isMergedByGitLab()) {
    return askGit('rev-parse', 'HEAD^1');
  }

  if (env.GITHUB_BASE_REF) {
    return `origin/${env.GITHUB_BASE_REF}`;
  }

  if (env.GITHUB_EVENT_PATH) {
    const { merge_group: queued, before: id } = readEvent();
    return pushedAfter(queued?.base_sha ?? id);
  }

  if (env.CI_MERGE_REQUEST_DIFF_BASE_SHA) {
    return env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
  }

  if (env.CI_COMMIT_BEFORE_SHA) {
    // Without a commit before, a schedule or a person may have started it, and no push. In a pipeline that another one
    // started, the first push of the main branch can't be told from that.
    return pushedAfter(
      env.CI_COMMIT_BEFORE_SHA,
      !/^0*$/.test(env.CI_COMMIT_BEFORE_SHA) || (env.CI_PIPELINE_SOURCE ?? 'push') === 'push',
    );
  }

  return ofRemote() || mainBranch() || unpushed();
}

/**
 * What the remote has of this branch. Its upstream may also be another branch here. In a CI, the remote has all of it
 * already. Its commits then begin where it left the main branch, as far as the clone can tell.
 */
function ofRemote() {
  const found = askGit('rev-parse', '--symbolic-full-name', '@{upstream}').startsWith('refs/remotes/')
    ? askGit('rev-parse', '--verify', '--quiet', '@{upstream}')
    : '';

  const isWhole = process.env.CI && found !== '' && found === askGit('rev-parse', 'HEAD');
  const main = isWhole ? askGit('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/HEAD') : '';

  if (!main || askGit('merge-base', main, 'HEAD') === '') {
    return found;
  }

  // In a clone that is cut off, some of them may be missing.
  const cut = cutOff();
  return cut.length > 0 &&
    askGit('rev-list', `${main}..HEAD`)
      .split('\n')
      .some((id) => cut.includes(id))
    ? found
    : '';
}

/**
 * What to leave out of the commits, for `git rev-list`: those that were checked where they come from. A merge, or a
 * branch made from another one, brings them in.
 *
 * @returns {string[]}
 */
function seenElsewhere() {
  const { env } = process;

  if (env.GITHUB_BASE_REF || env.CI_MERGE_REQUEST_DIFF_BASE_SHA || isMergedByGitLab()) {
    return [];
  }

  if (env.GITHUB_EVENT_PATH || env.CI_COMMIT_BEFORE_SHA) {
    const main = isOnMain() || !nameOfMain() ? '' : `refs/remotes/origin/${nameOfMain()}`;
    return main && askGit('rev-parse', '--verify', '--quiet', main) ? ['--not', main] : [];
  }

  // In another CI, the remote has them all.
  return env.CI && !ofRemote() && mainBranch() ? [] : ['--not', '--remotes'];
}

/**
 * @param {string[]} args `--from <commit>` and `--to <commit>`.
 * @returns {{ from: string, to: string, commits: string[], all: string[], isPart: boolean, isUnsure: boolean }} `from` is empty when all commits count. Oldest first; `all` has the merges too. `isPart`: Between `from` and `to` may be others, which don't count. `isUnsure`: None was found, in a CI that doesn't say where they begin.
 */
export function readRange(args) {
  /** @type {Record<string, string>} */
  const given = {};

  for (let index = 0; index < args.length; index += 2) {
    if (!['--from', '--to'].includes(args[index]) || !args[index + 1]) {
      throw new Error('solo check takes --from <commit> and --to <commit>, or nothing');
    }

    given[args[index].slice(2)] = args[index + 1];
  }

  const to = given.to ?? 'HEAD';
  const start = given.from ?? before();

  if (start && !isHere(start)) {
    throw new Error(`the commit ${start} isn't here. ${FETCH_ALL}`);
  }

  // A branch with a history of its own has nothing in common with it, so that all of its commits count.
  const from = start && askGit('merge-base', start, to) ? start : '';

  const known = given.from || given.to ? [] : seenElsewhere();
  const list = (/** @type {string[]} */ ...more) =>
    git(['rev-list', '--reverse', '--topo-order', ...more, from ? `${from}..${to}` : to, ...known])
      .split('\n')
      .filter(Boolean);
  const every = list();
  const cut = cutOff();

  // The last commit there is would count as the first of the repository, and the ones before it would go unseen.
  if (every.some((commit) => cut.includes(commit))) {
    throw new Error(`some of the commits to check aren't here. ${FETCH_ALL}`);
  }

  // What GitHub checks out for a pull request is a merge of its own, on top, and so is a merged result in GitLab.
  const own = isMergedByGitHub() || isMergedByGitLab() ? git(['rev-parse', 'HEAD']).trim() : '';
  const commits = list('--no-merges');

  return {
    from,
    to,
    commits,
    all: every.filter((commit) => commit !== own || commits.includes(commit)),
    isPart: known.length > 0,
    isUnsure:
      every.length === 0 &&
      Boolean(process.env.CI) &&
      !given.from &&
      !process.env.GITHUB_EVENT_PATH &&
      !process.env.CI_COMMIT_BEFORE_SHA,
  };
}

/** What chooses commits in a way that is left to commitlint, or names a message instead. */
const OTHERS = /^(?:--(?:path|git-log-args|cwd|last|edit|env|help|version|print-config)(?:=|$)|-[dleEhv])/;

/**
 * The commits `solo commit-msg` is asked for with `--from`, `--to`, or `--from-last-tag`.
 *
 * @param {string[]} args
 * @returns {{ commits: string[], rest: string[] } | undefined} Newest first, with the other options. Nothing when
 *   the arguments name no range, or one that commitlint has its own answer to.
 */
export function namedRange(args) {
  /** @type {Record<string, string | undefined>} */
  const given = {};
  const rest = [];
  let lastTag = false;

  for (let index = 0; index < args.length; index += 1) {
    const [, long, short, value] = /^(?:--(from|to)(?![^=])|-([ft]))=?(.*)$/.exec(args[index]) ?? [];

    if (long || short) {
      given[long ?? (short === 'f' ? 'from' : 'to')] = value || args[(index += 1)];
    } else if (args[index] === '--from-last-tag') {
      lastTag = true;
    } else {
      rest.push(args[index]);
    }
  }

  const { to = 'HEAD' } = given;
  const from = given.from ?? (lastTag ? askGit('describe', '--tags', '--abbrev=0', '--first-parent') : '');

  // Without a tag, or a value, there is no range to read.
  if (
    (!('from' in given || 'to' in given) && !from) ||
    ('from' in given && !from) ||
    rest.some((arg) => OTHERS.test(arg))
  ) {
    return undefined;
  }

  // In a clone without the whole history, commits would be missing from the range unseen.
  if (from && askGit('merge-base', from, to) === '') {
    throw new Error(`${from} and ${to} have no commit in common here. In a CI, fetch the whole history`);
  }

  const commits = git(['rev-list', from ? `${from}..${to}` : to, '--'])
    .split('\n')
    .filter(Boolean);

  return commits.length > 0 ? { commits, rest } : undefined;
}

/**
 * The pull request a CI runs for, or the merge request in GitLab, from what the CI says by itself.
 *
 * @returns {{ title: string, merged: string } | undefined} `merged` is the first line a squash merge proposes.
 */
export function readPullRequest() {
  const { env } = process;

  if (env.CI_MERGE_REQUEST_TITLE) {
    // GitLab marks a draft in its title, and merges it only without the mark.
    const title = env.CI_MERGE_REQUEST_TITLE.replace(/^(?:draft: |\[draft\] |\(draft\) )/i, '');
    return { title, merged: title };
  }

  const { pull_request: found } = readEvent();

  return found?.title ? { title: found.title, merged: `${found.title} (#${found.number})` } : undefined;
}

/**
 * The commit a squash merge of the range would make, so that its message can be judged by all of its files. No
 * branch has it, and Git clears it away in time.
 *
 * @param {string} from @param {string} to
 */
export function squashed(from, to) {
  const parent = askGit('merge-base', from, to) || from;
  // A CI has no name set for Git.
  const author = ['-c', 'user.name=Solo', '-c', 'user.email=solo@localhost'];

  return git([...author, 'commit-tree', `${to}^{tree}`, '-p', parent, '-m', 'squashed']).trim();
}

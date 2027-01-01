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
  const { GITHUB_BASE_REF: target, GITHUB_EVENT_PATH: path } = process.env;
  const [, merged] = target ? parentsOf('HEAD') : [];
  const { pull_request: found } = merged && path ? JSON.parse(readFileSync(path, 'utf8')) : {};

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

/** The commit before the first to check, as the CI names it, or as this branch left its remote. */
function before() {
  const { env } = process;

  if (isMergedByGitLab()) {
    return askGit('rev-parse', 'HEAD^1');
  }

  if (env.GITHUB_BASE_REF) {
    return `origin/${env.GITHUB_BASE_REF}`;
  }

  if (env.GITHUB_EVENT_PATH) {
    const id = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).before;
    return /^0*$/.test(id ?? '') ? '' : id;
  }

  if (env.CI_MERGE_REQUEST_DIFF_BASE_SHA) {
    return env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
  }

  if (env.CI_COMMIT_BEFORE_SHA) {
    return /^0*$/.test(env.CI_COMMIT_BEFORE_SHA) ? '' : env.CI_COMMIT_BEFORE_SHA;
  }

  return askGit('rev-parse', '--verify', '--quiet', '@{upstream}');
}

/**
 * @param {string[]} args `--from <commit>` and `--to <commit>`.
 * @returns {{ from: string, to: string, commits: string[], all: string[] }} `from` is empty when all commits count. Oldest first; `all` has the merges too.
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
  // The very first push has nothing before it, nor has a new branch: from where it left the main one.
  const from = given.from ?? (before() || askGit('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/HEAD'));

  if (from && askGit('rev-parse', '--verify', '--quiet', `${from}^{commit}`) === '') {
    throw new Error(`the commit ${from} isn't here. ${FETCH_ALL}`);
  }

  const list = (/** @type {string[]} */ ...more) =>
    git(['rev-list', '--reverse', '--topo-order', ...more, from ? `${from}..${to}` : to])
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

  return { from, to, commits, all: every.filter((commit) => commit !== own || commits.includes(commit)) };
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

  const { pull_request: found } = env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) : {};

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

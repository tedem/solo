// `solo check`, as a CI runs it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { BIN, PACKAGE, TOKEN, config, dir, env, files, git, run, solo, withRemote, write } from './repository.js';

test('a pull request from a fork may keep the name of its branch', () => {
  config('{ commitMessage: false, branch: true }');
  withRemote();
  git('push', '-u', 'origin', 'main');
  const check = (/** @type {string} */ from) => {
    const repo = (/** @type {string} */ name) => ({ repo: { full_name: name } });
    write('node_modules/event.json', JSON.stringify({ pull_request: { head: repo(from), base: repo('a/b') } }));
    Object.assign(env, {
      GITHUB_BASE_REF: 'main',
      GITHUB_HEAD_REF: 'My_Branch',
      GITHUB_EVENT_PATH: join(dir, 'node_modules/event.json'),
    });

    try {
      return solo('check').status;
    } finally {
      delete env.GITHUB_BASE_REF;
      delete env.GITHUB_HEAD_REF;
      delete env.GITHUB_EVENT_PATH;
    }
  };

  assert.equal(check('c/b'), 1);
  config('{ commitMessage: false, branch: { forks: false } }');
  assert.equal(check('c/b'), 0);
  assert.equal(check('a/b'), 1, 'the own ones are looked at');
  env.GITHUB_WORKSPACE = PACKAGE;
  const elsewhere = check('a/b');
  delete env.GITHUB_WORKSPACE;
  assert.equal(elsewhere, 0, 'a repository that a test makes has a branch of its own');
});

test('check finds what got past the hooks', () => {
  config(`{ secrets: true, prePush: 'node say.js' }`);
  write('say.js', '\n');
  withRemote();
  git('push', '-u', 'origin', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'feat: add page');
  assert.match(
    solo('check').output,
    /✓ Commit messages  1 passed\n  ✓ Quick checks     1 passed\n  ✓ node say\.js .*\n\n  All passed\. 1 commit checked/,
  );

  write('a.txt', `${TOKEN}\n`);
  git('add', '-A');
  git('commit', '-q', '-m', 'added the token');
  git('rm', '-q', 'a.txt');
  git('commit', '-q', '-m', 'chore: remove it');
  const { status, output } = solo('check');
  assert.equal(status, 1);
  assert.match(output, /1 of 3 refused/);
  assert.match(output, /1 problem in [0-9a-f]{7}: added the token/);
  assert.match(output, /GitHub token in a\.txt:1, in commit [0-9a-f]{7}/, 'though a later commit takes it out');
  assert.match(output, /✓ node say\.js/, 'the commands run all the same');

  assert.equal(solo('check', '--from', 'HEAD~1').status, 0);
  assert.match(solo('check', '--from', 'nothing').output, /fetch-depth: 0/);
  env.GITHUB_BASE_REF = 'main';
  const pullRequest = solo('check').output;
  delete env.GITHUB_BASE_REF;
  assert.match(pullRequest, /1 of 3 refused/);
  assert.equal(solo('check', '--nope').status, 1);
});

/** The rule that says where the app is. */
const RULES = `commitMessage: { rules: { 'type-fits-files': [2, 'always', { add: { app: ['src/**'] } }] } }`;

/** Makes a branch of two commits, for a pull request. */
function pullRequest() {
  config(`{ ${RULES}, pullRequest: true }`);
  withRemote();
  git('push', '-u', 'origin', 'main');
  files({ 'src/a.js': '' });
  git('add', '-A');
  git('commit', '-q', '-m', 'feat: add page');
  // Its last commit alone wouldn't fit the title.
  files({ 'a.md': '' });
  git('add', '-A');
  git('commit', '-q', '-m', 'docs: explain page');
}

/** Runs `solo check` as GitHub does for a pull request with this title. @param {string} title */
function checkTitle(title) {
  write('node_modules/event.json', JSON.stringify({ pull_request: { title, number: 12 } }));
  Object.assign(env, { GITHUB_BASE_REF: 'main', GITHUB_EVENT_PATH: join(dir, 'node_modules/event.json') });

  try {
    return solo('check');
  } finally {
    delete env.GITHUB_BASE_REF;
    delete env.GITHUB_EVENT_PATH;
  }
}

test('check looks at the title of a pull request, as a squash merge takes it', () => {
  pullRequest();
  const accepted = checkTitle('feat: add page');
  assert.equal(accepted.status, 0, accepted.output);
  assert.match(accepted.output, /✓ Commit messages     2 passed\n  ✓ Pull request title  feat: add page\n/);

  const refused = checkTitle('Added stuff.');
  assert.equal(refused.status, 1);
  assert.match(refused.output, /✓ Commit messages     2 passed\n  ✕ Pull request title  2 problems: Added stuff\.\n/);
  assert.match(checkTitle('feat: add page.').output, /leave out the period/, "the number doesn't hide it");
  assert.match(checkTitle('docs: add page').output, /type-fits-files/, 'by the files of all commits');

  assert.doesNotMatch(solo('check').output, /Pull request/, 'outside of a pull request');
  config(`{ ${RULES} }`);
  assert.equal(checkTitle('Added stuff.').status, 0, 'off unless set');
});

test('the number of a pull request counts in the title only by the rules of commitlint', () => {
  pullRequest();
  const long = `feat: add ${'x'.repeat(40)}`;
  assert.equal(checkTitle(`${long}x`).status, 1);
  assert.equal(checkTitle(long.slice(0, 44)).status, 0);

  assert.equal(checkTitle(long).status, 0, "the number doesn't count in the strict style");

  config(
    `{ commitMessage: { style: 'conventional', rules: { 'header-max-length': [2, 'always', 50] } }, pullRequest: true }`,
  );
  assert.equal(checkTitle(long).status, 1, "it counts in commitlint's own rule");
  assert.equal(checkTitle(long.slice(0, 44)).status, 0);
});

test('check looks at the title of a merge request too', () => {
  pullRequest();
  Object.assign(env, {
    CI_MERGE_REQUEST_DIFF_BASE_SHA: 'origin/main',
    CI_MERGE_REQUEST_TITLE: 'Draft: feat: add page',
  });
  const draft = solo('check');
  env.CI_MERGE_REQUEST_TITLE = 'Added stuff';
  const merge = solo('check');
  delete env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
  delete env.CI_MERGE_REQUEST_TITLE;
  assert.equal(draft.status, 0, draft.output);
  assert.equal(merge.status, 1);
});

test('a merge that GitLab made to test a branch is none of its commits', () => {
  config('{ commitMessage: false, history: { unsigned: false } }');
  withRemote();
  const base = git('rev-parse', 'HEAD').output.trim();
  git('switch', '-q', '-c', 'feat/a');
  git('commit', '-q', '--allow-empty', '-m', 'feat: add page');
  git('switch', '-q', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'feat: add other');
  git('merge', '-q', '--no-ff', '--no-edit', 'feat/a');
  env.CI_MERGE_REQUEST_DIFF_BASE_SHA = base;
  const own = solo('check');
  env.CI_MERGE_REQUEST_EVENT_TYPE = 'merged_result';
  const merged = solo('check');
  delete env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
  delete env.CI_MERGE_REQUEST_EVENT_TYPE;
  assert.match(own.output, /merges a branch/, 'one that a person made');
  assert.equal(merged.status, 0, merged.output);
  assert.match(merged.output, /✓ Git history +1 commit\n/);
});

test('check stops when the clone lacks some of the commits', () => {
  config('{ commitMessage: false }');
  withRemote();
  git('commit', '-q', '--allow-empty', '-m', 'feat: one');
  git('commit', '-q', '--allow-empty', '-m', 'feat: two');
  const clone = join(dir, 'node_modules/clone');
  git('clone', '-q', '--depth', '2', pathToFileURL(dir).href, clone);
  git('-C', clone, 'remote', 'remove', 'origin');
  const check = (/** @type {string[]} */ ...args) =>
    spawnSync(process.execPath, [BIN, 'check', ...args], { cwd: clone, env, encoding: 'utf8' });
  const cut = check();
  assert.equal(cut.status, 1);
  assert.match(cut.stderr, /aren't here\. In a CI, fetch the whole\s+history[\s\S]*GIT_DEPTH: 0/);
  const known = check('--from', 'HEAD~1');
  assert.equal(known.status, 0, known.stdout + known.stderr);

  // Three commits at a depth of three: None is missing, though Git lists the first.
  git('-C', clone, 'fetch', '-q', '--depth', '3', pathToFileURL(dir).href, 'main');
  const whole = check();
  assert.match(whole.stdout, /3 commits checked/, whole.stderr);
});

test('check looks at what a merge brings of its own', () => {
  config('{ commitMessage: false, secrets: true, conflicts: true, whitespace: true }');
  withRemote();
  git('push', '-u', 'origin', 'main');
  git('switch', '-q', '-c', 'feat/two');
  write('two.txt', 'two \n');
  git('add', '-A');
  git('commit', '-q', '-m', 'feat: add two');
  git('push', 'origin', 'feat/two');
  git('switch', '-q', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'feat: add one');
  git('merge', '-q', '--no-ff', '--no-commit', 'feat/two');
  write('own.txt', `one\n${TOKEN}\n`);
  write('bytes.txt', `\0\n<<<<<<< HEAD\n`);
  git('add', '-A');
  git('commit', '-q', '-m', "Merge branch 'feat/two'");
  const { status, output } = solo('check', '--from', 'origin/feat/two');
  assert.equal(status, 1);
  assert.match(output, /Quick checks +2 problems/);
  assert.match(output, /GitHub token in own\.txt:2, in commit [0-9a-f]{7}/);
  assert.match(output, /conflict marker "<<<<<<<" left in bytes\.txt:2, in commit [0-9a-f]{7}/);
});

test('a merge that a person made is looked at, also on top of a pull request', () => {
  config('{ commitMessage: false, history: { unsigned: false } }');
  withRemote();
  git('push', '-u', 'origin', 'main');
  git('switch', '-q', '-c', 'feat/two');
  git('commit', '-q', '--allow-empty', '-m', 'feat: add two');
  git('switch', '-q', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'feat: add one');
  git('merge', '-q', '--no-ff', '--no-edit', 'feat/two');
  const id = (/** @type {string} */ name) => git('rev-parse', name).output.trim();
  const check = (/** @type {string} */ sha) => {
    write('node_modules/event.json', JSON.stringify({ pull_request: { head: { sha } } }));
    Object.assign(env, { GITHUB_BASE_REF: 'main', GITHUB_EVENT_PATH: join(dir, 'node_modules/event.json') });

    try {
      return solo('check').output;
    } finally {
      delete env.GITHUB_BASE_REF;
      delete env.GITHUB_EVENT_PATH;
    }
  };

  assert.match(check(id('HEAD')), /merges a branch/, 'the branch itself is checked out');
  assert.doesNotMatch(check(id('feat/two')), /merges a branch/, 'GitHub merged it to test it');

  // The one GitHub made is on top, and a person's below it.
  const own = id('HEAD');
  const made = git(
    'commit-tree',
    'HEAD^{tree}',
    '-p',
    'origin/main',
    '-p',
    own,
    '-m',
    `Merge ${own} into ${id('main~1')}`,
  );
  git('reset', '-q', '--hard', made.output.trim());
  env.GITHUB_BASE_REF = 'main';
  const named = solo('check', '--from', 'origin/main', '--to', own).output;
  delete env.GITHUB_BASE_REF;
  assert.match(named, /merges a branch/);
  assert.doesNotMatch(check(id('main~1')), new RegExp(`${id('HEAD').slice(0, 7)} merges`), 'the event may be older');
});

test('check finds the name of the branch in GitLab', () => {
  config('{ commitMessage: false, branch: { forks: false } }');
  withRemote();
  git('push', '-u', 'origin', 'main');
  git('checkout', '-q', '--detach');
  const check = (/** @type {Record<string, string>} */ more) => {
    Object.assign(env, more);

    try {
      return solo('check').status;
    } finally {
      Object.keys(more).forEach((name) => delete env[name]);
    }
  };

  assert.equal(check({ CI_COMMIT_BRANCH: 'My_Branch' }), 1);
  assert.equal(check({ CI_COMMIT_BRANCH: 'feat/two' }), 0);
  const ofRequest = { CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'My_Branch', CI_MERGE_REQUEST_PROJECT_ID: '1' };
  assert.equal(check({ ...ofRequest, CI_MERGE_REQUEST_SOURCE_PROJECT_ID: '1' }), 1);
  assert.equal(check({ ...ofRequest, CI_MERGE_REQUEST_SOURCE_PROJECT_ID: '2' }), 0, 'a fork');
});

test('a merge that leaves a file empty hides no commit after it', () => {
  config('{ commitMessage: false, secrets: true }');
  withRemote();
  write('notes.txt', 'one\ntwo\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'docs: add notes');
  git('push', '-u', 'origin', 'main');
  git('switch', '-q', '-c', 'feat/two');
  git('commit', '-q', '--allow-empty', '-m', 'feat: add two');
  git('switch', '-q', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'feat: add one');
  git('merge', '-q', '--no-ff', '--no-commit', 'feat/two');
  write('notes.txt', '');
  git('commit', '-q', '-a', '-m', "Merge branch 'feat/two'");
  write('c.txt', `one\n${TOKEN}\n`);
  git('add', '-A');
  git('commit', '-q', '-m', 'feat: add c');
  const { status, output } = solo('check');
  assert.equal(status, 1);
  assert.match(output, /Quick checks +1 problem\n\n    ✕ GitHub token in c\.txt:2/);
});

/** Runs `solo check` with what a CI sets, and with its event when GitHub has one. @param {Record<string, string>} more @param {object} [event] */
function checkInCI(more, event) {
  const set = { ...more, ...(event ? { GITHUB_EVENT_PATH: join(dir, 'node_modules/event.json') } : {}) };
  write('node_modules/event.json', JSON.stringify(event ?? {}));
  Object.assign(env, set);

  try {
    return solo('check');
  } finally {
    Object.keys(set).forEach((name) => delete env[name]);
  }
}

/** Pushes `trunk` with a message that is refused, and makes a branch with one commit on it. Returns what `trunk` is at. */
function branchOffMain() {
  config(`{ prePush: { run: 'node say.js', files: 'say.js' } }`);
  write('say.js', '\n');
  git('branch', '-m', 'trunk');
  withRemote();
  git('commit', '-q', '--allow-empty', '-m', 'an old one');
  git('push', 'origin', 'trunk');
  git('switch', '-q', '-c', 'feat/two');
  git('commit', '-q', '--allow-empty', '-m', 'feat: add two');

  return git('rev-parse', 'trunk').output.trim();
}

const NONE = '0'.repeat(40);
const GONE = '1'.repeat(40);
const repository = { default_branch: 'trunk' };
const ONE = /All passed\. 1 commit checked/;

/** @param {string} ref @param {string} [before] */
const onGitHub = (ref, before) => checkInCI({ GITHUB_REF: ref }, { before, ref, repository }).output;
/** @param {string} name @param {string} before @param {Record<string, string>} [more] */
const onGitLab = (name, before, more) =>
  checkInCI({ CI_COMMIT_BEFORE_SHA: before, CI_DEFAULT_BRANCH: 'trunk', CI_COMMIT_BRANCH: name, ...more }).output;

test('a new branch is checked from where it left the main one', () => {
  branchOffMain();
  assert.match(solo('check').output, ONE, 'one that was never pushed');
  git('push', 'origin', 'HEAD:feat/two');
  assert.match(solo('check').output, /0 commits checked/, 'one that was pushed without an upstream');
  git('update-ref', '-d', 'refs/remotes/origin/feat/two');
  assert.match(onGitHub('refs/heads/feat/two', NONE), ONE);
  assert.match(onGitLab('feat/two', NONE), ONE);

  // The first push of the main one has nothing before it, though the remote has it by now.
  git('push', 'origin', 'HEAD:trunk');
  git('remote', 'set-head', 'origin', 'trunk');
  assert.match(onGitHub('refs/heads/trunk', NONE), /1 of 3 refused/);
  assert.match(onGitLab('trunk', NONE), /1 of 3 refused/);

  git('remote', 'set-head', 'origin', '--delete');
  git('update-ref', '-d', 'refs/remotes/origin/trunk');
  assert.match(onGitHub('refs/heads/feat/two', NONE), /the branch trunk isn't here\. In a CI,\s+fetch the whole/);
});

test('what a merge brings from the main branch is checked there', () => {
  branchOffMain();
  git('push', '-u', 'origin', 'HEAD:feat/two');
  git('switch', '-q', 'trunk');
  git('commit', '-q', '--allow-empty', '-m', 'Others Commit.');
  git('push', 'origin', 'trunk');
  git('switch', '-q', 'feat/two');
  git('merge', '-q', '--no-edit', '--no-ff', 'trunk');
  assert.doesNotMatch(solo('check').output, /refused/);
  git('branch', '--unset-upstream');
  git('remote', 'set-head', 'origin', '--delete');
  assert.doesNotMatch(solo('check').output, /refused/, 'without an upstream');
  const before = git('rev-parse', 'HEAD^1').output.trim();
  assert.match(onGitHub('refs/heads/feat/two', before), /0 commits checked/);
  assert.match(onGitLab('feat/two', before), /0 commits checked/);
});

test('what others pushed is left out, and what nobody pushed is not', () => {
  branchOffMain();
  git('push', '-u', 'origin', 'HEAD:feat/two');
  git('switch', '-q', 'trunk');
  write('o.md', 'We saw the the cat.\n');
  git('add', '-f', 'o.md');
  git('commit', '-q', '--no-verify', '-m', 'docs: add cat');
  git('push', 'origin', 'trunk');
  git('switch', '-q', 'feat/two');
  git('rebase', '-q', 'trunk');
  assert.match(solo('check').output, ONE, 'the text of another');

  git('switch', '-q', '-c', 'develop', 'trunk');
  git('commit', '-q', '--allow-empty', '-m', 'Others Commit.');
  git('push', 'origin', 'develop');
  git('remote', 'set-head', 'origin', 'trunk');
  git('switch', '-q', '--no-track', '-c', 'feat/three');
  git('commit', '-q', '--allow-empty', '-m', 'feat: add three');
  assert.match(solo('check').output, ONE, 'made from another branch');

  git('switch', '-q', '-c', 'feat/four', 'trunk');
  git('commit', '-q', '--allow-empty', '-m', 'Bad One.');
  git('switch', '-q', '--track', '-c', 'feat/five', 'feat/four');
  assert.match(solo('check').output, /1 of 1 refused/, 'its upstream is a branch here');
  // In another CI, the remote has the branch already.
  git('push', 'origin', 'feat/five');
  assert.match(solo('check').output, /0 commits checked/);
  env.CI = 'true';
  const { output } = solo('check');
  // Nor does a clone always know which branch is the main one.
  git('remote', 'set-head', 'origin', '-d');
  const named = solo('check');
  git('switch', '-q', '--detach');
  const detached = solo('check');
  // A clone of one branch has an upstream, which holds all of it.
  git('switch', '-q', 'feat/five');
  git('branch', '--set-upstream-to=origin/feat/five');
  const tracked = solo('check');
  git('remote', 'set-head', 'origin', 'trunk');
  const both = solo('check').output;
  delete env.CI;
  assert.match(output, /1 of 1 refused/);
  assert.match(both, /1 of 1 refused/);

  // What can't be told stops nobody, but isn't passed over in silence either.
  for (const { status, output: all } of [named, detached, tracked]) {
    assert.equal(status, 0, all);
    assert.match(all, /! Commits\s+none found[\s\S]*solo check --from <commit>/);
  }
});

test('a clone that is cut off stops nobody in a CI that says nothing', () => {
  const commit = (/** @type {string} */ message) => git('commit', '-q', '--no-verify', '--allow-empty', '-m', message);
  config('{ commitMessage: true }');
  commit('chore: init');
  git('switch', '-q', '-c', 'feat/one');
  commit('feat: add one');
  git('switch', '-q', 'main');
  Array.from({ length: 6 }, (_, index) => commit(`feat: add page ${index}`));
  git('switch', '-q', 'feat/one');
  git('merge', '-q', '--no-verify', '--no-edit', 'main');
  commit('feat: add two');
  const clone = (/** @type {number} */ depth) => {
    const name = `node_modules/clone-${depth}`;
    git('clone', '-q', '--no-single-branch', '-b', 'feat/one', `--depth=${depth}`, `file://${dir}`, name);
    git('-C', name, 'remote', 'set-head', 'origin', 'main');
    write(`${name}/solo.config.js`, 'export default { commitMessage: true };\n');
    return run('sh', ['-c', `cd ${name} && CI=true "${process.execPath}" "${BIN}" check`]);
  };
  const cut = clone(2);
  assert.equal(cut.status, 0, cut.output);
  assert.match(cut.output, /! Commits\s+none found/);
  const whole = clone(20);
  assert.match(whole.output, /2 commits checked/);
});

test('a branch with a history of its own counts as a whole', () => {
  branchOffMain();
  git('switch', '-q', '--orphan', 'site');
  git('commit', '-q', '--allow-empty', '-m', 'chore: init');
  assert.match(onGitHub('refs/heads/site', NONE), ONE);
  assert.match(onGitLab('site', NONE), ONE);
});

test('without a new commit, all commands run', () => {
  branchOffMain();
  git('switch', '-q', 'trunk');
  const ran = /✓ node say\.js [\s\S]*All passed\. 0 commits checked/;
  assert.match(onGitHub('refs/tags/v1.0.0', NONE), ran, 'a tag');
  assert.match(onGitHub('refs/heads/trunk'), ran, 'a schedule');
  assert.match(onGitLab('', NONE, { CI_COMMIT_TAG: 'v1.0.0' }), ran, 'a tag');
  assert.match(onGitLab('trunk', NONE, { CI_PIPELINE_SOURCE: 'schedule' }), ran, 'a schedule');

  const before = git('rev-parse', 'trunk~1').output.trim();
  assert.match(onGitLab('trunk', before, { CI_PIPELINE_SOURCE: 'parent_pipeline' }), /1 of 1 refused/);
  git('switch', '-q', 'feat/two');
  assert.match(onGitHub('refs/heads/trunk'), ONE, 'another branch is checked out');
});

test('a merge queue is checked from the commit it is put on', () => {
  branchOffMain();
  // Another one waits before it.
  const base_sha = git('rev-parse', 'HEAD').output.trim();
  git('commit', '-q', '--allow-empty', '-m', 'feat: add three');
  const queued = (/** @type {object} */ merge_group) =>
    checkInCI({ GITHUB_REF: 'refs/heads/gh-readonly-queue/trunk/pr-1' }, { merge_group, repository }).output;
  assert.match(queued({ base_sha }), ONE);
  assert.match(queued({}), /All passed\. 2 commits checked/);
});

test('a push that replaced commits is checked, though the old ones are gone', () => {
  const main = branchOffMain();
  const ref = 'refs/heads/feat/two';
  assert.match(onGitHub(ref, GONE), ONE);
  assert.match(onGitLab('feat/two', GONE), ONE);
  assert.match(onGitLab('trunk', GONE), /1 of 3 refused/, 'all of the main one');

  // The old one may still be there, such as in a folder that GitLab uses again.
  const old = git('commit-tree', 'HEAD^{tree}', '-p', `${main}~1`, '-m', 'feat: add one').output.trim();
  assert.match(onGitHub(ref, old), ONE);

  // In a clone that is cut off, it may only be missing.
  write('.git/shallow', `${main}\n`);
  assert.match(onGitHub(ref, GONE), /isn't here\. In a CI,\s+fetch the whole\s+history/);
});

test('a merge brings nothing of its own when one side renamed the file', () => {
  config('{ commitMessage: false, secrets: true, text: false }');
  const lines = Array.from({ length: 30 }, (_, index) => `line ${index}\n`).join('');
  files({ 'old.txt': lines, 'old.bin': `\0\n${lines}`, 'same.txt': `${lines}same\n` });
  withRemote();
  git('switch', '-q', '-c', 'feat/two');
  git('mv', 'old.txt', 'new.txt');
  git('mv', 'old.bin', 'new.bin');
  git('commit', '-q', '-m', 'refactor: rename');
  git('switch', '-q', 'main');
  write('old.txt', `${lines}${TOKEN}\n`);
  write('old.bin', `\0\n${lines}${TOKEN}\n`);
  git('commit', '-q', '-a', '-m', 'feat: add token');
  git('push', '-u', 'origin', 'main');
  git('switch', '-q', 'feat/two');
  assert.equal(git('merge', '-q', '--no-edit', 'main').status, 0);
  const { status, output } = solo('check', '--from', 'origin/main');
  assert.equal(status, 0, output);

  // What the merge itself adds to them still counts.
  write('new.txt', `${TOKEN}\n${lines}${TOKEN}\n`);
  write('new.bin', `\0\n${TOKEN}\n${lines}${TOKEN}\n`);
  git('commit', '-q', '-a', '--amend', '--no-edit');
  const own = solo('check', '--from', 'origin/main').output;
  assert.deepEqual(
    [...own.matchAll(/token in (\S+), in/g)].map(([, place]) => place),
    ['new.txt:1', 'new.bin:2'],
    own,
  );
});

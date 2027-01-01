// `solo check`, as a CI runs it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { BIN, PACKAGE, TOKEN, config, dir, env, files, git, solo, withRemote, write } from './repository.js';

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

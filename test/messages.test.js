// Commit messages: the check, and `solo commit`.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { messageFrom } from '../src/commit.js';
import { BIN, begin, config, dir, env, git, run, solo, write } from './repository.js';

test('a commit goes through the message check', () => {
  solo('init');
  write('README.md', '# x\n');
  git('add', '-A');
  assert.equal(git('commit', '-m', 'chore: init').status, 0);

  write('README.md', '# y\n');
  const refused = git('commit', '-am', 'updated the things');
  assert.notEqual(refused.status, 0);
  assert.match(
    refused.output,
    /● Solo \d+\.\d+\.\d+\n\n  ✓ Quick checks .*\n  ✓ Texts           1 file\n  ✕ Commit message  1 problem\n/,
  );
  assert.match(refused.output, /write it as "type: subject"/);
  assert.match(refused.output, /git commit -e -F \.git\/COMMIT_EDITMSG\n/);
  assert.doesNotMatch(refused.output, /husky|commitlint/);
  assert.equal(git('rev-list', '--count', 'HEAD').output.trim(), '1');
});

test('the length of the header has a hint, and one the project sets counts', () => {
  begin();
  const check = (/** @type {string} */ message) => run(process.execPath, [BIN, 'commit-msg'], message);
  const long = `docs: explain ${'x'.repeat(40)}`;
  assert.match(check(long).output, /Say it shorter\. Details go in the body[\s\S]*$/);
  assert.match(check(long).output, /it has 54\s+header-length/i);
  config(`{ commitMessage: { rules: { 'header-max-length': [2, 'always', 60] } } }`);
  assert.equal(check(long).status, 0, 'as before, whichever rule the style has');
  assert.equal(check(`${long}${'x'.repeat(10)}`).status, 1);
});

test('one commit may skip a rule, through the hook too', () => {
  config('{}');
  solo('init');
  git('add', '-A');
  begin();
  env.COMMIT_SKIP = 'subject-no-articles';
  const skipped = git('commit', '-q', '--allow-empty', '-m', 'docs: explain the page');
  const other = git('commit', '-q', '--allow-empty', '-m', 'docs: explained the page');
  delete env.COMMIT_SKIP;
  assert.equal(skipped.status, 0, skipped.output);
  assert.match(other.output, /subject-starts-with-verb/, 'the other rules stay');
  assert.match(git('commit', '--allow-empty', '-m', 'docs: explain the page').output, /subject-no-articles/);
});

test('commit asks only where it can be answered', () => {
  const { status, output } = solo('commit');
  assert.equal(status, 1);
  assert.match(output, /needs a terminal/);
});

test('commit puts the answers together to a message that passes', () => {
  begin();
  const none = { scope: '', body: '', breaks: '', takesBack: '', closes: '' };
  assert.equal(messageFrom({ ...none, kind: 'feat', subject: 'add page' }, true), 'feat: add page');

  const answers = {
    ...none,
    kind: 'revert',
    subject: 'add page',
    breaks: 'Use `b`.',
    takesBack: '76a0823',
    closes: '12, 13',
  };
  const taken = messageFrom(answers, true);
  assert.equal(taken, 'revert: add page\n\nBREAKING CHANGE: Use `b`.\nRefs: 76a0823\nCloses: #12, #13');
  assert.match(messageFrom(answers, false), /^revert!: add page\n/, 'other styles keep the mark');
  const { status, output } = run(process.execPath, [BIN, 'commit-msg'], taken);
  assert.equal(status, 0, output);
});

test('a breaking change has a footer, with "!" or without', () => {
  begin();
  const check = (/** @type {string} */ message) => run(process.execPath, [BIN, 'commit-msg'], `${message}\n`);
  const footer = '\n\nBREAKING CHANGE: use the new name';
  config('{}');
  assert.equal(check(`feat!: rename page${footer}`).status, 0);
  assert.equal(check(`feat: rename page${footer}`).status, 0);
  assert.match(check('feat!: rename page').output, /breaking-change-footer/);

  config(`{ commitMessage: { rules: { 'breaking-change-footer': [0] } } }`);
  assert.equal(check('feat!: rename page').status, 0);
});

test('a footer for a breaking change that nobody would read as one is refused', () => {
  begin();
  const check = (/** @type {string} */ body) =>
    run(process.execPath, [BIN, 'commit-msg'], `feat: rename page\n\n${body}\n`);

  for (const style of ['conventional', 'strict']) {
    config(`{ commitMessage: { style: '${style}' } }`);

    for (const wrong of [
      'BREAKING CHANGE all keys have new names.',
      'Breaking change: all keys have new names.',
      'BREAKING CHANGES: all keys have new names.',
      'Closes #12\nBREAKING CHANGE all keys have new names',
      'Refs: #12\nbreaking-change: all keys have new names',
    ]) {
      assert.match(check(wrong).output, /breaking-change-form/, wrong);
    }

    for (const right of [
      'BREAKING CHANGE: all keys have new names',
      'BREAKING-CHANGE: all keys have new names',
      'Breaking changes are listed in the guide.',
      'Breaking changes: none',
      'Breaking changes:\n\n- keys\n\nBREAKING CHANGE: all keys have new names',
      'The guide now says what a\nBREAKING CHANGE footer is for.',
    ]) {
      assert.doesNotMatch(check(right).output, /breaking-change-form/, right);
    }
  }

  env.COMMIT_SKIP = 'breaking-change-form';
  const skipped = check('BREAKING CHANGE all keys have new names.');
  delete env.COMMIT_SKIP;
  assert.equal(skipped.status, 0, skipped.output);
  config("{ commitMessage: { rules: { 'breaking-change-form': [0] } } }");
  assert.equal(check('BREAKING CHANGE all keys have new names.').status, 0);
});

test('lines with "#" count when Git keeps them', () => {
  config('{}');
  solo('init');
  begin();
  const long = `# ${'word '.repeat(20)}end`;
  const refused = git('commit', '--allow-empty', '-m', 'chore: add one', '-m', long);
  assert.notEqual(refused.status, 0);
  assert.match(refused.output, /body-max-line-length/);

  env.GIT_EDITOR = 'true';
  const edited = git('commit', '--allow-empty', '-e', '-m', 'chore: add one', '-m', long);
  assert.equal(edited.status, 0, edited.output);
  git('config', 'core.commentChar', ';');
  const other = git('commit', '--allow-empty', '--verbose', '-e', '-m', 'chore: add one', '-m', long.replace('#', ';'));
  assert.equal(other.status, 0, other.output);
  git('config', 'commit.cleanup', 'whitespace');
  assert.notEqual(git('commit', '--allow-empty', '-e', '-m', 'chore: add one', '-m', long).status, 0);
  delete env.GIT_EDITOR;
});

test('what Git and GitHub add to a message is no mistake of the person', () => {
  config('{}');
  solo('init');
  begin();
  mkdirSync(join(dir, 'src'));
  write('src/foo.js', 'one\n');
  git('add', '-f', 'src/foo.js');
  git('commit', '-q', '--no-verify', '-m', 'chore: add foo');
  git('switch', '-q', '-c', 'feat/two');
  write('src/foo.js', 'two\n');
  git('commit', '-q', '--no-verify', '-a', '-m', 'chore: change foo');
  git('switch', '-q', 'main');
  write('src/foo.js', 'three\n');
  git('commit', '-q', '--no-verify', '-a', '-m', 'chore: change foo again');
  assert.notEqual(git('merge', 'feat/two', '-m', 'chore: join two').status, 0);
  write('src/foo.js', 'four\n');
  git('add', '-f', 'src/foo.js');
  const joined = git('commit', '--no-edit');
  assert.equal(joined.status, 0, joined.output);
  assert.equal(solo('commit-msg', '--last').status, 0, 'also when it is made');

  config('{}');
  git('config', 'core.commentString', 'REM ');
  git('config', 'commit.verbose', 'true');
  write('src/foo.js', 'five\n');
  git('add', '-f', 'src/foo.js');
  env.GIT_EDITOR = 'true';
  const verbose = git('commit', '-e', '-m', 'chore: change foo');
  delete env.GIT_EDITOR;
  assert.equal(verbose.status, 0, verbose.output);
});

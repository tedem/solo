// Which type of commit message fits, by the files of the commit and what they change.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { config, dir, files, git, solo, write } from './repository.js';

test('`commit-msg --last` judges the type by the files of the last commit', () => {
  config(`{ commitMessage: { rules: { 'type-fits-files': [2, 'always', { add: { app: ['src/**'] } }] } } }`);
  git('add', '-A');
  git('commit', '-m', 'chore: init');

  files({ 'src/a.js': '' });
  git('add', '-A');
  git('commit', '-m', 'feat: add dark theme');
  // Work that isn't part of the commit, first as it is, then staged.
  files({ 'test/a.js': '' });

  for (const option of ['--last', '-l']) {
    const { status, output } = solo('commit-msg', option);
    assert.equal(status, 0, output);
  }

  git('add', '-A');
  assert.equal(solo('commit-msg', '--last').status, 0);

  git('commit', '-m', 'feat: add light theme');
  // Nothing has changed since, then a file the type would fit.
  assert.match(solo('commit-msg', '--last').output, /type-fits-files/);
  write('src/a.js', 'export {};\n');
  const refused = solo('commit-msg', '--last');
  assert.notEqual(refused.status, 0);
  assert.match(refused.output, /type-fits-files/);
});

test('a message changed with `--amend` is judged by the files of its commit', () => {
  config(
    `{ commitMessage: { rules: { 'type-fits-files': [2, 'always', { add: { app: ['src/**'], tests: ['test/**'] } }] } } }`,
  );
  solo('init');
  git('add', '-A');
  git('commit', '-m', 'chore: init');

  files({ 'src/a.js': '' });
  git('add', '-A');
  git('commit', '-m', 'feat: add dark theme');
  // Work that isn't part of the commit.
  files({ 'test/a.js': '' });
  const accepted = git('commit', '--amend', '-m', 'feat: add light theme');
  assert.equal(accepted.status, 0, accepted.output);

  git('add', '-A');
  const next = git('commit', '-m', 'test: check theme');
  assert.equal(next.status, 0, next.output);
  // Nothing has changed since, then a file the type would fit.
  assert.match(git('commit', '--amend', '-m', 'feat: check theme').output, /type-fits-files/);
  write('src/a.js', 'export {};\n');
  assert.match(git('commit', '--amend', '-m', 'feat: check theme').output, /type-fits-files/);
  assert.equal(git('log', '-1', '--format=%s').output, 'test: check theme\n');
});

test('`commit-msg --from` judges each commit by its own files', () => {
  config(
    `{ commitMessage: { rules: { 'type-fits-files': [2, 'always', { add: { app: ['src/**'], tests: ['test/**'] } }] } } }`,
  );
  const add = (/** @type {string} */ path, /** @type {string} */ message) => {
    files({ [path]: '' });
    git('add', '-A');
    assert.equal(git('commit', '-m', message).status, 0);
  };
  add('a.md', 'chore: init');
  add('src/a.js', 'feat: add dark theme');
  add('test/a.js', 'test: check theme');
  git('tag', 'v1.0.0');
  // Work that isn't part of any commit.
  files({ 'test/b.js': '' });

  const accepted = solo('commit-msg', '--from', 'HEAD~2');
  assert.equal(accepted.status, 0, accepted.output);
  assert.match(accepted.output, /✓ Commit message  test: check theme\n  ✓ Commit message  feat: add dark theme\n/);
  assert.equal(solo('commit-msg', '--to', 'HEAD').status, 0);

  add('test/b.js', 'feat: check page');
  // A file the type would fit, in no commit.
  write('src/a.js', 'export {};\n');
  const id = git('rev-parse', '--short=7', 'HEAD').output.trim();

  for (const range of [
    ['--from', 'HEAD~3'],
    ['--from=HEAD~1', '--to=HEAD'],
    ['-f', 'HEAD~1', '-t', 'HEAD'],
    ['--from-last-tag'],
  ]) {
    const { status, output } = solo('commit-msg', ...range);
    assert.equal(status, 1, output);
    assert.match(output, new RegExp(`✕ Commit message  1 problem in ${id}: feat: check page`));
    assert.match(output, /type-fits-files/);
  }

  assert.equal(solo('commit-msg', '--from', 'HEAD~3', '--to', 'HEAD~1').status, 0);
  assert.equal(solo('commit-msg', '--from', 'HEAD~1', '--strict').status, 3, 'other options still count');
  assert.notEqual(solo('commit-msg', '--from', 'nothing').status, 0);
});

test("a type that doesn't fit the files says how to name the folders of the app", () => {
  config('{}');
  git('add', '-A');
  git('commit', '-m', 'chore: init');
  solo('init');
  mkdirSync(join(dir, 'src'));
  write('src/theme.js', 'export {};\n');
  git('add', 'src');
  assert.match(git('commit', '-m', 'feat: add dark theme').output, /add: \{ app: \['src\/\*\*'\] \}/);
  config(`{ commitMessage: { rules: { 'type-fits-files': [2, 'always', { add: { app: ['src/**'] } }] } } }`);
  // Here the type is wrong, not the folders.
  const refused = git('commit', '-m', 'chore: add dark theme');
  assert.match(refused.output, /chore is for work outside the app's code/);
  assert.doesNotMatch(refused.output, /name their folder/);
  const accepted = git('commit', '-m', 'feat: add dark theme');
  assert.equal(accepted.status, 0, accepted.output);
  assert.match(accepted.output, /^  ✓ Commit message  feat: add dark theme$/m);
});

test('a project says which types make which kind of change', () => {
  config(`{ release: { kinds: { features: ['new'], docs: ['docs'] }, notes: { new: 'Added' } } }`);
  git('commit', '-q', '--allow-empty', '-m', 'new: start');
  git('tag', 'v1.0.0');
  git('commit', '-q', '--allow-empty', '-m', 'docs: explain');
  assert.equal(solo('release', '--message').output, 'Release 1.0.1\n');
  assert.equal(solo('release', '--next').output, '1.0.1\n');
  git('commit', '-q', '--allow-empty', '-m', 'new: more');
  assert.equal(solo('release', '--message').output, 'Release 1.1.0\n');
  assert.equal(solo('release', '--next').output, '1.1.0\n');
  assert.match(solo('release', '--notes').output, /### Added\n\n- More/);
});

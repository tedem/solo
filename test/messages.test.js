// Commit messages: the check, its settings, and `solo commit`.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { messageFrom } from '../src/commit.js';
import { BIN, begin, config, dir, env, files, git, run, solo, write } from './repository.js';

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

test('the rules of radar come with the package, and the config changes them', () => {
  begin();
  /** @param {string} message */
  const check = (message) => run(process.execPath, [BIN, 'commit-msg'], message);

  assert.match(check('feat: added page').output, /subject-starts-with-verb/);
  assert.match(check('feat(web): add page').output, /! .*leave out the scope[\s\S]*scope-empty/, 'only a warning');
  assert.equal(check('feat(web): add page').status, 0);
  assert.match(check('build: release 0.1.0').output, /release-type/);

  config(`{ commitMessage: { style: 'radar' } }`);
  assert.match(check('feat: added page').output, /subject-starts-with-verb/);
  assert.equal(check('build: release 0.1.0').status, 0);

  config(`{ commitMessage: { rules: { 'subject-starts-with-verb': [0], 'scope-empty': [0] } } }`);
  assert.doesNotMatch(check('feat(web): added page').output, /scope-empty|subject-starts-with-verb/);
  assert.equal(check('feat(web): added page').status, 0);

  config(`{ commitMessage: { style: 'copyedit' } }`);
  assert.match(check('feat: add page').output, /not one of: conventional, radar, strict/);

  config(`{ commitMessage: { style: 'conventional' } }`);
  assert.equal(check('feat(web): added the page').status, 0);
  assert.notEqual(check('added the page').status, 0);

  config(`{ commitMessage: { ignores: [(message) => message.startsWith('wip')] } }`);
  assert.equal(check('wip').status, 0);

  config('{ commitMessage: false }');
  assert.equal(check('anything').status, 0);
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

test('the stricter rules are for the strict style alone', () => {
  begin();
  const check = (/** @type {string} */ message) => run(process.execPath, [BIN, 'commit-msg'], message);
  const messages = Object.entries({
    'docs: explain page\n\nCloses #12': /"Closes: #12", not "Closes #12"[\s\S]*settles the issue/,
    'docs: explain APP_ENV': /`APP_ENV`[\s\S]*single quotes/,
    'docs: explain page\n\nIt closes at 3pm.': /"3:00 PM"/,
    'docs: explain page after 3 clicks': /! .*"three clicks"[\s\S]*A guess/,
  });

  for (const [message, problem] of messages) {
    config('{}');
    assert.match(check(message).output, problem);

    for (const style of ['radar', 'conventional']) {
      config(`{ commitMessage: { style: '${style}' } }`);
      const { status, output } = check(message);
      assert.equal(status, 0, output);
      assert.doesNotMatch(output, /!/);
    }
  }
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

test('the rules of radar can be left out, and other plugins added', () => {
  begin();
  const check = (/** @type {string} */ message) => run(process.execPath, [BIN, 'commit-msg'], `${message}\n`);
  config(`{ commitMessage: { style: 'conventional' } }`);
  assert.equal(check('feat(web): added the thing').status, 0);
  config(`{ commitMessage: { rules: { 'subject-no-articles': [0] } } }`);
  assert.equal(check('feat: add the thing').status, 0);

  config(
    `{ commitMessage: { plugins: [{ rules: { mine: ({ raw }) => [/ABC-/.test(raw), 'name the ticket'] } }], rules: { mine: [2, 'always'] } } }`,
  );
  assert.match(check('feat: add thing').output, /name the ticket mine/);

  // Installed in the project, where Solo itself doesn't look.
  mkdirSync(join(dir, 'node_modules/commitlint-plugin-other'));
  write('node_modules/commitlint-plugin-other/package.json', '{ "main": "index.cjs" }');
  write(
    'node_modules/commitlint-plugin-other/index.cjs',
    `module.exports = { rules: { other: () => [false, 'other says no'] } };`,
  );

  for (const name of ['commitlint-plugin-other', 'other']) {
    config(`{ commitMessage: { plugins: ['${name}'], rules: { other: [2, 'always'] } } }`);
    const { output } = check('feat: add the thing');
    assert.match(output, /other says no other/);
    assert.match(output, /subject-no-articles/, 'the rules of radar stay');
  }
});

test('another set of rules takes the place of the style, or goes over it', () => {
  begin();
  const check = (/** @type {string} */ message) => run(process.execPath, [BIN, 'commit-msg'], `${message}\n`);
  mkdirSync(join(dir, 'node_modules/@me/commitlint-config'), { recursive: true });
  write('node_modules/@me/commitlint-config/package.json', '{ "main": "index.cjs" }');
  write(
    'node_modules/@me/commitlint-config/index.cjs',
    `module.exports = { rules: { 'type-enum': [2, 'always', ['new']] } };`,
  );
  write('rules.js', `export default { rules: { 'type-enum': [2, 'always', ['new']] } };\n`);

  for (const name of ['@me/commitlint-config', '@me', './rules.js']) {
    config(`{ commitMessage: { extends: ['${name}'] } }`);
    assert.equal(check('new: add the thing').status, 0, name);
    assert.match(check('feat: add thing').output, /type-enum/, name);
  }

  config(`{ commitMessage: { style: 'strict', extends: '@me' } }`);
  assert.equal(check('new: add thing').status, 0);
  assert.match(check('new: add the thing').output, /subject-no-articles/);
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

// The rules for commit messages: the styles, and what a project changes in them.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BIN, begin, config, dir, run, write } from './repository.js';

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
  assert.match(check('feat: add page').output, /not "conventional", "radar", or\s+"strict"/);

  config(`{ commitMessage: { style: 'conventional' } }`);
  assert.equal(check('feat(web): added the page').status, 0);
  assert.notEqual(check('added the page').status, 0);

  config(`{ commitMessage: { ignores: [(message) => message.startsWith('wip')] } }`);
  assert.equal(check('wip').status, 0);

  config('{ commitMessage: false }');
  assert.equal(check('anything').status, 0);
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

// Version tags, and `solo release`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BIN, config, dir, git, run, solo, write } from './repository.js';

test('release shows the version, the tag message, and the notes', () => {
  const commit = (/** @type {string[]} */ ...messages) =>
    git('commit', '-q', '--allow-empty', ...messages.flatMap((message) => ['-m', message]));
  git('remote', 'add', 'origin', 'git@github.com:a/b.git');
  commit('feat: start');
  assert.equal(solo('release', '--message').output, 'Release 0.1.0\n');
  write('package.json', '{ "version": "0.0.0" }\n');
  assert.equal(solo('release', '--next').output, '0.1.0\n', '0.0.0 is no version yet');
  write('package.json', '{ "version": "0.2.0" }\n');
  assert.equal(solo('release', '--next').output, '0.2.0\n');
  git('tag', 'v0.2.0');
  commit('docs: explain');
  commit('refactor: move page');
  assert.match(solo('release').output, /Nothing to release/);
  commit('fix: keep theme');
  assert.equal(solo('release', '--next').output, '0.2.1\n');
  assert.equal(solo('release', '--message').output, 'Release 0.2.1\n');
  commit('refactor: move theme');
  commit('feat: add theme');
  assert.equal(solo('release', '--next').output, '0.3.0\n');
  assert.equal(solo('release', '--message').output, 'Release 0.3.0\n');
  assert.equal(
    solo('release', '--notes').output,
    '### Added\n\n- Add theme\n\n### Fixed\n\n- Keep theme\n\n**Full Changelog**: https://github.com/a/b/compare/v0.2.0...v0.3.0\n',
  );
  git('tag', 'v1.0.0');
  commit('feat!: rename `a`', 'Why.', 'BREAKING CHANGE: write `b`\nin place of `a`.');
  assert.equal(solo('release', '--next').output, '2.0.0\n');
  assert.match(solo('release', '--notes').output, /^### Breaking changes\n\n- Write `b` in place of `a`\.\n\n\*\*Full/);
  assert.equal(solo('release', '--nope').status, 1);
});

test('the next version follows the commits, before 1.0.0 too', () => {
  const next = (/** @type {string} */ from, /** @type {string[]} */ ...messages) => {
    git('commit', '-q', '--allow-empty', '-m', 'docs: explain');
    git('tag', `v${from}`);
    git('commit', '-q', '--allow-empty', ...messages.flatMap((message) => ['-m', message]));
    const { output } = solo('release', '--next');
    git('tag', '-d', `v${from}`);
    return output.trim();
  };

  for (const [message, stable, early] of [
    ['feat', '1.5.0', '0.5.0'],
    ['fix', '1.4.3', '0.4.3'],
    ['perf', '1.4.3', '0.4.3'],
    ['revert', '1.4.3', '0.4.3'],
  ]) {
    assert.equal(next('1.4.2', `${message}: change page`), stable, message);
    assert.equal(next('0.4.2', `${message}: change page`), early, message);
  }

  assert.equal(next('1.4.2', 'fix: change page', 'BREAKING CHANGE: use b'), '2.0.0');
  assert.equal(next('0.4.2', 'fix: change page', 'BREAKING CHANGE: use b'), '0.5.0');
});

test('the verb of a feature may give its heading, and the strict style shows each step', () => {
  const commit = (/** @type {string} */ message) => git('commit', '-q', '--allow-empty', '-m', message);
  write('package.json', '{ "type": "module", "version": "1.4.2" }\n');
  git('add', 'package.json');
  commit('feat: start');
  git('tag', 'v1.4.2');
  ['fix: keep theme', 'feat: remove page', 'feat: add header', 'feat: rename footer', 'docs: explain'].forEach(commit);
  const notes = () => solo('release', '--notes').output;
  assert.equal(notes(), '### Added\n\n- Remove page\n- Add header\n- Rename footer\n\n### Fixed\n\n- Keep theme\n');
  config(`{ release: { verbs: { rename: false }, notes: { docs: 'Guides' } } }`);
  assert.equal(
    notes(),
    '### Added\n\n- Add header\n- Rename footer\n\n### Removed\n\n- Remove page\n\n### Fixed\n\n- Keep theme\n\n### Guides\n\n- Explain\n',
  );

  const steps = solo('release').output;
  assert.match(steps, /Write 1\.5\.0 in package\.json[\s\S]*git commit -S -m "chore: release 1\.5\.0"/);
  assert.match(steps, /git tag -s v1\.5\.0 -m "Release 1\.5\.0"\n {6}git push --atomic origin main v1\.5\.0\n/);
  write('package.json', '{ "type": "module", "version": "1.5.0" }\n');
  git('add', 'package.json');
  commit('chore: release 1.5.0');
  assert.doesNotMatch(solo('release').output, /git commit/);
  config(`{ commitMessage: { style: 'radar' } }`);
  assert.match(solo('release').output, /To tag it:\n {6}git tag .*\n\n$/);
});

test('a pre-release leaves the version it is for as the next one', () => {
  const commit = (/** @type {string} */ message) => git('commit', '-q', '--allow-empty', '-m', message);
  const next = () => solo('release', '--next').output.trim();
  write('package.json', '{ "version": "0.1.0-beta.1" }\n');
  commit('feat: start');
  assert.equal(next(), '0.1.0-beta.1', 'as the project says');
  git('tag', 'v0.1.0-beta.1');
  commit('fix: keep theme');
  assert.equal(next(), '0.1.0');
  git('tag', 'v0.1.0');
  commit('feat: add page');
  git('tag', 'v0.2.0-beta.1');
  commit('fix: keep page');
  git('tag', 'v0.2.0-rc.1');
  assert.equal(next(), '0.2.0');
  assert.match(solo('release', '--notes').output, /- Add page\n\n### Fixed\n\n- Keep page/, 'since the full version');
});

test('a change taken back before its release is no part of it', () => {
  const commit = (/** @type {string[]} */ ...messages) => {
    git('commit', '-q', '--allow-empty', ...messages.flatMap((message) => ['-m', message]));
    return git('rev-parse', 'HEAD').output.trim();
  };
  const old = commit('feat: add header');
  git('tag', 'v1.0.0');
  const page = commit('feat: add page (#12)');
  const undone = commit('revert: add page (#13)', `Refs: ${page.slice(0, 8)}`);
  assert.match(solo('release').output, /Nothing to release/);

  commit('revert: revert page', `Refs: ${undone}`);
  assert.equal(solo('release', '--next').output, '1.1.0\n', 'the page is there again');

  git('commit', '-q', '--allow-empty', '-m', 'Revert "feat: add page"', '-m', `This reverts commit ${page}.`);
  assert.match(solo('release').output, /Nothing to release/, 'in the words of Git too');

  commit('revert: add header', `Refs: ${old}`);
  assert.equal(solo('release', '--next').output, '1.0.1\n', 'what is released already counts');
});

test('a version tag says what is in it before it is pushed', () => {
  const ids = () => git('rev-parse', 'v0.1.0').output.trim();
  const push = () =>
    run(process.execPath, [BIN, 'pre-push'], `refs/tags/v0.1.0 ${ids()} refs/tags/v0.1.0 ${'0'.repeat(40)}\n`);
  config('{ tags: { signed: false } }');
  git('commit', '-q', '--allow-empty', '-m', 'feat: start');
  git('tag', 'v0.1.0');
  assert.match(push().output, /the tag v0\.1\.0 has no message/);
  git('tag', '-f', '-a', 'v0.1.0', '-m', 'First');
  const wrong = push();
  assert.equal(wrong.status, 1);
  assert.match(wrong.output, /is "First", but it must be "Release\s+0\.1\.0"/);
  assert.match(wrong.output, /git tag -f -a v0\.1\.0 -m "Release 0\.1\.0" "v0\.1\.0\^\{\}"/);
  git('tag', '-f', '-a', 'v0.1.0', '-m', 'Release 0.1.0', 'v0.1.0^{}');
  assert.match(push().output, /✓ Tags  v0\.1\.0\n\n  All passed/);

  config('{ tags: true }');
  assert.match(push().output, /the tag v0\.1\.0 isn't signed/);
  config('{ tags: { signed: false, message: /^Version / } }');
  assert.match(push().output, /doesn't fit/);
});

test('a tag has the name of a release, stays, and is on the release commit, when asked for', () => {
  const NONE = '0'.repeat(40);
  const push = (/** @type {string} */ tag, before = NONE, id = git('rev-parse', tag).output.trim()) =>
    run(process.execPath, [BIN, 'pre-push'], `refs/tags/${tag} ${id} refs/tags/${tag} ${before}\n`);
  const tag = (/** @type {string} */ name) => git('tag', '-f', '-a', name, '-m', `Release ${name.replace('v', '')}`);
  const all = '{ signed: false, name: true, keep: true, commit: true }';
  git('commit', '-q', '--allow-empty', '-m', 'feat: start');
  ['1.4.0', 'v1.4', 'v1.4.0', 'nightly'].forEach(tag);

  config('{ tags: { signed: false } }');
  assert.equal(push('1.4.0').status, 0, 'off unless set');
  assert.equal(push('v1.4.0', NONE.replace(/0/g, '1')).status, 0);
  assert.equal(push('v1.4.0', NONE.replace(/0/g, '1'), NONE).status, 0);

  config(`{ tags: ${all} }`);
  assert.match(push('1.4.0').output, /the tag is named "1\.4\.0", not "v1\.4\.0"[\s\S]*git tag -d 1\.4\.0/);
  assert.match(push('v1.4').output, /named "v1\.4", not "v1\.4\.0"/);
  assert.equal(push('nightly').status, 0, 'no version, so no release');
  assert.match(push('v1.4.0').output, /the tag v1\.4\.0 is on "feat: start"[\s\S]*"chore: release 1\.4\.0"/);
  assert.match(push('v1.4.0', NONE.replace(/0/g, '1')).output, /this push moves the tag v1\.4\.0/);
  assert.match(push('v1.4.0', NONE.replace(/0/g, '1'), NONE).output, /this push deletes the tag v1\.4\.0/);

  for (const message of ['chore: release 1.4.0', 'chore: release 1.4.0 (#12)', 'chore(ui): release 1.4.0']) {
    git('commit', '-q', '--allow-empty', '-m', message);
    tag('v1.4.0');
    const { status, output } = push('v1.4.0');
    assert.equal(status, 0, output);
  }

  config('{ tags: { signed: false, name: /^ui-v/ } }');
  tag('ui-v1.4.0');
  assert.equal(push('ui-v1.4.0').status, 0);
  assert.match(push('v1.4.0').output, /doesn't fit/);
});

test("a signature Git can't verify stops the push, when asked for", () => {
  const key = join(dir, 'node_modules/key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', key]);
  const settings = Object.entries({ 'gpg.format': 'ssh', 'user.signingkey': `${key}.pub`, 'commit.gpgsign': 'true' });
  settings.forEach(([name, value]) => git('config', name, value));
  git('commit', '-q', '--allow-empty', '-m', 'feat: start');
  git('tag', '-s', 'v0.1.0', '-m', 'Release 0.1.0');
  const push = (/** @type {string} */ ref) =>
    run(
      process.execPath,
      [BIN, 'pre-push'],
      `${ref} ${git('rev-parse', ref).output.trim()} ${ref} ${'0'.repeat(40)}\n`,
    );
  const [head, tag] = ['refs/heads/main', 'refs/tags/v0.1.0'];

  config('{ commitMessage: false, tags: true, history: true }');
  assert.equal(push(head).status, 0, 'off unless set');
  assert.equal(push(tag).status, 0);

  config(`{ commitMessage: false, tags: { verify: true }, history: { unverified: 'stop' } }`);
  assert.match(push(head).output, /can't verify the signature of [0-9a-f]{7}/);
  assert.match(push(tag).output, /can't verify the signature of v0\.1\.0/);

  write('node_modules/signers', `test@example.com ${readFileSync(`${key}.pub`, 'utf8')}`);
  git('config', 'gpg.ssh.allowedSignersFile', join(dir, 'node_modules/signers'));
  const known = push(head);
  assert.equal(known.status, 0, known.output);
  assert.equal(push(tag).status, 0);
});

test('the hook gets the tags of a real push, and other pushes go through', () => {
  const remote = mkdtempSync(join(tmpdir(), 'solo-remote-'));
  config('{ commitMessage: false, tags: { signed: false } }');
  solo('init');
  run('git', ['init', '-q', '--bare', remote]);
  git('remote', 'add', 'origin', remote);
  git('add', '-A');
  git('commit', '-q', '-m', 'feat: start');
  git('tag', '-a', 'v0.1.0', '-m', 'Release 0.1.0');

  for (const version of ['0.1.1', '0.2.0']) {
    git('commit', '-q', '--allow-empty', '-m', 'fix: one');
    const tag = `v${version}`;
    git('tag', '-a', tag, '-m', `Release ${version}.`);
    assert.notEqual(git('push', 'origin', tag).status, 0, 'a period more');
    git('tag', '-f', '-a', tag, '-m', `Release ${version}`);
    assert.equal(git('push', 'origin', tag).status, 0, tag);
  }

  assert.equal(git('push', 'origin', 'main').status, 0);
  assert.equal(git('push', 'origin', ':v0.1.1').status, 0);
  rmSync(remote, { recursive: true, force: true });
});

test('a project writes its own tag message', () => {
  config(
    '{ tags: { signed: false }, release: { message: ({ version, first, kinds }) => first ? "First" : `Version ${version}: ${kinds.join(" + ")}` } }',
  );
  const push = (/** @type {string} */ tag) =>
    run(
      process.execPath,
      [BIN, 'pre-push'],
      `refs/tags/${tag} ${git('rev-parse', tag).output.trim()} refs/tags/${tag} ${'0'.repeat(40)}\n`,
    );
  git('commit', '-q', '--allow-empty', '-m', 'feat: start');
  assert.equal(solo('release', '--message').output, 'First\n');
  git('tag', '-a', 'v0.1.0', '-m', 'First');
  assert.equal(push('v0.1.0').status, 0);
  git('commit', '-q', '--allow-empty', '-m', 'fix: one');
  git('commit', '-q', '--allow-empty', '-m', 'feat: two');
  assert.equal(solo('release', '--message').output, 'Version 0.2.0: features + fixes\n');
  git('tag', '-a', 'v0.2.0', '-m', 'Release 0.2.0');
  assert.match(push('v0.2.0').output, /it must be\s+"Version\s+0\.2\.0:\s+features\s+\+\s+fixes"/);
  git('tag', '-f', '-a', 'v0.2.0', '-m', 'Version 0.2.0: features + fixes', 'v0.2.0^{}');
  assert.equal(push('v0.2.0').status, 0);

  config('{ tags: true, release: { message: () => "" } }');
  assert.match(push('v0.2.0').output, /release\.message gives no text/);
});

test('a tag has the version of the project, and a push the signatures', () => {
  config('{ commitMessage: false, history: true, tags: { signed: false } }');
  write('package.json', '{ "version": "0.1.0", "type": "module" }\n');
  write(
    'Cargo.toml',
    '[workspace]\nmembers = ["a"]\n\n[workspace.package]\nedition = "2024"\nversion = "0.2.0"\n\n[workspace.dependencies]\nb = { version = "9" }\n',
  );
  git('add', '-A');
  git('commit', '-q', '-m', 'feat: start');
  const push = (/** @type {string} */ ref) =>
    run(
      process.execPath,
      [BIN, 'pre-push'],
      `${ref} ${git('rev-parse', ref).output.trim()} ${ref} ${'0'.repeat(40)}\n`,
    );
  git('tag', '-a', 'v0.1.0', '-m', 'Release 0.1.0');
  assert.match(push('refs/tags/v0.1.0').output, /the tag is v0\.1\.0, but Cargo\.toml says 0\.2\.0/);
  git('tag', '-d', 'v0.1.0');
  git('tag', '-a', 'v0.2.0', '-m', 'Release 0.2.0');
  assert.match(push('refs/tags/v0.2.0').output, /but package\.json says 0\.1\.0/);
  config('{ tags: { signed: false, version: false } }');
  assert.equal(push('refs/tags/v0.2.0').status, 0);

  config('{ commitMessage: false, history: true }');
  assert.match(push('refs/heads/main').output, /[0-9a-f]{7} isn't signed[\s\S]*-S" --root/);
});

test('a version that another branch has is left out', () => {
  const commit = (/** @type {string} */ message) => git('commit', '-q', '--allow-empty', '-m', message);
  commit('feat: start');
  git('tag', 'v1.0.0');
  git('switch', '-q', '-c', 'hotfix/1.0.1');
  commit('fix: stop crash');
  git('tag', 'v1.0.1');
  git('switch', '-q', 'main');
  commit('fix: keep page');
  assert.equal(solo('release', '--next').output, '1.0.2\n');
  assert.match(solo('release').output, /another branch has\s+v1\.0\.1/);
  commit('fix: keep header');
  git('tag', 'v1.0.2');
  git('switch', '-q', '--detach', 'HEAD~1');
  assert.match(solo('release').output, /v1\.0\.2 is on a later commit/, 'a branch that is behind');
});

test('what breaks may stand on the line after its footer', () => {
  git('commit', '-q', '--allow-empty', '-m', 'feat: start');
  git('tag', 'v1.0.0');
  git('commit', '-q', '--allow-empty', '-m', 'feat: rename keys', '-m', 'BREAKING CHANGE:\n- use `b`');
  assert.equal(solo('release', '--next').output, '2.0.0\n');
});

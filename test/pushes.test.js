// Pushes, version tags, and `solo release`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BIN, config, dir, env, git, read, run, solo, withRemote, write } from './repository.js';

test('a push waits for its commands, in order', () => {
  config(`{ commitMessage: false, prePush: ['echo one >> ran', 'exit 3', 'echo three >> ran'] }`);
  solo('init');
  git('add', '-A');
  git('commit', '-m', 'x');
  execFileSync('git', ['init', '-q', '--bare', join(dir, 'node_modules/remote.git')], { env });
  git('remote', 'add', 'origin', 'node_modules/remote.git');
  const refused = git('push', 'origin', 'main');
  assert.notEqual(refused.status, 0);
  assert.match(refused.output, /^  ✕ exit 3 .*\n\n    │ It ended with code 3 and printed nothing\./m);
  assert.equal(read('ran'), 'one\n');

  config(`{ commitMessage: false, prePush: 'echo ok' }`);
  assert.equal(git('push', 'origin', 'main').status, 0);
});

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

test("a command that passed doesn't run again for the same commit", () => {
  const RAN = 'node_modules/ran';
  const runs = () => (existsSync(join(dir, RAN)) ? read(RAN).length : 0);
  const commit = (/** @type {string} */ message) => {
    git('add', '-A');
    git('commit', '-q', '--no-verify', '--allow-empty', '-m', message);
  };
  const COMMAND = 'node run.js';
  write('run.js', `import { appendFileSync } from 'node:fs';\nappendFileSync('${RAN}', 'x');\n`);
  config(`{ prePush: '${COMMAND}' }`);
  solo('init');
  withRemote();
  solo('pre-push');
  solo('pre-push');
  assert.equal(runs(), 2, 'off unless set');

  config(`{ remember: true, prePush: '${COMMAND}' }`);
  commit('chore: remember');
  assert.doesNotMatch(git('push', 'origin', 'main').output, /passed before/);
  git('tag', 'v1.0.0');
  assert.match(git('push', 'origin', 'v1.0.0').output, /✓ node run\.js  passed before\n\n  All passed/);
  assert.equal(runs(), 3);

  // Files that aren't those of the commit.
  write('new.txt', 'x\n');
  solo('pre-push');
  solo('pre-push');
  assert.equal(runs(), 5);
  commit('docs: add file');
  solo('pre-push');
  solo('pre-push');
  assert.equal(runs(), 6);

  write('node_modules/.package-lock.json', '{}');
  solo('pre-push');
  solo('pre-push');
  assert.equal(runs(), 7, 'other packages');

  solo('check');
  assert.equal(runs(), 8, 'a check runs them all');

  // One that fails, and one that changes a file.
  config(`{ remember: true, prePush: '${COMMAND} && exit 3' }`);
  commit('chore: fail');
  assert.equal(solo('pre-push').status, 3);
  assert.equal(solo('pre-push').status, 3);
  assert.equal(runs(), 10);
  config(`{ remember: true, prePush: '${COMMAND} && echo x >> new.txt' }`);
  commit('chore: change file');
  solo('pre-push');
  git('checkout', '-q', 'new.txt');
  solo('pre-push');
  assert.equal(runs(), 12);
});

test('a protected branch takes no push of its own', () => {
  const commit = (/** @type {string} */ message) => git('commit', '-q', '--no-verify', '--allow-empty', '-m', message);
  config('{ protect: true }');
  solo('init');
  withRemote();
  assert.equal(git('push', 'origin', 'main').status, 0, 'the first push makes the branch');
  commit('feat: one');
  assert.match(git('push', 'origin', 'main').output, /goes straight to main protect/);
  assert.equal(git('push', 'origin', 'main:feat/one').status, 0);
  assert.equal(git('push', 'origin', ':feat/one').status, 0);

  config('{ protect: { direct: true } }');
  assert.equal(git('push', 'origin', 'main').status, 0);
  git('commit', '-q', '--no-verify', '--allow-empty', '--amend', '-m', 'feat: two');
  assert.match(git('push', '-f', 'origin', 'main').output, /rewrites the history of main/);
  assert.match(git('push', 'origin', ':main').output, /deletes main/);

  config(`{ protect: { branches: ['release/*'] } }`);
  assert.equal(git('push', '-f', 'origin', 'main').status, 0);
});

test('a command runs only for the files and folders a push changes', () => {
  for (const name of ['a', 'b']) {
    mkdirSync(join(dir, 'packages', name, 'src'), { recursive: true });
    write(`packages/${name}/src/x.js`, '1\n');
  }

  write('where.js', "console.log('in ' + process.cwd().split(/[\\\\/]/).pop());\n");
  config(
    `{ output: 'all', prePush: [{ run: 'node ../../where.js', in: 'packages/*' }, { run: 'node where.js', files: '**/*.md' }] }`,
  );
  solo('init');
  withRemote();
  assert.match(
    git('push', '-u', 'origin', 'main').output,
    /packages\/a: node[\s\S]*in a\n[\s\S]*packages\/b: node[\s\S]*in b\n/,
    'all of them the first time',
  );

  write('packages/b/src/x.js', '2\n');
  git('commit', '-q', '--no-verify', '-a', '-m', 'fix: b');
  const { output } = git('push');
  assert.match(output, /✓ packages\/b: node/);
  assert.doesNotMatch(output, /packages\/a|✓ node where/);

  write('README.md', 'x\n');
  git('add', '-A');
  git('commit', '-q', '--no-verify', '-m', 'docs: x');
  const docs = git('push').output;
  assert.match(docs, /✓ node where\.js/);
  assert.doesNotMatch(docs, /packages\//);
});

test('a push leaves a clean history', () => {
  const commit = (/** @type {string} */ message) => git('commit', '-q', '--no-verify', '--allow-empty', '-m', message);
  config('{ history: { unsigned: false } }');
  solo('init');
  withRemote();
  assert.match(git('push', '-u', 'origin', 'main').output, /✓ Git history  1 commit\n\n  All passed/);

  commit('feat: add page');
  commit('fixup! feat: add page');
  commit('wip');
  commit('Added the thing.');
  const { status, output } = git('push');
  assert.notEqual(status, 0);
  assert.match(output, /isn't finished: "fixup! feat: add page"/);
  assert.match(output, /isn't finished: "wip"/);
  assert.match(output, /in [0-9a-f]{7}: Added the thing\./);

  git('reset', '-q', '--hard', 'HEAD~3');
  git('checkout', '-q', '-b', 'feat/two', 'HEAD~1');
  commit('feat: add two');
  git('checkout', '-q', 'main');
  const warned = git('push');
  assert.equal(warned.status, 0, 'an open branch is only said');
  assert.match(
    warned.output,
    /! Git history  1 commit, 1 warning\n\n    ! the branch feat\/two has 1 commit that main doesn't history\n\n/,
  );

  git('branch', 'backup/old', 'feat/two');
  git('merge', '-q', '--no-verify', '--no-ff', '--no-edit', 'feat/two');
  assert.match(git('push').output, /merges a branch/);
  assert.match(solo('check').output, /✕ Git history [\s\S]*merges a branch/);
  config(`{ history: { unsigned: false, merges: false, messages: 'warn', branches: 'stop' } }`);
  assert.equal(git('push').status, 0);

  commit('Added more.');
  git('branch', 'other', 'HEAD~1');
  assert.match(git('push').output, /! Git history  1 commit, 1 warning/);
  git('checkout', '-q', 'other');
  commit('feat: add other');
  git('checkout', '-q', 'main');
  commit('feat: add last');
  assert.match(git('push').output, /✕ Git history/);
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

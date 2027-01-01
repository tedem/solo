// Pushes: their commands, protected branches, and the history.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  BIN,
  MAKES_REPOSITORY,
  TOKEN,
  config,
  dir,
  env,
  git,
  read,
  run,
  solo,
  withRemote,
  write,
} from './repository.js';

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

test('commands before a push in a linked worktree have their own repositories', () => {
  config("{ commitMessage: false, prePush: 'node make.mjs' }");
  write('make.mjs', MAKES_REPOSITORY);
  solo('init');
  withRemote();
  const tree = join(dir, 'node_modules/tree');
  git('worktree', 'add', '-q', '-b', 'feat/tree', tree);
  symlinkSync(join(dir, 'node_modules'), join(tree, 'node_modules'));
  const { status, output } = run('git', ['-C', tree, 'push', 'origin', 'feat/tree']);
  assert.equal(status, 0, output);
  assert.match(output, /✓ node make\.mjs/);
  assert.equal(git('log', '--format=%s', 'feat/tree').output, 'chore: init\n');
  assert.equal(git('config', 'core.bare').output, 'false\n');
});

test('a push that only deletes runs no commands, and one that takes files away runs theirs', () => {
  config("{ commitMessage: false, prePush: 'exit 3' }");
  solo('init');
  withRemote();
  git('push', '-q', '--no-verify', 'origin', 'main', 'main:feat/a');
  assert.equal(git('push', 'origin', ':feat/a').status, 0);

  config("{ commitMessage: false, prePush: { run: 'exit 3', files: 'src/**' } }");
  mkdirSync(join(dir, 'src'));
  write('src/a.js', '1\n');
  git('add', '-A');
  git('commit', '-q', '--no-verify', '-m', 'x');
  git('push', '-q', '--no-verify', 'origin', 'main:feat/a');
  assert.match(git('push', '-f', 'origin', 'HEAD~1:refs/heads/feat/a').output, /✕ exit 3/);
});

test('a command runs again when the packages in its folder are others', () => {
  config("{ remember: true, prePush: { run: 'node -v', in: 'packages/*' } }");
  mkdirSync(join(dir, 'packages/a/node_modules'), { recursive: true });
  write('packages/a/a.js', '1\n');
  write('packages/a/node_modules/.package-lock.json', '{}');
  withRemote();
  solo('pre-push');
  assert.match(solo('pre-push').output, /passed before/);
  write('packages/a/node_modules/.package-lock.json', '{ "a": 1 }');
  assert.doesNotMatch(solo('pre-push').output, /passed before/);
});

test('a signature that Git is asked to show is no part of what is read', () => {
  config('{ history: { unsigned: false } }');
  solo('init');
  withRemote();
  git('push', '-q', '-u', 'origin', 'main');
  const key = join(dir, 'node_modules/key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', key]);
  const settings = { 'gpg.format': 'ssh', 'user.signingkey': `${key}.pub`, 'log.showSignature': 'true' };
  Object.entries(settings).forEach(([name, value]) => git('config', name, value));
  git('commit', '-q', '-S', '--allow-empty', '-m', 'docs: explain page');
  assert.match(solo('commit-msg', '--last').output, /✓ Commit message  docs: explain page/);
  const { status, output } = git('push');
  assert.equal(status, 0, output);
});

test('a word that only begins like a mark is no unfinished commit', () => {
  const commit = (/** @type {string} */ message) => git('commit', '-q', '--no-verify', '--allow-empty', '-m', message);
  config("{ commitMessage: { style: 'conventional' }, history: { unsigned: false } }");
  solo('init');
  withRemote();
  git('push', '-q', '-u', 'origin', 'main');
  commit('feat: temp sensor support');
  commit('fix: tmp folder stays');
  assert.equal(git('push').status, 0);
  const unfinished = ['fix: tmp', 'chore: temp.', 'fix: [temp] page', 'chore: temp: page', 'feat: WIP page'];
  unfinished.push('fix: tmp hack', 'temp commit', 'tmp - save', 'tmp(api): add route');
  unfinished.forEach(commit);
  assert.equal([...git('push').output.matchAll(/isn't finished/g)].length, unfinished.length);
});

test('the hook waits for all that Git writes to it', async () => {
  config("{ commitMessage: false, prePush: 'echo ok' }");
  git('commit', '-q', '--no-verify', '--allow-empty', '-m', 'x');
  const id = git('rev-parse', 'HEAD').output.trim();
  const child = spawn(process.execPath, [BIN, 'pre-push', 'origin', 'url'], { cwd: dir, env });
  child.stdin.write(`refs/heads/main ${id} refs/heads/main ${'0'.repeat(40)}\n`);
  // Longer than Solo takes to start.
  setTimeout(() => child.stdin.end(), 1500);
  assert.equal(await new Promise((resolve) => child.on('close', resolve)), 0);
});

test('a push is checked for secrets, conflicts, and addresses that got past the hook', () => {
  const commit = (/** @type {string} */ message, /** @type {string[]} */ ...more) => {
    git('add', '-A');
    git('commit', '-q', '--no-verify', '--allow-empty', ...more, '-m', message);
  };
  config(
    "{ commitMessage: false, secrets: true, conflicts: true, author: { emails: ['*@example.com'] }, text: false }",
  );
  solo('init');
  withRemote();
  assert.match(git('push', '-u', 'origin', 'main').output, /✓ Quick checks  1 commit\n\n  All passed/);

  write('a.txt', `${TOKEN}\n`);
  commit('feat: add a');
  write('a.txt', '<<<<<<< HEAD\n');
  commit('feat: change a');
  write('a.txt', 'one\n');
  commit('feat: repair a', '--author=Me <me@home.example.org>');
  const { status, output } = git('push');
  assert.notEqual(status, 0);
  assert.match(output, /✕ Quick checks  3 problems/);
  assert.match(output, /GitHub token in a\.txt:1, in commit [0-9a-f]{7}/);
  assert.match(output, /conflict marker "<<<<<<<" left in a\.txt:1, in commit/);
  assert.match(output, /the author's address is "me@home\.example\.org", in\s+commit/);
  assert.match(output, new RegExp(`git rebase -i ${git('rev-parse', '--short=7', 'HEAD~2').output.trim()}~1`));

  git('push', '--no-verify');
  assert.equal(git('push', 'origin', 'HEAD:refs/heads/feat/two').status, 0, 'what is there already stays');
});

test('commits are checked whatever ref takes them to the remote', () => {
  const commit = (/** @type {string} */ message) => git('commit', '-q', '--no-verify', '--allow-empty', '-m', message);
  config('{ commitMessage: false, history: { unsigned: false } }');
  solo('init');
  withRemote();
  git('push', '-u', 'origin', 'main');
  commit('wip');
  git('tag', 'nightly');
  git('tag', '-a', 'v1.0.0', '-m', 'Release 1.0.0');

  for (const ref of ['nightly', 'v1.0.0', 'HEAD:refs/for/main']) {
    const { status, output } = git('push', 'origin', ref);
    assert.notEqual(status, 0, ref);
    assert.match(output, /isn't finished: "wip"/);
  }

  // One that was pushed in its time, whose branch is gone.
  git('push', '-q', '--no-verify', 'origin', 'v1.0.0');
  git('tag', '-d', 'nightly');
  commit('feat: add page');
  git('tag', 'v1.1.0');
  assert.match(git('push', 'origin', 'v1.1.0').output, /✓ Git history  1 commit\n/);
  // Those of notes have messages of Git's own.
  git('notes', 'add', '-m', 'note');
  assert.equal(git('push', 'origin', 'refs/notes/commits').status, 0);
  const file = git('hash-object', '-w', 'package.json').output.trim();
  git('tag', 'file', file);
  assert.equal(git('push', 'origin', 'file').status, 0);
});

test('a push makes no branch with a name that is refused', () => {
  config('{ commitMessage: false, branch: true }');
  solo('init');
  withRemote();
  git('push', '-u', 'origin', 'main');
  const refused = git('push', 'origin', 'HEAD:refs/heads/Bad_Name');
  assert.notEqual(refused.status, 0);
  assert.match(refused.output, /✕ Branch name  1 problem\n\n    ✕ the branch is named "Bad_Name" branch/);
  // The one that is checked out has another name, and keeps it.
  assert.match(refused.output, /git push origin \S+:refs\/heads\/<name>/);
  assert.doesNotMatch(refused.output, /git branch -m/);
  git('branch', 'Bad_Name');
  assert.match(git('push', 'origin', 'Bad_Name').output, /git branch -m Bad_Name <name>/);
  assert.equal(git('push', 'origin', 'HEAD:refs/heads/feat/two', 'HEAD:refs/heads/backup/Old').status, 0);
  // The one that is checked out, by another name for it.
  git('switch', '-q', 'Bad_Name');
  assert.match(git('push', '-u', 'origin', 'HEAD').output, /git branch -m Bad_Name <name>/);
  // An address is shown without what may be a password or a token in it.
  const id = git('rev-parse', 'HEAD').output.trim();
  for (const [address, shown] of [
    ['https://me:madeUp99@git.test/x.git', /git push <address> main:/],
    ['https://madeUp99@git.test/x.git', /git push <address> main:/],
    ['ssh://git@git.test/x.git', /git push ssh:\/\/git@git\.test\/x\.git main:/],
  ]) {
    const input = `refs/heads/main ${id} refs/heads/Bad_Two ${'0'.repeat(40)}\n`;
    const { output } = run(process.execPath, [BIN, 'pre-push', `${address}`, `${address}`], input);
    assert.match(output, /** @type {RegExp} */ (shown));
    assert.doesNotMatch(output, /madeUp99/);
  }
  git('push', '-q', '--no-verify', 'origin', 'HEAD:refs/heads/Bad_Name');
  git('switch', '-q', 'main');
  assert.equal(git('push', 'origin', ':refs/heads/Bad_Name').status, 0, 'it may be deleted');
});

test("a hook of the project's own may read what is pushed before Solo does", () => {
  config('{ commitMessage: false, history: { unsigned: false } }');
  write('.gitignore', 'node_modules\n.solo\n');
  solo('init');
  write('.solo/pre-push', 'while read -r ref rest; do echo "own: $ref"; done\nsolo pre-push "$@"\n');
  withRemote();
  git('push', '-q', '--no-verify', '-u', 'origin', 'main');
  git('commit', '-q', '--no-verify', '--allow-empty', '-m', 'wip');
  const { status, output } = git('push');
  assert.notEqual(status, 0);
  assert.match(output, /own: refs\/heads\/main[\s\S]*isn't finished: "wip"/);
});

test('a tag counts as pushed only when the remote has it', () => {
  const commit = (/** @type {string} */ message) => git('commit', '-q', '--no-verify', '--allow-empty', '-m', message);
  config('{ commitMessage: false, history: { unsigned: false } }');
  solo('init');
  withRemote();
  git('push', '-u', 'origin', 'main');
  git('switch', '-q', '-c', 'release/1.0.0');
  commit('wip');
  git('tag', 'v1.0.0');
  commit('fix: add one');
  git('tag', 'v1.0.1');
  assert.match(
    git('push', 'origin', 'v1.0.1').output,
    /isn't finished: "wip"/,
    'a tag that is only here hides nothing',
  );

  git('push', '-q', '--no-verify', 'origin', 'v1.0.0');
  const { status, output } = git('push', 'origin', 'HEAD:refs/heads/hotfix/1.0.1');
  assert.equal(status, 0, output);
  assert.match(output, /✓ Git history  1 commit\n/, 'also for a branch that starts at a tag');
});

test('a push from the hook of another project is judged by what it pushes itself', () => {
  config("{ commitMessage: false, prePush: 'git -C inner push' }");
  solo('init');
  write('.solo/pre-push', 'solo pre-push "$@"\n');
  withRemote();
  const inner = (/** @type {string[]} */ ...args) => git('-C', 'inner', ...args);
  mkdirSync(join(dir, 'inner/node_modules'), { recursive: true });
  symlinkSync(join(dir, 'node_modules/.bin'), join(dir, 'inner/node_modules/.bin'));
  write('inner/package.json', '{ "type": "module" }\n');
  write('inner/solo.config.js', 'export default { commitMessage: false, history: { unsigned: false } };\n');
  git('init', '-q', '-b', 'main', 'inner');
  git('init', '-q', '--bare', 'inner/node_modules/remote.git');
  inner('remote', 'add', 'origin', 'node_modules/remote.git');
  inner('config', 'user.name', 'Test');
  inner('config', 'user.email', 'test@example.com');
  inner('commit', '-q', '--allow-empty', '-m', 'chore: init');
  inner('push', '-q', '-u', 'origin', 'main');
  inner('commit', '-q', '--allow-empty', '-m', 'wip');
  run(process.execPath, [
    '-e',
    `process.chdir('inner'); process.argv.push('solo', 'install'); import('${pathToFileURL(BIN).href}')`,
  ]);
  const { status, output } = git('push', '-u', 'origin', 'main');
  assert.notEqual(status, 0, output);
  assert.match(output, /isn't finished: "wip"/);
});

test('a branch that a remote has may be copied to another', () => {
  config('{ commitMessage: false, branch: true }');
  solo('init');
  withRemote();
  git('push', '-q', '--no-verify', 'origin', 'HEAD:refs/heads/Old_Name');
  git('init', '-q', '--bare', 'node_modules/mirror.git');
  git('remote', 'add', 'mirror', 'node_modules/mirror.git');
  assert.equal(git('push', 'mirror', 'origin/Old_Name:refs/heads/Old_Name').status, 0);
});

test('the way to correct a commit keeps the merges', () => {
  const commit = (/** @type {string} */ message) => {
    git('add', '-A');
    git('commit', '-q', '--no-verify', '--allow-empty', '-m', message);
    return git('rev-parse', '--short=7', 'HEAD').output.trim();
  };
  const merge = (/** @type {string} */ text) => {
    git('switch', '-q', '-c', 'feat/side', 'HEAD~1');
    commit('feat: add side');
    git('switch', '-q', 'main');
    git('merge', '-q', '--no-ff', '--no-commit', 'feat/side');
    git('branch', '-D', 'feat/side');
    write('merged.txt', text);
    return commit("Merge branch 'feat/side'");
  };
  config('{ commitMessage: false, secrets: true, text: false }');
  solo('init');
  withRemote();
  git('push', '-u', 'origin', 'main');
  commit('feat: add one');
  const merged = merge(`${TOKEN}\n`);
  const last = git('push').output;
  assert.match(last, /git commit --amend/, 'the last commit');
  assert.doesNotMatch(last, /git rebase/);

  commit('feat: add two');
  const below = git('push').output;
  assert.match(below, new RegExp(`"break"[\\s\\S]*git rebase -i --rebase-merges ${merged}\n`));
  git('switch', '-q', '-c', 'feat/other', 'origin/main');
  assert.match(git('push', 'origin', 'main').output, /git switch[\s\S]*git rebase/, 'on another branch');

  git('switch', '-q', 'main');
  git('reset', '-q', '--hard', 'origin/main');
  write('a.txt', `${TOKEN}\n`);
  const first = commit('feat: add a');
  merge('one\n');
  assert.match(git('push').output, new RegExp(`git rebase -i --rebase-merges ${first}~1`), 'before a merge');
});

test('the way to correct a commit loses nothing unsaid', () => {
  const commit = (/** @type {string} */ message, /** @type {string[]} */ ...more) => {
    git('add', '-A');
    git('commit', '-q', '--no-verify', '--allow-empty', '-m', message, ...more);
    return git('rev-parse', '--short=7', 'HEAD').output.trim();
  };
  const merge = (/** @type {string} */ path, /** @type {string} */ text) => {
    git('switch', '-q', '-c', 'feat/side', 'HEAD~1');
    commit(`feat: add side of ${path}`);
    git('switch', '-q', 'main');
    git('merge', '-q', '--no-ff', '--no-commit', 'feat/side');
    git('branch', '-D', 'feat/side');
    write(path, text);
    return commit("Merge branch 'feat/side'");
  };
  const again = /changed only in a\s+merge has to be\s+added again/;
  config('{ commitMessage: false, secrets: true, author: true, text: false, history: { merges: false } }');
  solo('init');
  withRemote();
  git('push', '-u', '--no-verify', 'origin', 'main');
  const restart = () => git('reset', '-q', '--hard', 'origin/main');

  commit('feat: add one');
  const merged = merge('a.txt', `${TOKEN}\n`);
  commit('feat: add two');
  merge('b.txt', 'one\n');
  const { output } = git('push');
  assert.match(output, again, 'a merge above the one to correct');
  assert.match(output, new RegExp(`git rebase -i --rebase-merges ${merged}\n`));

  restart();
  const unfinished = commit('wip');
  merge('c.txt', 'one\n');
  const history = git('push').output;
  assert.match(history, again);
  assert.match(history, new RegExp(`git rebase -i --rebase-merges ${unfinished}~1`));
  assert.match(history, new RegExp(`git rebase --rebase-merges --exec "[^"]+"\\s+${unfinished}~1`));

  // The commit keeps its author, and a tag its commit.
  restart();
  commit('feat: add three', '--author=Test <me@computer.local>');
  git('tag', 'v1');
  const tagged = git('push', 'origin', 'v1').output;
  assert.match(tagged, /git commit --amend --reset-author\n/);
  assert.match(tagged, /git tag -d v1\n/);
  git('switch', '-q', '--detach');
  commit('feat: add four');
  commit('feat: add five', '--author=Test <me@computer.local>');
  git('tag', 'v2');
  git('switch', '-q', '-c', 'feat/other', 'origin/main');
  git('branch', '-D', 'main');
  assert.match(
    git('push', 'origin', 'v2').output,
    /No branch has[\s\S]* v2\.\s+Make one with "git switch -c <name>\s+v2"/,
  );
});

test('the way to correct commits takes none from a tag or from its author', () => {
  const commit = (/** @type {string} */ name, /** @type {string} */ text, /** @type {string[]} */ ...more) => {
    write(name, `${text}\n`);
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', `feat: add ${name}`, ...more);
    return git('rev-parse', '--short=7', 'HEAD').output.trim();
  };
  config('{ commitMessage: false, secrets: true, author: true, text: false }');
  solo('init');
  withRemote();
  git('push', '-u', '--no-verify', 'origin', 'main');

  // The last tag holds all of them, and one beside it isn't made again with them.
  git('switch', '-q', '--detach');
  const first = commit('a.txt', TOKEN);
  git('tag', 'v1');
  git('switch', '-q', '--detach');
  commit('b.txt', 'one');
  git('tag', 'v3', '-m', 'v3');
  git('switch', '-q', '--detach', 'v1');
  commit('c.txt', 'two');
  git('tag', 'v2');
  git('switch', '-q', 'main');
  const { output } = git('push', 'origin', 'v1', 'v3', 'refs/tags/v2:refs/tags/other');
  const [, top] = /git switch -c <name>\s+(v\d)"/.exec(output) ?? [];
  assert.ok(top === 'v2' || top === 'v3', output);
  assert.match(output, new RegExp(`git rebase -i ${first}~1\n[\\s\\S]*git tag -d (?:v1 ${top}|${top} v1)\n`));

  // One commit is on this branch, and the next only in the tag.
  const last = commit('d.txt', TOKEN);
  git('switch', '-q', '--detach');
  commit('e.txt', 'three');
  git('tag', 'v4');
  git('switch', '-q', 'main');
  const above = git('push', 'origin', 'v4').output;
  assert.match(above, new RegExp(`git switch -c <name>\\s+v4"[\\s\\S]*git rebase -i ${last}~1`));
  assert.doesNotMatch(above, /git commit --amend/);

  // A merge above it that isn't pushed is kept too, from another branch as well.
  git('reset', '-q', '--hard', 'origin/main');
  git('switch', '-q', '-c', 'feat/up');
  const low = commit('i.txt', TOKEN);
  git('tag', 'v5');
  git('switch', '-q', '-c', 'feat/side', 'main');
  commit('j.txt', 'six');
  git('switch', '-q', 'feat/up');
  git('merge', '-q', '--no-verify', '--no-ff', '--no-edit', 'feat/side');
  git('switch', '-q', 'main');
  const merged = git('push', 'origin', 'v5').output;
  assert.match(merged, new RegExp(`changed only in a\\s+merge[\\s\\S]*git rebase -i --rebase-merges ${low}~1`));

  // What only looks like a tag is none to delete, and a commit that no branch has gets one.
  git('switch', '-q', '--detach');
  const lone = commit('k.txt', TOKEN);
  git('switch', '-q', 'main');
  const named = git('push', 'origin', `${lone}^{commit}:refs/heads/feat/x`).output;
  assert.match(named, new RegExp(`git switch -c <name>\\s+${lone}"`));
  assert.doesNotMatch(named, /git tag -d/);

  commit('f.txt', TOKEN, '--author=Alice <alice@example.com>');
  commit('g.txt', 'four', '--author=Test <me@computer.local>');
  const mixed = git('push').output;
  assert.match(mixed, /"git\s+commit\s+--amend",\s+and\s+"--reset-author"\s+with\s+it\s+only\s+where/);
  commit('h.txt', 'five', '--author=Alice <alice@computer.local>');
  const others = git('push').output;
  assert.doesNotMatch(others, /--reset-author/);
  assert.match(others, /--author="Name\s+<address>"/);
});

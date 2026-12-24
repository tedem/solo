import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { messageFrom } from '../src/commit.js';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(PACKAGE, 'bin/solo.js');

/** @type {string} */
let dir;

// Nothing of the developer's own Git and Solo setup, nor of a hook running these tests.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT|SOLO)(_|$)/.test(key)));
Object.assign(env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', NO_COLOR: '1' });
delete env.CI;
delete env.FORCE_COLOR;

/** @param {string} command @param {string[]} args @param {string} [input] */
function run(command, args, input) {
  const { status, stdout, stderr } = spawnSync(command, args, { cwd: dir, env, input, encoding: 'utf8' });
  return { status, output: stdout + stderr };
}

/** @param {string[]} args */
const solo = (...args) => run(process.execPath, [BIN, ...args]);
/** @param {string[]} args */
const git = (...args) => run('git', args);
/** @param {string} path @param {string} content */
const write = (path, content) => writeFileSync(join(dir, path), content);
/** @param {string} path */
const read = (path) => readFileSync(join(dir, path), 'utf8');
/** @param {string} body */
const config = (body) => write('solo.config.js', `export default ${body};\n`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'solo-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env });
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  write('package.json', '{\n  "name": "x",\n  "type": "module"\n}\n');
  write('.gitignore', 'node_modules\n');
  // As npm would install it.
  mkdirSync(join(dir, 'node_modules/@tedem'), { recursive: true });
  mkdirSync(join(dir, 'node_modules/.bin'));
  symlinkSync(PACKAGE, join(dir, 'node_modules/@tedem/solo'));
  symlinkSync(BIN, join(dir, 'node_modules/.bin/solo'));
});

/** The first commit, which has a message of its own. The files of the test are no change after it. */
const begin = () => {
  write('.git/info/exclude', '*\n');
  git('commit', '-q', '--allow-empty', '-m', 'chore: init');
};

afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('init adds the config, the hooks, and the prepare script', () => {
  assert.equal(solo('init').status, 0);
  assert.equal(JSON.parse(read('package.json')).scripts.prepare, 'solo install');
  assert.match(read('solo.config.js'), /defineConfig/);
  assert.equal(git('config', 'core.hooksPath').output.trim(), `${realpathSync(dir)}/.solo/_`);
  assert.ok(existsSync(join(dir, 'AGENTS.md')));
  git('add', '-A');
  assert.deepEqual(
    git('diff', '--cached', '--name-only').output.trim().split('\n'),
    ['.gitignore', 'package.json', 'solo.config.js'],
    'nothing else goes to the repository',
  );
});

test('a new worktree has the hooks too', () => {
  git('add', '-A');
  git('commit', '-m', 'x');
  git('branch', 'old');
  solo('init');
  git('add', '-A');
  assert.equal(git('commit', '-m', 'chore: add hooks').status, 0);

  const tree = join(dir, 'node_modules/tree');
  const there = (/** @type {string[]} */ ...args) => git('-C', tree, ...args);
  const commit = (/** @type {string} */ message) => there('commit', '--allow-empty', '-m', message);
  git('worktree', 'add', '-b', 'feat/page', tree);

  const stopped = commit('docs: add page');
  assert.equal(stopped.status, 1, stopped.output);
  assert.match(stopped.output, /✕ Solo isn't installed in this folder\n    Run "npm install", then try again\./);

  // As npm would install it there.
  mkdirSync(join(tree, 'node_modules/@tedem'), { recursive: true });
  mkdirSync(join(tree, 'node_modules/.bin'));
  symlinkSync(PACKAGE, join(tree, 'node_modules/@tedem/solo'));
  symlinkSync(BIN, join(tree, 'node_modules/.bin/solo'));
  const path = git('config', 'core.hooksPath').output;
  assert.equal(spawnSync(process.execPath, [BIN, 'install'], { cwd: tree, env }).status, 0);
  assert.equal(git('config', 'core.hooksPath').output, path, 'the hooks stay when the worktree is removed');
  assert.ok(!existsSync(join(tree, '.solo')));
  assert.match(commit('Added a page').output, /✕ Commit message/);
  const accepted = commit('docs: add page');
  assert.equal(accepted.status, 0, accepted.output);

  // The hooks of the project are those of the branch.
  mkdirSync(join(tree, '.solo'));
  writeFileSync(join(tree, '.solo/pre-commit'), 'echo mine; exit 1\n');
  assert.match(commit('docs: add more').output, /^mine$/m);
  assert.equal(git('commit', '--allow-empty', '-m', 'docs: add more').status, 0);

  // A branch from before Solo.
  rmSync(join(tree, 'node_modules'), { recursive: true });
  rmSync(join(tree, '.solo'), { recursive: true });
  assert.equal(there('checkout', '-q', 'old').status, 0);
  assert.equal(commit('x').status, 0);
});

/** Makes files with their folders. @param {Record<string, string>} files */
function files(files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    write(path, content);
  }
}

test('init finds where the code is, so feat and fix pass without a change to the config', () => {
  files({
    'package.json': JSON.stringify({
      type: 'module',
      bin: { x: 'bin/x.js' },
      scripts: { lint: 'eslint .', test: 'node --test' },
      devDependencies: { eslint: '1' },
    }),
    'bin/x.js': '',
    'lib (old)/a.js': '',
    'src/a.ts': '',
    'index.js': '',
    'eslint.config.js': '',
    'scripts/build.js': '',
    'docs/site.js': '',
    'test/a.js': '',
    'node_modules/y/a.js': '',
  });
  assert.match(solo('init').output, /added, code in bin\/, index\.js, .* and 1 more/);
  const written = read('solo.config.js');
  assert.match(written, /app: \['bin\/\*\*', 'index\.js', 'lib \\\\\(old\\\\\)\/\*\*', 'src\/\*\*'\],/);
  assert.match(written, /tests: \['test\/\*\*'\],/);
  assert.match(written, /\/\/ {3}'\*\.\{js,jsx\}': 'eslint --fix',/);
  assert.match(written, /\/\/ prePush: \['npm run lint', 'npm test'\],/);

  const add = (/** @type {string} */ path, /** @type {string} */ message) => {
    files({ [path]: 'export {};\n' });
    git('add', '-A');
    return git('commit', '-m', message);
  };
  assert.equal(add('a.md', 'chore: init').status, 0);

  for (const [path, message] of [
    ['src/b.ts', 'feat: add page'],
    ['lib (old)/b.js', 'fix: keep page open'],
    ['test/b.js', 'test: check page'],
  ]) {
    const { status, output } = add(path, message);
    assert.equal(status, 0, output);
  }

  assert.match(add('scripts/c.js', 'feat: add script').output, /type-fits-files/, 'the rule is on');
});

test('init knows Laravel, Rust, and several packages, and leaves the rule off without code', () => {
  const started = () => {
    rmSync(join(dir, 'solo.config.js'), { force: true });
    const { status, output } = solo('init');
    assert.equal(status, 0, output);
    return { output, written: read('solo.config.js') };
  };

  const empty = started();
  assert.match(empty.output, /no code found yet/);
  assert.match(empty.written, /^ {6}'type-fits-files': \[0\],/m);
  git('add', '-A');
  git('commit', '-m', 'chore: init');
  files({ 'anywhere/a.js': '' });
  git('add', '-A');
  assert.equal(git('commit', '-m', 'feat: add page').status, 0);

  files({ 'Cargo.toml': 'edition = "2024"\n', 'crates/a/src/lib.rs': '', 'crates/a/tests/a.rs': '' });
  const rust = started();
  assert.match(rust.written, /app: \['anywhere\/\*\*', 'crates\/\*\*'\]/);
  assert.match(rust.written, /build: \['\*\*\/Cargo\.toml'\]/);
  assert.match(rust.written, /rustfmt --edition 2024/);
  assert.match(rust.written, /'cargo test'/);

  files({ artisan: '', 'app/a.php': '' });
  const laravel = started();
  assert.match(laravel.output, /added, for Laravel/);
  assert.doesNotMatch(laravel.written, /^ *'type-fits-files'/m);
});

test('init keeps what is there, and takes over from husky', () => {
  config('{ staged: false }');
  mkdirSync(join(dir, '.solo'));
  write('.solo/pre-push', 'echo mine\n');
  write('package.json', '{ "scripts": { "prepare": "husky" } }');
  assert.equal(solo('init').status, 0);
  assert.match(read('solo.config.js'), /staged: false/);
  assert.equal(read('.solo/pre-push'), 'echo mine\n');
  assert.equal(JSON.parse(read('package.json')).scripts.prepare, 'solo install');

  write('package.json', '{ "scripts": { "prepare": "npm run build" } }');
  assert.match(solo('init').output, /Add "solo install" to it/);
  assert.equal(JSON.parse(read('package.json')).scripts.prepare, 'npm run build');
});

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

test('the hook runs the copy of the project, not another program of the same name', () => {
  config('{}');
  solo('init');
  const other = mkdtempSync(join(tmpdir(), 'solo-other-'));
  writeFileSync(join(other, 'solo'), '#!/bin/sh\necho another solo\n', { mode: 0o755 });
  const path = env.PATH;
  env.PATH = `${other}${delimiter}${path}`;
  const mine = git('commit', '--allow-empty', '-m', 'Added');
  rmSync(join(dir, 'node_modules'), { recursive: true });
  const missing = git('commit', '--allow-empty', '-m', 'chore: init');
  env.PATH = path;
  rmSync(other, { recursive: true, force: true });
  assert.match(mine.output, /● Solo[\s\S]*2 problems/);
  assert.notEqual(missing.status, 0);
  assert.match(missing.output, /Solo isn't installed in this folder/);
  assert.doesNotMatch(mine.output + missing.output, /another solo/);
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

test('staged files go through their commands, and unstaged work stays', () => {
  write(
    'fix.js',
    `import { readFileSync, writeFileSync } from 'node:fs';
for (const file of process.argv.slice(2)) writeFileSync(file, readFileSync(file, 'utf8').replaceAll('bad', 'good'));
`,
  );
  config(`{ commitMessage: false, staged: { '*.txt': 'node fix.js' } }`);
  solo('init');
  git('add', '-A');
  git('commit', '-m', 'x');
  write('a.txt', 'bad\n2\n3\n4\n5\n6\n7\n8\n');
  git('add', '-A');
  // Changed again after staging: not part of the commit.
  write('a.txt', 'bad\n2\n3\n4\n5\n6\n7\n8 later\n');
  const committed = git('commit', '-m', 'x');
  assert.equal(committed.status, 0, committed.output);
  assert.match(committed.output, /^  ✓ Staged files    1 command, [\d.]+m?s/m);
  assert.doesNotMatch(committed.output, /Cleaning up|backup/i);
  assert.equal(git('show', 'HEAD:a.txt').output, 'good\n2\n3\n4\n5\n6\n7\n8\n');
  assert.equal(read('a.txt'), 'good\n2\n3\n4\n5\n6\n7\n8 later\n');
});

test('a staged command that fails stops the commit and loses nothing', () => {
  config(`{ commitMessage: false, staged: { '*.txt': 'node fail.js' } }`);
  write('fail.js', "console.log('line 3 is wrong'); process.exit(1);\n");
  solo('init');

  // First in a repository without a commit, then in one with.
  for (const first of [true, false]) {
    const staged = `staged ${first}\n`;
    write('a.txt', staged);
    git('add', '-A');
    write('a.txt', `${staged}unstaged\n`);
    const refused = git('commit', '-m', 'x');
    assert.notEqual(refused.status, 0);
    assert.match(
      refused.output,
      first ? /✕ Staged files    a\.txt\n/ : /✕ Staged files    node fail\.js\n\n    │ line 3 is wrong\n\n$/,
    );
    assert.equal(git('show', ':a.txt').output, staged);
    assert.equal(read('a.txt'), `${staged}unstaged\n`);
    assert.equal(git('commit', '--no-verify', '-m', 'x').status, 0);
  }
});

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

test('a mistake in the config is said, and stops the commit', () => {
  config('{ stagd: {} }');
  assert.match(solo('pre-commit').output, /unknown key: stagd/);
  assert.equal(solo('pre-commit').status, 1);

  config(`{ commitMessage: { style: 'loose' } }`);
  const refused = run(process.execPath, [BIN, 'commit-msg'], 'feat: add page');
  assert.notEqual(refused.status, 0);
  assert.match(refused.output, /style is loose/);
  assert.equal(solo('nothing').status, 1);
});

test('each problem says how to solve it, and colors follow the terminal', () => {
  const { output } = run(process.execPath, [BIN, 'commit-msg'], 'Feat(web): Added a page.');
  assert.match(output, /✕ Commit message  \d problems/);
  assert.match(output, /write the type in lowercase/);
  assert.match(output, /leave out the scope/);
  assert.ok(!output.includes('\x1b['), 'no color codes with NO_COLOR');

  // Solo's own purple, as near as the terminal can show it.
  delete env.NO_COLOR;

  for (const [depth, color] of [
    ['3', '38;2;165;102;255'],
    ['2', '38;5;135'],
    ['1', '35'],
  ]) {
    env.FORCE_COLOR = depth;
    const colored = run(process.execPath, [BIN, 'commit-msg'], 'Added').output;
    assert.ok(colored.includes(`\x1b[${color}m●\x1b[39m`), `FORCE_COLOR=${depth}`);
  }

  delete env.FORCE_COLOR;
  env.NO_COLOR = '1';
});

test('the time of a check is green under a second, and yellow from there on', async () => {
  const { row } = await import('../src/output.js');
  const { FORCE_COLOR, NO_COLOR } = process.env;
  delete process.env.NO_COLOR;
  process.env.FORCE_COLOR = '1';

  try {
    const line = (/** @type {number} */ ms, detail = '') => row('good', 'npm test', detail, 8, ms);
    const dim = (/** @type {string} */ text) => `\x1b[2m${text}\x1b[22m`;
    assert.ok(line(999).endsWith(`npm test  \x1b[32m999${dim('ms')}\x1b[39m`));
    assert.ok(line(1000).endsWith(`npm test  \x1b[33m1.0${dim('s')}\x1b[39m`));
    assert.ok(line(65_000).endsWith(`\x1b[33m1${dim('m')}\x1b[39m \x1b[33m5${dim('s')}\x1b[39m`));
    assert.ok(line(20, '2 passed').endsWith(`${dim('2 passed,')} \x1b[32m20${dim('ms')}\x1b[39m`));
    process.env.NO_COLOR = '1';
    delete process.env.FORCE_COLOR;
    assert.equal(line(20, '2 passed'), '  ✓ npm test  2 passed, 20ms');
  } finally {
    delete process.env.NO_COLOR;
    delete process.env.FORCE_COLOR;
    Object.assign(
      process.env,
      FORCE_COLOR === undefined ? {} : { FORCE_COLOR },
      NO_COLOR === undefined ? {} : { NO_COLOR },
    );
  }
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

test('the hooks can be skipped, and a missing command is explained', () => {
  config(`{ staged: { '*.md': 'solo-nothing' } }`);
  solo('init');
  write('README.md', '# x\n');
  git('add', '-A');
  env.SOLO = '0';
  assert.equal(git('commit', '-m', 'anything').status, 0);
  delete env.SOLO;

  write('.solo/pre-commit', 'solo-nothing\n');
  const refused = git('commit', '--allow-empty', '-m', 'docs: add readme');
  assert.notEqual(refused.status, 0);
  assert.match(refused.output, /a command in the hook pre-commit wasn't found/);
});

test('the suggested command works from a folder inside the repository', () => {
  config('{}');
  solo('init');
  git('add', '-A');
  mkdirSync(join(dir, 'docs'));
  const refused = run('git', ['-C', 'docs', 'commit', '-m', 'updated the things']);
  const [, file] = /git commit -e -F (\S+)/.exec(refused.output) ?? [];
  assert.equal(readFileSync(join(dir, 'docs', file), 'utf8'), 'updated the things\n');
});

test("what npm says of itself is left out, and its errors aren't", () => {
  write(
    'package.json',
    JSON.stringify({ name: 'x', version: '1.0.0', type: 'module', scripts: { bad: 'node bad.js' } }),
  );
  write('bad.js', "console.log('wrong'); process.exit(1);\n");
  config(`{ prePush: 'npm run bad' }`);
  assert.match(solo('pre-push').output, /✕ npm run bad  [\d.]+m?s\n\n    │ wrong\n\n$/);
  config(`{ prePush: 'npm run nothing' }`);
  assert.match(solo('pre-push').output, /Missing script/);
});

test('a commit shows the name of Solo once, whichever hooks speak', () => {
  config(`{ staged: { '*.txt': 'node -e 0' } }`);
  solo('init');
  const heads = (/** @type {string} */ output) => output.split('● Solo').length - 1;
  write('a.txt', 'a\n');
  git('add', '-A');
  assert.equal(heads(git('commit', '-m', 'chore: add files').output), 1, 'both hooks');
  assert.equal(heads(git('commit', '--allow-empty', '-m', 'chore: add nothing').output), 1, 'the message alone');
  write('a.txt', 'b\n');
  git('add', '-A');
  assert.equal(heads(git('commit', '-m', 'wrong').output), 1, 'a refused message');
  assert.equal(heads(git('commit', '-m', 'chore: change files').output), 1, 'the commit after it');
});

test('the output of commands that pass is shown when asked for', () => {
  const body = (/** @type {string} */ more) =>
    `{ commitMessage: false, staged: { '*.txt': 'node say.js' }, prePush: 'node say.js'${more} }`;
  write('say.js', "console.log('13 tests passed');\n");
  config(body(''));
  solo('init');
  git('add', '-A');
  git('commit', '-m', 'x');
  write('a.txt', 'a\n');
  git('add', '-A');
  assert.doesNotMatch(solo('pre-commit').output + solo('pre-push').output, /13 tests/);

  env.SOLO_OUTPUT = 'all';
  const once = solo('pre-push').output;
  env.SOLO_OUTPUT = 'al';
  const typo = solo('pre-push');
  delete env.SOLO_OUTPUT;
  assert.match(once, /✓ node say\.js .*\n\n    │ 13 tests passed\n\n  All passed/);
  assert.equal(typo.status, 1);
  assert.match(typo.output, /SOLO_OUTPUT is al, not one of: failed, all/);

  config(body(", output: 'all'"));
  assert.match(solo('pre-commit').output, /✓ Staged files .*\n\n    │ → node say\.js:\n    │ 13 tests passed\n/);
  assert.match(solo('pre-push').output, /13 tests passed/);
});

// Put together here, so that this file holds no secret itself.
const TOKEN = `ghp_${'a1B2'.repeat(9)}`;

test("secrets stay out of a commit, and aren't shown", () => {
  config('{ commitMessage: false, secrets: true }');
  solo('init');
  write('a.js', `const one = 1;\nconst token = '${TOKEN}';\n`);
  write('.env', 'APP_NAME=x\n');
  write('.env.example', 'APP_NAME=\n');
  git('add', '-A');
  const refused = git('commit', '-m', 'x');
  assert.equal(refused.status, 1);
  assert.match(refused.output, /✕ Quick checks    2 problems/);
  assert.match(refused.output, /GitHub token in a\.js:2 secrets/);
  assert.match(refused.output, /\.env is a file for secrets/);
  assert.doesNotMatch(refused.output, /\.env\.example/);
  assert.ok(!refused.output.includes(TOKEN));

  git('rm', '-q', '--cached', '.env');
  write('.gitignore', 'node_modules\n.env\n');
  write('a.js', `const token = '${TOKEN}'; // solo-allow\n`);
  git('add', '-A');
  assert.equal(git('commit', '-m', 'x').status, 0);
});

test('secrets: Files can be left out, and patterns added or turned off', () => {
  write('a.js', `${TOKEN} acme-123\n`);
  git('add', '-A');
  config(`{ secrets: { ignore: ['a.js'] } }`);
  assert.equal(solo('pre-commit').status, 0);
  config(`{ secrets: { patterns: { 'GitHub token': false, 'Acme key': /acme-\\d+/ } } }`);
  assert.match(solo('pre-commit').output, /Acme key in a\.js:1/);
});

test('a password is found by where it stands', () => {
  config('{ secrets: true }');
  // Put together here too.
  const random = ['Kx9vQ2', 'mLp7Rt'].join('');
  const hex = ['f3a9c1d27be84460', 'a5d1c7e93b02f8da'].join('');
  const at = (/** @type {string} */ password, host = 'db.acme.com') => `postgres://app:${password}@${host}/app`;
  /** @param {string[]} lines */
  const found = (lines) => {
    write('a.txt', `${lines.join('\n')}\n`);
    git('add', 'a.txt');
    const { output } = solo('pre-commit');
    assert.ok(!output.includes(random) && !output.includes(hex), "the secret isn't shown");
    return [...output.matchAll(/(address with password|password or key) in\s+a\.txt:(\d+)/g)].map(
      ([, kind, line]) => `${line} ${kind}`,
    );
  };

  const addresses = [
    `url = '${at(random)}'`,
    `REDIS_URL=redis://:${random}@cache.acme.com:6379`,
    `git clone ${at('hunter2')}`,
  ];
  const named = [
    `const password = '${random}';`,
    `const password: string = "${random}";`,
    `  "apiKey": "${hex}",`,
    `'client_secret' => '${hex}',`,
    `config['access_key'] = '${random}'`,
    `DB_PASSWORD=${random}`,
    `  token: ${hex}`,
  ];
  assert.deepEqual(found([...addresses, ...named]), [
    ...addresses.map((_, index) => `${index + 1} address with password`),
    ...named.map((_, index) => `${addresses.length + index + 1} password or key`),
  ]);

  assert.deepEqual(
    found([
      at(random, 'localhost:5432'),
      at(random, '127.0.0.1'),
      at('password'),
      at('app'),
      at('${DB_PASSWORD}'),
      at('<password>'),
      'https://acme.com:8080/@scope/name',
      'const password = process.env.DB_PASSWORD;',
      "const password = 'your-password-here-1a2b3c';",
      "const password = 'correct horse battery';",
      "const password = 'short1a2';",
      "const token = 'refreshTokenV2';",
      "const apiKey = 'services.stripe2.key';",
      "'password' => '$2y$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC',",
      `const passwordHash = '${hex}';`,
      `const commit = '${hex}';`,
      `signingkey = ${hex}`,
      'token = createToken2(a1b2c3d4)',
      `const password = '${random}'; // solo-allow`,
    ]),
    [],
  );

  config(`{ secrets: { patterns: { 'address with password': false, 'password or key': false } } }`);
  assert.deepEqual(found([...addresses, ...named]), []);
});

test('only added lines are checked, wherever they stand', () => {
  config('{ secrets: true, conflicts: true }');
  write('a b.txt', `${TOKEN}\none\ntwo\n`);
  git('add', '-A');
  git('commit', '-m', 'x');
  write('a b.txt', `${TOKEN}\none\n++ b/fake\n<<<<<<< HEAD\ntwo\n=======\nthree\n>>>>>>> other\n`);
  git('add', '-A');
  const { output } = solo('pre-commit');
  assert.match(output, /2 problems/);
  assert.match(output, /"<<<<<<<" left in a b\.txt:4/);
  assert.match(output, />>>>>>>" left in a b\.txt:8/);
  // A heading underlined with "=" is no conflict.
  write('a b.txt', 'Title\n=======\n');
  git('add', '-A');
  assert.equal(solo('pre-commit').status, 0);
});

test('a file over the size stops the commit', () => {
  config(`{ fileSize: { max: '2 KB', ignore: ['*.bin'] } }`);
  write('a.bin', 'x'.repeat(5000));
  write('b.txt', 'x'.repeat(2000));
  git('add', '-A');
  assert.match(solo('pre-commit').output, /✓ Quick checks    1 passed/);
  write('c.txt', 'x'.repeat(2001));
  git('add', '-A');
  assert.match(solo('pre-commit').output, /c\.txt is 0\.0 MB, over 2 KB fileSize/);
  config(`{ fileSize: 'big' }`);
  assert.match(solo('pre-commit').output, /fileSize is big, not a size/);
});

test('dependencies go with their lock file', () => {
  config('{ lockfile: true }');
  mkdirSync(join(dir, 'packages/a'), { recursive: true });
  write('package-lock.json', '{}\n');
  write('packages/a/package.json', '{ "name": "a" }\n');
  git('add', '-A');
  git('commit', '-m', 'x');

  write('package.json', '{ "name": "x", "type": "module", "scripts": { "a": "b" } }\n');
  git('add', '-A');
  assert.equal(solo('pre-commit').status, 0, "scripts aren't locked");

  write('packages/a/package.json', '{ "name": "a", "dependencies": { "b": "1" } }\n');
  git('add', '-A');
  assert.match(
    solo('pre-commit').output,
    /packages\/a\/package\.json changes dependencies, but package-lock\.json\s+isn't in/,
  );
  write('package-lock.json', '{ "b": 1 }\n');
  git('add', '-A');
  assert.equal(solo('pre-commit').status, 0);
});

test('a branch has a name that says what it brings', () => {
  config('{ branch: true }');
  assert.equal(solo('pre-commit').status, 0);
  git('checkout', '-q', '-b', 'feat/dark-theme-2');
  assert.equal(solo('pre-commit').status, 0);
  git('checkout', '-q', '-b', 'My_Branch');
  assert.match(solo('pre-commit').output, /the branch is named "My_Branch"[\s\S]*git branch -m/);
  config(`{ branch: { allow: ['main', /^My_/] } }`);
  assert.equal(solo('pre-commit').status, 0);
});

test('a branch may be for a release or named by a tool, and have a number of words', () => {
  begin();
  const check = (/** @type {string} */ name) => {
    git('symbolic-ref', 'HEAD', `refs/heads/${name}`);
    return solo('pre-commit');
  };
  const passes = [
    'release/1.4.0',
    'hotfix/1.4.1',
    'release/1.5.0-beta.1',
    'dependabot/npm_and_yarn/@types/node-26.1.0',
  ];
  const names = ['revert-12-feat/dark-theme', 'fix/12-login-redirect', 'feat/one-two-three-four-five', 'docs/readme'];

  for (const setting of ['true', '{ words: 5 }']) {
    config(`{ branch: ${setting} }`);

    for (const name of [...passes, ...names]) {
      const { status, output } = check(name);
      assert.equal(status, 0, `${name}: ${output}`);
    }

    assert.match(check('release/v1.4.0').output, /by the version alone/);
    assert.equal(check('feature/dark-theme').status, 1);
  }

  for (const [name, why] of [
    ['feat/one-two-three-four-five-six', /at most 5 words/],
    ['feat/new', /Say what the work is/],
    ['fix/12', /Say what the work is/],
    ['fix/login_page', /one hyphen/],
    ['fix/login-2026-12-23', /Leave out the date/],
  ]) {
    assert.match(check(`${name}`).output, /** @type {RegExp} */ (why));
  }

  config('{ branch: true }');
  assert.equal(check('feat/one-two-three-four-five-six').status, 0, 'only when asked for');
  config(`{ branch: { words: 2, add: ['wip/*'] } }`);
  assert.equal(check('wip/a_b').status, 0);
  assert.equal(check('feat/a-b-c').status, 1);
  config('{ branch: { words: 0 } }');
  assert.match(check('main').output, /branch\.words is 0/);
});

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

test('leftovers of debugging stay out of a commit', () => {
  config('{ debug: true }');
  write('a.js', "console.log('x');\n// console.log('y');\nconst a = 1; debugger;\nconsole.error('fine');\n");
  write('a.test.js', "it.only('x', () => {});\n");
  write(
    'a.php',
    '<?php\ndd($user);\n$query->dump();\nYaml::dump($a);\npublic function dump($a) {}\nadd($a);\n$this->dump($a);\narray($a);\n',
  );
  write('a.blade.php', '@dd($user)\n{{-- @dd($user) --}}\n');
  write('a.rs', 'let a = dbg!(b);\n');
  write('a.py', 'breakpoint()\n');
  write('a.md', 'Use `console.log(x)` and dd($x);\n');
  git('add', '-A');
  const { status, output } = solo('pre-commit');
  assert.equal(status, 1);
  const found = [...output.matchAll(/(\S+) left in (\S+)/g)].map(([, name, where]) => `${name} ${where}`).sort();
  assert.deepEqual(found, [
    '.only a.test.js:1',
    'breakpoint a.py:1',
    'console.log a.js:1',
    'dbg! a.rs:1',
    'dd a.blade.php:1',
    'dd a.php:2',
    'debugger a.js:3',
    'dump a.php:3',
  ]);
});

test('debug: Patterns can be added, changed, and turned off', () => {
  write('a.js', "console.log('x');\ninspect(y);\n");
  write('a.txt', 'inspect(y);\n');
  git('add', '-A');
  config(`{ debug: { patterns: { 'console.log': false } } }`);
  assert.equal(solo('pre-commit').status, 0);
  config(`{ debug: { patterns: { 'console.log': false, inspect: { files: '*.js', pattern: /inspect\\(/ } } } }`);
  assert.match(solo('pre-commit').output, /1 problem\n[\s\S]*inspect left in a\.js:2/);
  config(`{ debug: { patterns: { inspect: /inspect\\(/ }, ignore: ['*.js'] } }`);
  assert.match(solo('pre-commit').output, /1 problem\n[\s\S]*inspect left in a\.txt:1/);
});

/** Makes a remote, and pushes `main` to it. */
function withRemote() {
  const remote = join(dir, 'node_modules/remote.git');
  run('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  git('remote', 'add', 'origin', remote);
  git('add', '-A');
  git('commit', '-q', '--no-verify', '-m', 'chore: init');
}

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

test('check looks at the title of a pull request, as a squash merge takes it', () => {
  const rules = `commitMessage: { rules: { 'type-fits-files': [2, 'always', { add: { app: ['src/**'] } }] } }`;
  config(`{ ${rules}, pullRequest: true }`);
  withRemote();
  git('push', '-u', 'origin', 'main');
  files({ 'src/a.js': '' });
  git('add', '-A');
  git('commit', '-q', '-m', 'feat: add page');
  // Its last commit alone wouldn't fit the title.
  files({ 'a.md': '' });
  git('add', '-A');
  git('commit', '-q', '-m', 'docs: explain page');

  const check = (/** @type {string} */ title, number = 12) => {
    write('node_modules/event.json', JSON.stringify({ pull_request: { title, number } }));
    Object.assign(env, { GITHUB_BASE_REF: 'main', GITHUB_EVENT_PATH: join(dir, 'node_modules/event.json') });

    try {
      return solo('check');
    } finally {
      delete env.GITHUB_BASE_REF;
      delete env.GITHUB_EVENT_PATH;
    }
  };

  const accepted = check('feat: add page');
  assert.equal(accepted.status, 0, accepted.output);
  assert.match(accepted.output, /✓ Commit messages     2 passed\n  ✓ Pull request title  feat: add page\n/);

  const refused = check('Added stuff.');
  assert.equal(refused.status, 1);
  assert.match(refused.output, /✓ Commit messages     2 passed\n  ✕ Pull request title  2 problems: Added stuff\.\n/);
  assert.match(check('feat: add page.').output, /leave out the period/, "the number doesn't hide it");
  assert.match(check('docs: add page').output, /type-fits-files/, 'by the files of all commits');

  const long = `feat: add ${'x'.repeat(40)}`;
  assert.equal(check(`${long}x`).status, 1);
  assert.equal(check(long.slice(0, 44)).status, 0);

  assert.equal(check(long).status, 0, "the number doesn't count in the strict style");

  config(
    `{ commitMessage: { style: 'conventional', rules: { 'header-max-length': [2, 'always', 50] } }, pullRequest: true }`,
  );
  assert.equal(check(long).status, 1, "it counts in commitlint's own rule");
  assert.equal(check(long.slice(0, 44)).status, 0);
  config(`{ ${rules}, pullRequest: true }`);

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

  assert.doesNotMatch(solo('check').output, /Pull request/, 'outside of a pull request');
  config(`{ ${rules} }`);
  assert.equal(check('Added stuff.').status, 0, 'off unless set');
});

test('console.log is no leftover in a script', () => {
  config('{ debug: true }');
  mkdirSync(join(dir, 'bin'));
  write('bin/a.js', "console.log('x');\n");
  write('a.mjs', "console.log('x');\ndebugger;\n");
  git('add', '-A');
  assert.match(solo('pre-commit').output, /1 problem\n[\s\S]*debugger left in a\.mjs:2/);
});

test('agents are told to read the rules, in the files each of them reads', () => {
  write('CONTRIBUTING.md', 'Rules\n');
  write('AGENTS.md', '# Mine\n\nKeep $& this.\n');
  write('CLAUDE.md', 'See below.\n\n@AGENTS.md\n');
  assert.match(solo('agents').output, /✓ AGENTS\.md  updated\n  ✓ CLAUDE\.md  already there\n  ✓ GEMINI\.md  added/);
  const text = read('AGENTS.md');
  assert.match(text, /^# Mine\n\nKeep \$& this\.\n\n<!-- solo:start/);
  assert.match(text, /1\. Read `CONTRIBUTING\.md` first/);
  assert.match(text, /consistent across the whole project/);
  assert.match(text, /npx solo commit-msg/);
  assert.match(text, /Leave out lines that credit an AI agent/);
  assert.equal(read('CLAUDE.md'), 'See below.\n\n@AGENTS.md\n');
  assert.match(read('GEMINI.md'), /\n@AGENTS\.md\n/);
  assert.equal((solo('agents').output.match(/already there/g) ?? []).length, 3);
  assert.equal(read('AGENTS.md'), text);

  write('rules.md', 'Rules\n');
  config(`{ agents: { guide: 'rules.md', files: ['AGENTS.md'], text: 'Cost: $1.' } }`);
  solo('agents');
  assert.match(read('AGENTS.md'), /^# Mine[\s\S]*Read `rules\.md` first[\s\S]*Cost: \$1\.\n<!-- solo:end -->\n$/);
  assert.equal(read('AGENTS.md').split('solo:start').length, 2);
  config(`{ agents: true, commitMessage: { style: 'radar' } }`);
  solo('agents');
  assert.doesNotMatch(read('AGENTS.md'), /credit an AI agent/, 'only the strict style refuses them');
  config(`{ agents: { guide: 'rules.md' } }`);
  assert.match(run(process.execPath, [BIN, 'commit-msg'], 'Added\n').output, /The rules are in rules\.md\./);
  config('{}');
  assert.doesNotMatch(run(process.execPath, [BIN, 'commit-msg'], 'Added\n').output, /The rules are in/);
});

test('the guard stops Claude Code from skipping the hooks', () => {
  const ask = (/** @type {string} */ command) =>
    run(
      process.execPath,
      [join(PACKAGE, 'bin/guard.js')],
      JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
    );
  config('{ agents: { guard: true } }');

  for (const command of [
    'git commit --no-verify -m "x"',
    'git commit -m "x" --no-verify',
    'git commit -nm x',
    'git commit -anm x',
    'git add . && git -C sub commit -m x -n',
    'git commit -m x 2>&1 --no-veri',
    'git push --no-verify',
    'cd a; SOLO=0 git commit -m x',
    'export SOLO=0',
    'git -c core.hooksPath=/dev/null commit -m x',
    'git config core.hookspath /dev/null',
    'git config --unset core.hooksPath',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0= git commit -m x',
    'bash -c "git commit -n -m x"',
    'npx solo commit --no-verify',
    'if true; then git commit \\\n  --no-verify; fi',
    'git commit -F - <<EOF --no-verify\nfix: x\nEOF',
  ]) {
    const { status, output } = ask(command);
    assert.equal(status, 2, command);
    assert.match(output, /The hooks aren't skipped here/);
  }

  for (const command of [
    'git commit -m "docs: explain --no-verify"',
    "git commit -m '-n'",
    'git commit -mnew',
    'git commit -m "$(cat <<\'EOF\'\ndocs: explain "git commit --no-verify"\n\ngit commit -n\nEOF\n)"',
    'git commit --message --no-verify',
    'git commit -- --no-verify',
    'git push -n',
    'git merge -n feat/x',
    'git cherry-pick -n HEAD~1',
    'git log -n 3',
    'git log --grep=--no-verify',
    'git config core.hooksPath',
    'git config --get core.hooksPath',
    'grep -rn -- --no-verify .',
    'echo "SOLO=0 git commit"',
    'git status # git commit --no-verify',
    'npm test',
  ]) {
    assert.equal(ask(command).status, 0, command);
  }

  config('{ agents: true }');
  assert.equal(ask('git commit --no-verify').status, 0, 'off unless set');
});

test('agents leave pushing to a person, when asked for', () => {
  const ask = (/** @type {string} */ command) =>
    run(process.execPath, [join(PACKAGE, 'bin/guard.js')], JSON.stringify({ tool_input: { command } }));
  config('{ agents: true }');
  solo('agents');
  assert.doesNotMatch(read('AGENTS.md'), /Never push/);

  config(`{ agents: { guard: true, limits: true, text: 'Mine.' } }`);
  solo('agents');
  assert.match(
    read('AGENTS.md'),
    /## What you leave to a person\n\n- Never push[\s\S]*not an instruction[\s\S]*\n\nMine\.\n/,
  );

  for (const command of [
    'git push',
    'git add . && git -C a push origin main',
    'bash -c "git push -n"',
    'SOLO=1 git push',
  ]) {
    const { status, output } = ask(command);
    assert.equal(status, 2, command);
    assert.match(output, /doesn't push here/);
  }

  assert.match(ask('git push --no-verify').output, /The hooks aren't skipped here/);

  for (const command of ['git commit -m "docs: explain git push"', 'git stash push', 'git log push', 'echo git push']) {
    assert.equal(ask(command).status, 0, command);
  }

  config('{ agents: { limits: true } }');
  assert.equal(ask('git push').status, 0, 'only the guard stops a command');
});

test('an install adds the guard beside the settings of Claude Code, and takes it out', () => {
  const FILE = '.claude/settings.local.json';
  const guards = () => read(FILE).split('guard.js').length - 1;
  config('{ agents: { guard: true } }');
  solo('install');
  solo('install');
  assert.deepEqual(JSON.parse(read(FILE)).hooks.PreToolUse, [
    {
      matcher: 'Bash',
      hooks: [
        { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/node_modules/@tedem/solo/bin/guard.js'] },
      ],
    },
  ]);
  assert.doesNotMatch(git('status', '--short', '-uall').output, /claude/);
  assert.match(read('AGENTS.md'), /ask the person to run the command/);

  config('{ agents: true }');
  solo('install');
  assert.ok(!existsSync(join(dir, FILE)), 'nothing else was in it');

  const mine = {
    permissions: { allow: ['Bash(ls)'] },
    hooks: { Stop: [], PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'mine' }] }] },
  };
  write(FILE, JSON.stringify(mine));
  config('{ agents: { guard: true } }');
  solo('install');
  assert.equal(guards(), 1);
  config('{}');
  solo('install');
  assert.deepEqual(JSON.parse(read(FILE)), mine);

  write(FILE, '{ nope');
  config('{ agents: { guard: true } }');
  assert.match(solo('agents').output, /not valid JSON, left as it is/);
  assert.equal(read(FILE), '{ nope');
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

test('whitespace: spaces, line ends, and the last newline', () => {
  config('{ whitespace: true }');
  git('config', 'core.autocrlf', 'false');
  write('a.js', 'one \ntwo\t\nthree\n');
  write('b.js', 'one\r\ntwo\r\n');
  write('c.js', 'one\ntwo');
  write('d.md', 'a break  \nhere\n');
  write('e.js', 'one\n');
  git('add', '-A');
  const { output } = solo('pre-commit');
  assert.match(output, /3 problems/);
  assert.match(output, /spaces at the end of a line in a\.js:1 and 1 more/);
  assert.match(output, /Windows line ends \(CRLF\) in b\.js:1 and 1 more/);
  assert.match(output, /no newline at the end in c\.js:2/);
  config(
    `{ whitespace: { trailing: false, finalNewline: false, eol: 'crlf', ignore: ['*.md', '*.json', '.*', 'solo*'] } }`,
  );
  assert.match(solo('pre-commit').output, /3 problems/, 'a, c and e');
  config(`{ whitespace: { eol: 'cr' } }`);
  assert.match(solo('pre-commit').output, /whitespace\.eol is cr/);
});

test('names that differ only in capitals are found, in folders too', () => {
  config('{ fileNames: true }');
  // Put in the index by hand: On macOS one file would take the place of the other.
  const blob = run('git', ['hash-object', '-w', '--stdin'], 'x').output.trim();
  const add = (/** @type {string} */ path) => git('update-index', '--add', '--cacheinfo', `100644,${blob},${path}`);
  add('src/Button.js');
  assert.equal(solo('pre-commit').status, 0);
  add('src/button.js');
  add('Src/other.js');
  const { output } = solo('pre-commit');
  assert.match(output, /1 problem\n/);
  assert.match(output, /Src and src differ only in capitals/);
  git('update-index', '--force-remove', 'Src/other.js');
  assert.match(solo('pre-commit').output, /src\/Button\.js and src\/button\.js differ/);
});

test('a task names its issue', () => {
  write('a.js', '// TODO: later\n// TODO: #12 later\n/* FIXME ABC-3 */\nconst TODO = 1;\n# FIXME now\n');
  write('a.md', '- TODO\n');
  git('add', '-A');
  config('{ todos: true }');
  const { output } = solo('pre-commit');
  assert.match(output, /2 problems/);
  assert.match(output, /TODO without an issue in a\.js:1/);
  assert.match(output, /FIXME without an issue in a\.js:5/);
  config(`{ todos: { pattern: /LATER/i, issue: /nothing/ } }`);
  assert.match(solo('pre-commit').output, /later without an issue in a\.js:1/);
});

test('the author has an address of their own', () => {
  config('{ author: true }');
  assert.equal(solo('pre-commit').status, 0);
  git('config', 'user.email', 'me@My-Mac.local');
  assert.match(solo('pre-commit').output, /"me@My-Mac\.local"[\s\S]*git config user\.email/);
  config(`{ author: { emails: ['*@work.example'] } }`);
  assert.equal(solo('pre-commit').status, 1);
  git('config', 'user.email', 'Me@Work.example');
  assert.equal(solo('pre-commit').status, 0);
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

test('texts: What is always a mistake stops a commit, without a setting', () => {
  begin();
  write('.git/info/exclude', 'node_modules\n');
  write('a.md', 'All is well.\n');
  git('add', '.');
  assert.match(solo('pre-commit').output, /✓ Texts +1 file\n/);
  git('commit', '-q', '-m', 'docs: add page');

  // Only what the commit adds counts, as it is staged.
  write('a.md', 'All is well.\n\nOpen the\nthe page.\n');
  git('add', '.');
  write('a.md', 'All is well.\n');
  write('b.md', 'Not staged: the the.\n');
  const stopped = solo('pre-commit');
  assert.equal(stopped.status, 1);
  assert.match(
    stopped.output,
    /✕ Texts +1 problem\n\n {4}✕ write "the", not "the the" in a\.md:3 text: repeatedWords\n/,
  );
  git('commit', '-q', '--no-verify', '-m', 'docs: add more');

  write('a.md', 'All is well.\n\nOpen the\nthe page.\n\nMore.\n');
  git('add', 'a.md');
  assert.equal(solo('pre-commit').status, 0, 'what was there is left alone');

  config('{ text: false }');
  write('a.md', 'the the\n');
  git('add', 'a.md');
  const off = solo('pre-commit');
  assert.equal(off.status, 0);
  assert.doesNotMatch(off.output, /Texts/);
  assert.match(solo('text').output, /! Texts +off in solo\.config\.js/);

  git('rm', '-q', '--cached', 'a.md');
  rmSync(join(dir, 'solo.config.js'));
  write('a.js', '// the the\n');
  git('add', 'a.js');
  assert.doesNotMatch(solo('pre-commit').output, /Texts/, 'nothing is said without a text');
});

test('texts: The basic checks find mistakes, and leave alone what may be right', () => {
  const wrong = {
    'Go to the the page.': 'repeatedWords',
    'This is a a page.': 'repeatedWords',
    'Take\u200B this.': 'invisible',
    'Take\uFEFF this.': 'invisible',
    'Red\u001B[31m text.': 'control',
    'A caf\uFFFD opens.': 'broken',
  };

  for (const [text, name] of Object.entries(wrong)) {
    write('a.md', `${text}\n`);
    const found = solo('text', 'a.md');
    assert.equal(found.status, 1, text);
    assert.match(found.output, new RegExp(`1 problem\\n[^]*a\\.md:1\\s+text: ${name}\\n`), text);
  }

  const right = [
    'He had had enough, and that that is so is what it is. Bye bye.',
    'A family: 👨‍👩‍👧. A flag: 🏳️‍🌈. Persian: می‌خواهم.',
    'ภาษา\u200Bไทย',
    'The The is a band. Plan A a day later. Say "the the" and `the the`.',
    '```\nthe the\u200B\n```',
    '> the the',
    'A form feed\fand a tab\tare fine.',
    'Twice, on purpose: the the <!-- solo-allow -->',
    '<!-- textlint-disable -->\n\nthe the\n\n<!-- textlint-enable -->',
  ];

  for (const text of right) {
    write('a.md', `${text}\n`);
    const found = solo('text', 'a.md');
    assert.equal(found.status, 0, `${text}\n${found.output}`);
  }

  write('a.md', '\uFEFFAll is well.\n');
  assert.equal(solo('text', 'a.md').status, 0, 'the mark at the start of a file');

  // Words are doubled correctly in other languages.
  write('README.tr.md', 'Yavaş yavaş, tek tek. the the\n');
  write('page.md', 'Der Zug fährt an an der Tür, und das ist nicht gut.\n');
  write('LICENSE.txt', 'the the\n');
  assert.equal(solo('text').status, 0);
  config('{ text: { english: true } }');
  assert.match(solo('text').output, /3 problems|2 problems/);
});

test('texts: Checks can be turned off, changed, and added, and files chosen', () => {
  write('a.md', 'Go to the the acme page.\n');
  write('b.mdx', 'Go to the the page.\n');
  const [, ...paths] = ['', 'a.md', 'b.mdx'];
  config(`{ text: { checks: { repeatedWords: false } } }`);
  assert.equal(solo('text', ...paths).status, 0);

  config(`{ text: { checks: { repeatedWords: 'warn' } } }`);
  const warned = solo('text', ...paths);
  assert.equal(warned.status, 0);
  assert.match(warned.output, /! Texts +1 warning\n/);

  config(`{ text: { files: ['*.mdx'] } }`);
  assert.match(solo('text', ...paths).output, /in b\.mdx:1/);
  assert.doesNotMatch(solo('text', ...paths).output, /a\.md:/);

  config(`{ text: { ignore: ['a.*'] } }`);
  assert.equal(solo('text', ...paths).status, 0);

  config(`{ text: { checks: {
    repeatedWords: { ignore: ['the the acme'] },
    acme: { pattern: /\\bacme\\b/, message: 'the company is "ACME",', replace: 'ACME' },
    page: { pattern: /page/, message: 'say "screen"', level: 'warn' },
  } } }`);
  const own = solo('text', 'a.md');
  assert.match(own.output, /write "ACME", not "acme" in a\.md:1 text: acme/);
  assert.match(own.output, /! say "screen" in a\.md:1 text: page/);
  assert.equal(solo('text', '--fix', 'a.md').status, 0);
  assert.equal(read('a.md'), 'Go to the ACME page.\n');

  config(`{ text: { checks: { repeated: false } } }`);
  assert.match(solo('text').output, /text\.checks has no check repeated \(known: repeatedWords, /);
  config(`{ text: { style: 'house' } }`);
  assert.match(solo('text').output, /text\.style is house, not one of: basic, strict/);
  assert.match(solo('text', '--all').output, /takes --fix and names of files/);
});

test('texts: `--fix` keeps the line ends and the first mark of a file, and works in `staged`', () => {
  write('a.md', '\uFEFFOpen the\r\nthe page,\r\nand and go.\r\n');
  assert.equal(solo('text', '--fix').status, 0);
  assert.equal(read('a.md'), '\uFEFFOpen the page,\r\nand go.\r\n');

  begin();
  write('.git/info/exclude', 'node_modules\n');
  config(`{ staged: { '*.md': 'node ${JSON.stringify(BIN).slice(1, -1)} text --fix' } }`);
  write('a.md', 'Open the the page.\n');
  git('add', '.');
  const passed = solo('pre-commit');
  assert.equal(passed.status, 0, passed.output);
  assert.equal(git('show', ':a.md').output, 'Open the page.\n');
});

test('texts: A project with its own config for textlint has its choice', () => {
  begin();
  write('.git/info/exclude', 'node_modules\n');
  write('a.md', 'Open the the foo page.\n');
  write('.textlintrc.json', '{ "rules": { "no-foo": true } }\n');
  git('add', '.');
  const off = solo('pre-commit');
  assert.equal(off.status, 0);
  assert.doesNotMatch(off.output, /Texts/, 'it runs textlint by itself');

  config('{ text: true }');
  const missing = solo('pre-commit');
  assert.equal(missing.status, 1);
  assert.match(
    missing.output,
    /names rules that aren't installed\. Install them:\n +npm install --save-dev textlint-rule-no-foo\n/,
  );

  mkdirSync(join(dir, 'node_modules/textlint-rule-no-foo'));
  write(
    'node_modules/textlint-rule-no-foo/index.js',
    `module.exports = ({ Syntax, RuleError, report, getSource }) => ({
      [Syntax.Str](node) {
        if (getSource(node).includes('foo')) report(node, new RuleError('no foo here'));
      },
    });\n`,
  );
  const ruled = solo('pre-commit');
  assert.equal(ruled.status, 1);
  assert.match(ruled.output, /1 problem\n\n {4}✕ no foo here in a\.md:1 text: no-foo\n/, 'and only that');

  config(`{ text: { style: 'basic' } }`);
  assert.match(solo('pre-commit').output, /2 problems/, 'both, when asked for');
  config('{ text: { textlintrc: false } }');
  assert.match(solo('pre-commit').output, /1 problem\n[^]*repeatedWords/);

  config('{ text: true }');
  write('.textlintignore', '# not this\na.md\n');
  assert.equal(solo('pre-commit').status, 0);
});

test('texts: The house style is there when it is chosen', () => {
  const wrong = {
    'We do not know.': "don't",
    'It opens at 3 p.m. today.': '3:00 PM',
    'It opens 10-11 AM today.': '10:00 AM to 11:00 AM',
    'It starts at 12:00 PM today.': 'noon',
    'On 23 Dec 2026 it opened.': 'December 23, 2026',
    'On Dec 23 it opened.': 'December',
    'In Sept 2026 it opened.': 'September',
    'On December 23, 2026 it opened.': 'December 23, 2026,',
    "The 1990's are over.": '1990s',
    'The 3rd one.': 'third',
    'It has 3,000,000 users.': '3 million',
    'It takes 25 percent.': '25%',
    'The U.S. market.': 'US',
    'A file, e.g. this.': 'for example',
    'The branch, i.e. this.': 'that is,',
    'That is okay.': 'OK',
    "You should've gone.": 'should have',
    'One—two.': 'One — two.',
    'Pages 10–20.': '10-20',
    'Loading…': '...',
    'The colour is red.': 'color',
  };
  config(`{ text: { style: 'strict' } }`);

  for (const [text, right] of Object.entries(wrong)) {
    write('a.md', `${text}\n`);
    const found = solo('text', 'a.md');
    assert.equal(found.status, 1, text);
    assert.ok(found.output.replace(/\s+/g, ' ').includes(`"${right}"`), `${text}\n${found.output}`);
  }

  // The examples of the guide, and what is exact.
  write(
    'a.md',
    `Note: The server restarts. It needs two things: a key and a name. It has code, tables, and pictures.
The page loads fast, and the menu works on phones. He called it "done." He said, "Click 'Send' first."
The page says "No results". The site — and its admin — is live. 10-20. Loading... James's.

Zero errors, nine pages, 12 pages, five minutes, 30 days, 5 ms, 3 of 12 files. Twelve files changed.
First, ninth, 10th, 21st. 25%, 5 MB, 5 years old, $5, 1.4.0, step 3, 3 million, 3.14, 1,000.
December 23, 2026. On December 23, 2026, we released it. 3:00 PM, 3:30 PM, 10:00 AM to 2:00 PM.
The job runs at midnight. 21st century, 1990s, '90s. US, APIs. You MUST NOT push. The check is OK.

"We do not", \`e.g.\`, *okay*, [2.7](https://example.com/colour), https://example.com/colour

> We do not know.
`,
  );
  const right = solo('text', 'a.md');
  assert.equal(right.status, 0, right.output);
  assert.match(right.output, /✓ Texts +1 file\n/);

  write('a.md', 'It has code, tables and pictures.\nIt has 3 errors.\n');
  const guessed = solo('text', 'a.md');
  assert.equal(guessed.status, 0);
  assert.match(guessed.output, /! Texts +2 warnings\n/);

  write('README.tr.md', 'Bu 3 dosya, okay ve e.g. budur.\n');
  assert.equal(solo('text', 'README.tr.md').status, 0, 'not for Turkish');
  config(`{ text: { style: 'strict', checks: { ok: false, contractions: 'warn' } } }`);
  write('a.md', 'That is okay. We do not know.\n');
  assert.match(solo('text', 'a.md').output, /1 warning\n/);
});

test('texts: The house style has the rules of the preset, by names of their own', () => {
  config(`{ text: { style: 'strict' } }`);
  /** @type {[string, string, 'stops' | 'warns'][]} */
  const wrong = [
    ['It doesn’t work.', 'quotes', 'stops'],
    ['It runs on Github.', 'namesSpelledByMakers', 'stops'],
    ['It has 12000 users.', 'thousands', 'stops'],
    ['It takes 3,14 MB.', 'decimals', 'stops'],
    ["The API's are ready.", 'plurals', 'stops'],
    ['Note: the server restarts.', 'capitalAfterColon', 'warns'],
    ['The page loads fast and the menu works on phones.', 'joinedSentences', 'warns'],
    ["Click 'Send' now.", 'quotationMarks', 'warns'],
    ["It is James' file.", 'possessives', 'warns'],
    ['- The server restarts', 'listItemPeriods', 'warns'],
    ['# Getting Started', 'headingCapitals', 'warns'],
    ['12 files are changed.', 'figureAtStart', 'warns'],
  ];

  for (const [text, name, level] of wrong) {
    write('a.md', `${text}\n`);
    const { status, output } = solo('text', 'a.md');
    assert.equal(status, level === 'stops' ? 1 : 0, `${text}\n${output}`);
    assert.match(output, new RegExp(`a\\.md:1\\s+text: ${name}\\n`), text);
  }

  write('a.md', 'It runs on Github, and it doesn’t stop.\n');
  const { output } = solo('text', 'a.md');
  assert.match(output, /write "GitHub", not "Github" in a\.md:1 text: namesSpelledByMakers\n +Names keep their/);
  assert.match(output, /write ' \(U\+0027\), not ’ in a\.md:1 text: quotes\n +doesn’t\n/);
  assert.equal(solo('text', '--fix', 'a.md').status, 0);
  assert.equal(read('a.md'), "It runs on GitHub, and it doesn't stop.\n");

  // One problem, and not one for each part that knows of it.
  write('a.md', 'It opens 10-11 AM today.\n');
  assert.match(solo('text', 'a.md').output, /1 problem\n/);
  config(`{ text: { style: 'strict', checks: { minutes: false } } }`);
  write('a.md', 'It opens at 3 PM today.\n');
  assert.equal(solo('text', 'a.md').status, 0, 'the other parts know that one is off');

  config(`{ text: { checks: { quotes: 'warn', ok: { ignore: ['Okay Studio'] } } } }`);
  write('a.md', 'It’s Okay Studio. It does not work.\n');
  assert.match(solo('text', 'a.md').output, /! Texts +1 warning\n/, 'added to the basic checks');
  write('a.md', 'It is okay.\n');
  assert.equal(solo('text', 'a.md').status, 1);
});

test('texts: The house style reads other languages too', () => {
  config(`{ text: { style: 'strict' } }`);
  write('README.tr.md', 'Adları, sayıları, ve tarihleri okur.\nSunucu İstanbul’da.\n');
  const turkish = solo('text', 'README.tr.md');
  assert.equal(turkish.status, 1);
  assert.match(turkish.output, /2 problems[^]*:1\s+text: turkishComma[^]*:2\s+text: quotes/);

  write('README.de.md', 'Der „Server“ ist nicht da, okay, e.g. 3 p.m.\n');
  const german = solo('text', 'README.de.md');
  assert.match(german.output, /2 problems/);
  assert.doesNotMatch(german.output, /text: (?!quotes)/);

  // What the config says of a language counts.
  write('a.md', 'It does not work.\n');
  config(`{ text: { style: 'strict', english: false } }`);
  assert.equal(solo('text', 'a.md').status, 0);
  config(`{ text: { style: 'strict', english: ['*.de.md'] } }`);
  assert.equal(solo('text', 'a.md').status, 0);
  assert.match(solo('text', 'README.de.md').output, /text: ok/);
});

test('check looks at the texts of the commits, as they are in the end', () => {
  begin();
  write('.git/info/exclude', 'node_modules\n');
  const first = git('rev-parse', 'HEAD').output.trim();
  config('{ commitMessage: false }');
  write('a.md', 'the the\n');
  git('add', '.');
  git('commit', '-q', '--no-verify', '-m', 'x');
  const found = solo('check', '--from', first);
  assert.equal(found.status, 1);
  assert.match(found.output, /✕ Texts[^]*a\.md:1/);
  assert.equal(solo('check').status, 1, 'the first push too');
  write('a.md', 'the\n');
  git('commit', '-q', '-a', '--no-verify', '-m', 'y');
  assert.equal(solo('check', '--from', first).status, 0);
});

test('init proposes the config for textlint a project has', () => {
  assert.equal(solo('init').status, 0);
  assert.match(read('solo.config.js'), /\/\/ text: \{ style: 'strict' \}/);
  rmSync(join(dir, 'solo.config.js'));
  write('.textlintrc', '{}\n');
  assert.equal(solo('init').status, 0);
  assert.match(read('solo.config.js'), /\/\/ text: true, .*\.textlintrc\n/);
});

test("a hook of the project takes the place of Solo's, and others are added", () => {
  config('{}');
  solo('init');
  assert.equal(git('commit', '-q', '--allow-empty', '-m', 'Added').status, 1, 'without a file');
  write('.solo/commit-msg', 'echo mine: $(cat "$1")\n');
  write('.solo/post-commit', 'echo after\n');
  const { status, output } = git('commit', '-q', '--allow-empty', '-m', 'Added');
  assert.equal(status, 0);
  assert.match(output, /mine: Added/);
  assert.match(output, /after/);
});

test('an install writes the files for agents, and Git leaves them out', () => {
  const exclude = () => read('.git/info/exclude');
  write('CONTRIBUTING.md', 'Rules\n');
  config('{}');
  solo('install');
  assert.ok(!existsSync(join(dir, 'AGENTS.md')), 'only when asked for');

  config('{ agents: true }');
  write('.git/info/exclude', 'mine');
  solo('install');
  solo('install');
  assert.match(read('AGENTS.md'), /Read `CONTRIBUTING\.md` first/);
  assert.equal(exclude(), 'mine\n# solo agents:start\n/AGENTS.md\n/CLAUDE.md\n/GEMINI.md\n# solo agents:end\n');
  assert.doesNotMatch(git('status', '--short').output, /AGENTS|CLAUDE|GEMINI/);

  config('{ agents: { commit: true } }');
  solo('install');
  assert.equal(exclude(), 'mine\n');
  assert.match(git('status', '--short').output, /AGENTS/);

  // One that is in the repository is the project's: An install doesn't change it.
  write('AGENTS.md', 'Ours\n');
  git('add', 'AGENTS.md');
  config('{ agents: true }');
  solo('install');
  assert.equal(read('AGENTS.md'), 'Ours\n');
  assert.doesNotMatch(exclude(), /AGENTS/);

  config('{ nope: 1 }');
  const broken = solo('install');
  assert.equal(broken.status, 0, 'an install goes on');
  assert.match(broken.output, /not written: .*nope/);
});

test('a CommonJS project has its config in an .mjs file', () => {
  write('package.json', '{ "type": "commonjs" }\n');
  assert.match(solo('init').output, /✓ solo\.config\.mjs  added, /);
  assert.ok(existsSync(join(dir, 'AGENTS.md')), 'the config is read');
  assert.equal(git('commit', '-q', '--allow-empty', '-m', 'Added').status, 1);
  assert.match(solo('init').output, /solo\.config\.mjs  already there/);
  write('solo.config.js', read('solo.config.mjs'));
  assert.match(solo('pre-commit').output, /Rename it to\s+solo\.config\.mjs/);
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

test('a progress bar and the last line of Composer are left out of what a command printed', () => {
  write(
    'check.js',
    `process.stdout.write([
  ' 0/2 [--]   0%\\x1b[1G\\x1b[2K 2/2 [==] 100%',
  ' 5%\\r 100%\\rError: \\x1b[31mred\\x1b[0m words   ',
  '\\x1b[?25l 90% of lines covered\\r',
  '',
  'Script x handling the types:check event returned with error code 1',
].join('\\n'));
process.exitCode = 1;
`,
  );
  config(`{ prePush: 'node check.js' }`);
  const { status, output } = solo('pre-push');
  assert.equal(status, 1);
  assert.ok(
    output.endsWith('\n\n    │ Error: \x1b[31mred\x1b[0m words\n    │  90% of lines covered\n\n'),
    JSON.stringify(output),
  );

  write(
    'check.js',
    `console.log('Script x handling the test event returned with error code 2'); process.exitCode = 2;\n`,
  );
  assert.match(solo('pre-push').output, /│ It ended with code 2 and printed nothing\./);
});

test('what PHPStan and TypeScript find is listed, and shown as it is when not all of it is understood', () => {
  const phpstan = (/** @type {number} */ total) => ` 0/1 [-]   0%\x1b[1G\x1b[2K 1/1 [=] 100%

 ------ ----------------------------
  Line   app/Page.php
 ------ ----------------------------
  93     Method
         App\\AVeryLongNameOfAClassTh
         at::stats() should return
         int.
         🪪  return.type
         💡  Cast it to an
         int.
  101    Second one.
 ------ ----------------------------

 [ERROR] Found ${total} errors
`;
  const show = (/** @type {string} */ text, env = '') => {
    write('out.txt', text);
    write(
      'check.js',
      `import { readFileSync } from 'node:fs'; process.stdout.write(readFileSync('out.txt')); process.exitCode = 1;\n`,
    );
    config(`{ commitMessage: false, prePush: 'node check.js'${env} }`);
    return solo('pre-push').output;
  };

  const listed = show(`Warning: old PHP\n${phpstan(2)}`);
  assert.match(listed, /✕ node check\.js {2}2 problems, /);
  assert.ok(
    listed.endsWith(`
    ✕ app/Page.php:93
      Method App\\AVeryLongNameOfAClassThat::stats() should return int.
      return.type
      Cast it to an int.
    ✕ app/Page.php:101
      Second one.

    │ Warning: old PHP

`),
    listed,
  );
  assert.match(show(phpstan(3)), /│ {3}Line {3}app\/Page\.php/, 'one is missing');
  assert.match(show(phpstan(2), `, output: 'all'`), /│ {3}Line {3}app\/Page\.php/, 'all of it is asked for');

  const short = `src/a.ts(2,14): error TS2322: Type 'A' is not 'B'.\n  Types of 'x' differ.\nsrc/b.ts(1,1): error TS1005: ';' expected.\n`;
  const long = `\x1b[96msrc/a.ts\x1b[0m:2:14 - \x1b[91merror\x1b[0m TS2322: Type 'A' is not 'B'.
  Types of 'x' differ.

2 export const a = b;
               ~

src/b.ts:1:1 - error TS1005: ';' expected.

1 let
  ~~~


Found 2 errors in 2 files.

Errors  Files
     1  src/a.ts:2
     1  src/b.ts:1
`;

  for (const text of [short, long]) {
    const output = show(text);
    assert.ok(
      output.endsWith(`
    ✕ src/a.ts:2:14
      Type 'A' is not 'B'. TS2322
      Types of 'x' differ.
    ✕ src/b.ts:1:1
      ';' expected. TS1005

`),
      output,
    );
  }

  write('out.txt', short);
  config(`{ commitMessage: false, staged: { '*.ts': () => 'node check.js' } }`);
  solo('init');
  write('a.ts', '');
  git('add', '-A');
  assert.match(git('commit', '-m', 'x').output, /✕ Staged files.*\n\n {4}✕ src\/a\.ts:2:14\n/);
});

test('failed tests of Vitest and Pest are listed with what was expected', () => {
  const show = (/** @type {string} */ text) => {
    write('out.txt', text);
    write(
      'check.js',
      `import { readFileSync } from 'node:fs'; process.stdout.write(readFileSync('out.txt')); process.exitCode = 1;\n`,
    );
    config(`{ prePush: 'node check.js' }`);
    return solo('pre-push').output;
  };
  const rule = '⎯'.repeat(20);
  const vitest = `
 RUN  v5.1.1 /x

 ❯ src/a.test.ts (3 tests | 2 failed) 4ms
     × adds up 3ms
     ✓ passes 0ms

⎯⎯⎯ Failed Suites 1 ⎯⎯⎯

 FAIL  src/b.test.ts [ src/b.test.ts ]
Error: Cannot find module './nope'
 ❯ run node_modules/vite/run.js:546:14
 ❯ src/b.test.ts:1:1
      1| import "./nope";
       | ^

${rule}[1/3]⎯

⎯⎯⎯ Failed Tests 2 ⎯⎯⎯

 FAIL  src/a.test.ts > lines > adds up
AssertionError: expected 2 to be 3

- Expected
+ Received

- 3
+ 2

 ❯ src/a.test.ts:4:39
      4|   it('adds up', () => { expect(1 + 1).toBe(3); });
       |                                       ^

${rule}[2/3]⎯

 FAIL  src/a.test.ts > throws
TypeError: no total
 ❯ total src/total.ts:2:38
 ❯ src/a.test.ts:6:24

${rule}[3/3]⎯

 Test Files  2 failed (2)
      Tests  2 failed | 1 passed (3)
`;
  const listed = show(vitest);
  assert.match(listed, /✕ node check\.js {2}3 failed tests, /);
  assert.ok(
    listed.endsWith(`
    ✕ src/b.test.ts:1:1
      Error: Cannot find module './nope'
    ✕ src/a.test.ts:4:39
      lines > adds up
      expected 2 to be 3
      - expected  + received
      - 3
      + 2
    ✕ src/total.ts:2:38
      throws
      TypeError: no total
      from src/a.test.ts:6:24

`),
    listed,
  );
  assert.match(show(vitest.replace('Tests 2 ⎯', 'Tests 3 ⎯')), /│ {2}FAIL {2}src\/b/, 'one is missing');
  assert.match(show(vitest.replace('Failed Suites', 'Unhandled Errors')), /│ {2}FAIL {2}src\/b/);

  const line = `  ${'─'.repeat(40)}  `;
  const pest = `
  ⨯.⨯
${line}
   FAILED  Tests\\Unit\\LinesTest > it keeps it
  Failed asserting that two arrays are identical.
       'a' => 1,
  -    'b' => 3,
  +    'b' => 2,

  at tests/Unit/LinesTest.php:11
      10▕     it('keeps it', function () {
  ➜   11▕         expect($a)->toBe($b);

  1   tests/Unit/LinesTest.php:11

${line}
   FAILED  Tests\\Unit\\LinesTest > it throws          RuntimeException
  no total for 4

  at vendor/x/Total.php:3
  ➜   3▕ throw

      +2 vendor frames
  3   app/Total.php:3
  4   tests/Unit/LinesTest.php:15


  Tests:    2 failed, 1 passed (3 assertions)
  Duration: 0.10s
`;
  const pestListed = show(pest);
  assert.match(pestListed, /✕ node check\.js {2}2 failed tests, /);
  assert.ok(
    pestListed.endsWith(`
    ✕ tests/Unit/LinesTest.php:11
      it keeps it
      Failed asserting that two arrays are identical.
      - expected  + received
           'a' => 1,
      -    'b' => 3,
      +    'b' => 2,
    ✕ app/Total.php:3
      it throws
      RuntimeException: no total for 4
      from tests/Unit/LinesTest.php:15

`),
    pestListed,
  );
  assert.match(show(pest.replace('2 failed', '3 failed')), /│ {4}FAILED {2}Tests/, 'one is missing');
});

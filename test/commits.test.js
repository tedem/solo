// What is checked in a commit besides its message and its texts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  BIN,
  MAKES_REPOSITORY,
  TOKEN,
  begin,
  config,
  dir,
  env,
  files,
  git,
  read,
  run,
  solo,
  write,
} from './repository.js';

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
  assert.match(solo('pre-commit').output, /fileSize is "big", not true, false, a size such as "5 MB"/);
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

test('console.log is no leftover in a script', () => {
  config('{ debug: true }');
  mkdirSync(join(dir, 'bin'));
  write('bin/a.js', "console.log('x');\n");
  write('a.mjs', "console.log('x');\ndebugger;\n");
  git('add', '-A');
  assert.match(solo('pre-commit').output, /1 problem\n[\s\S]*debugger left in a\.mjs:2/);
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
  assert.match(solo('pre-commit').output, /whitespace\.eol is "cr", not "lf", "crlf", or false/);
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

test('added lines are read the same with any config of Git', () => {
  config('{ secrets: { ignore: ["*.md", "a\\tb.txt"] }, whitespace: true }');
  const lines = Array.from({ length: 12 }, (_, index) => `${index}\n`);
  write('a.md', lines.join(''));
  git('add', '-A');
  git('commit', '-q', '--no-verify', '-m', 'x');
  write('a.md', ['x\n', ...lines.slice(1, 6), 'y\n', ...lines.slice(7)].join(''));
  write('b.js', `one\ntwo\n${TOKEN}\n`);
  git('add', '-A');
  git('config', 'diff.interHunkContext', '10');
  env.GIT_DIFF_OPTS = '--unified=3';
  const { output } = solo('pre-commit');
  delete env.GIT_DIFF_OPTS;
  assert.match(output, /1 problem\n[\s\S]*GitHub token in b\.js:3/);
  git('rm', '-q', '--cached', 'b.js');

  // Put in the index by hand: Windows has no such name, and not everyone there may make a link.
  const blob = (/** @type {string} */ text) => run('git', ['hash-object', '-w', '--stdin'], text).output.trim();
  git('update-index', '--add', '--cacheinfo', `100644,${blob(`${TOKEN}\n`)},a\tb.txt`);
  git('update-index', '--add', '--cacheinfo', `120000,${blob('a.md')},link`);
  const { status, output: passes } = solo('pre-commit');
  assert.equal(status, 0, passes);
});

test('secrets: What stands for an example, or says where a key is, is none', () => {
  config('{ secrets: true }');
  const random = ['Kx9vQ2', 'mLp7Rt'].join('');
  const key = (/** @type {string} */ end) => `AKIA${'IOSFODNN7'}${end}`;
  write(
    'a.txt',
    `${key('EXAMPLE')}\nhttps://foo:${random}@db.example.com/x\nprivate_key: "/etc/ssl/k8s/v2/a1b2c3d4.pem"\n`,
  );
  git('add', '-A');
  const { status, output } = solo('pre-commit');
  assert.equal(status, 0, output);
  write(
    'a.txt',
    `${key('ABCDEFG')}\nhttps://foo:${random}@example.acme.com/x\npassword: "/${random}/${random}"\npostgres://app:${random}@test:5432/db\nmongodb://app:${random}@example.com:1,db.acme.com/x\n`,
  );
  git('add', '-A');
  assert.match(solo('pre-commit').output, /5 problems/);
});

test('dependencies in another order need no new lock file, and one of two is enough', () => {
  config('{ lockfile: true }');
  const manifest = (/** @type {object} */ more) => {
    write('package.json', JSON.stringify({ type: 'module', ...more }));
    git('add', '-A');
  };
  write('package-lock.json', '{}\n');
  manifest({ dependencies: { b: '1', a: '1' }, peerDependencies: {} });
  git('commit', '-q', '--no-verify', '-m', 'x');
  manifest({ dependencies: { a: '1', b: '1' } });
  assert.equal(solo('pre-commit').status, 0);

  write('yarn.lock', 'a\n');
  manifest({ dependencies: { a: '1', b: '1' } });
  git('commit', '-q', '--no-verify', '-m', 'x');
  manifest({ dependencies: { a: '2', b: '1' }, packageManager: 'yarn@4.1.0' });
  assert.match(solo('pre-commit').output, /but yarn\.lock isn't in/);
  write('yarn.lock', 'b\n');
  git('add', '-A');
  assert.equal(solo('pre-commit').status, 0);
  write('yarn.lock', 'a\n');
  write('package-lock.json', '{ "a": 2 }\n');
  git('add', '-A');
  assert.equal(solo('pre-commit').status, 1, 'the other one is not that of the project');

  // Composer locks a hash that the order changes.
  write('composer.lock', '{}\n');
  write('composer.json', '{ "require": { "b/b": "1", "a/a": "1" } }\n');
  git('add', '-A');
  git('commit', '-q', '--no-verify', '-m', 'x');
  write('composer.json', '{ "require": { "a/a": "1", "b/b": "1" } }\n');
  git('add', '-A');
  assert.match(solo('pre-commit').output, /composer\.lock isn't in/);
});

test('a task is one only in a comment', () => {
  config('{ todos: true }');
  write(
    'a.js',
    'const a = "# TODO";\nfind("#TODO");\nconst b = \'/* FIXME */\';\n// see TODO.md\n// TODO.md has it\nopen(page#TODO);\n// as `"#TODO"`\n', // solo-allow
  );
  write('a.markdown', '# TODO\n');
  git('add', '-A');
  const { status, output } = solo('pre-commit');
  assert.equal(status, 0, output);
  write(
    'a.js',
    'f(\'x\');// TODO one\nlet x; /* TODO two */\n(* TODO three *)\n<!-- FIXME four -->\n// TODO.\nx = "a"# TODO six\nx = 1# FIXME seven\nSELECT 1-- TODO eight\n', // solo-allow
  );
  git('add', '-A');
  assert.match(solo('pre-commit').output, /8 problems/);
  write('a.js', `${'-'.repeat(200_000)}\n`);
  git('add', '-A');
  const start = performance.now();
  solo('pre-commit');
  assert.ok(performance.now() - start < 5000, 'a long line takes no long time');
});

test('staged commands in a linked worktree have their own repositories', () => {
  config("{ commitMessage: false, staged: { '*.txt': 'node make.mjs', '*.css': 'node end.mjs' } }");
  write('make.mjs', MAKES_REPOSITORY);
  write('end.mjs', "import { appendFileSync } from 'node:fs';\nappendFileSync(process.argv[2], 'end\\n');\n");
  solo('init');
  git('add', '-A');
  git('commit', '-q', '--no-verify', '-m', 'x');
  const tree = join(dir, 'node_modules/tree');
  git('worktree', 'add', '-q', '-b', 'feat/tree', tree);
  symlinkSync(join(dir, 'node_modules'), join(tree, 'node_modules'));
  const inTree = (/** @type {string[]} */ ...args) => run('git', ['-C', tree, ...args]);
  writeFileSync(join(tree, 'a.css'), 'a\n');
  writeFileSync(join(tree, 'b.txt'), 'b\n');
  inTree('add', 'a.css', 'b.txt');

  for (const args of [
    ['-m', 'one', 'a.css'],
    ['-m', 'two'],
  ]) {
    const { status, output } = inTree('commit', ...args);
    assert.equal(status, 0, output);
    assert.match(output, /✓ Staged files/);
  }

  assert.equal(inTree('log', '--format=%s').output, 'two\none\nx\n');
  assert.equal(inTree('show', 'HEAD~1:a.css').output, 'a\nend\n', 'what the command wrote is in the commit');
  assert.equal(inTree('show', '--format=', '--name-only').output, 'b.txt\n');
  assert.equal(inTree('status', '--porcelain').output, '');
  assert.equal(git('config', 'core.bare').output, 'false\n');
});

test('a file that Git shows as binary is read for secrets and conflicts too', () => {
  config('{ commitMessage: false, secrets: true, conflicts: true, whitespace: true }');
  begin();
  const utf16 = (/** @type {string} */ text) => Buffer.from(`\uFEFF${text}`, 'utf16le');
  /** @param {string | Buffer} content @param {string} [attributes] */
  const added = (content, attributes = '') => {
    write('.gitattributes', attributes);
    writeFileSync(join(dir, 'a.txt'), content);
    git('add', '-f', 'a.txt', '.gitattributes');
    return solo('pre-commit');
  };

  const named = `password = "${['k7Qz2Xv9', 'Lm4Rt8Wp'].join('')}"\n`;
  git('config', 'diff.count.textconv', 'wc -c <');

  for (const [content, attributes] of /** @type {[string | Buffer, string?][]} */ ([
    [`one\n${TOKEN}\n`, 'a.txt -diff\n'],
    [`one\n${TOKEN}\n`, 'a.txt binary\n'],
    [`one\n${TOKEN}\n`, 'a.txt diff=count\n'],
    [`\0\n${TOKEN}\n`],
    [utf16(`one\n${TOKEN}\n`)],
    [`\0\n${named}`],
  ])) {
    const { status, output } = added(content, attributes);
    assert.equal(status, 1, `${attributes}: ${output}`);
    assert.match(output, / in a\.txt:2 secrets/);
  }

  assert.match(added('one\n<<<<<<< HEAD\n', 'a.txt -diff\n').output, /conflict marker "<<<<<<<" left in a\.txt:2/);
  // Among other bytes, what only may be a secret is left alone.
  assert.equal(added(`\x01\x02\0\n${named}`).status, 0);
  assert.equal(added(`\0\none \n`).status, 0, 'only these two checks read it');
});

test('what the commands for staged files write is checked too', () => {
  config("{ commitMessage: false, secrets: true, staged: { '*.txt': 'node add.mjs' } }");
  write('add.mjs', `import { writeFileSync } from 'node:fs';\nwriteFileSync('a.txt', 'ghp_' + 'a1B2'.repeat(9));\n`);
  begin();
  write('a.txt', 'one\n');
  git('add', '-f', 'a.txt');
  const { status, output } = solo('pre-commit');
  assert.equal(status, 1);
  assert.match(output, /✓ Staged files [\s\S]*✕ Quick checks [\s\S]*GitHub token in a\.txt:1/);
});

test('the bytes of a program are no secret and no conflict by chance', () => {
  config('{ commitMessage: false, secrets: true, conflicts: true }');
  begin();
  const head = ['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' ');
  const added = (/** @type {string} */ text) => {
    writeFileSync(join(dir, 'a.bin'), `\x01\x02\0\n${text}`);
    git('add', '-f', 'a.bin');
    return solo('pre-commit');
  };

  assert.equal(added(`${head}\0no key\n`).status, 0);
  const { status, output } = added(`${head}\n${'aB3/'.repeat(16)}\n`);
  assert.equal(status, 1);
  assert.match(output, /private key in a\.bin:2 [\s\S]*secrets\.ignore/);
  assert.equal(added('<<<<<<<\n').status, 0);
  assert.equal(added('<<<<<<< HEAD\none\n>>>>>>> two\n').status, 1);
});

test('a file shown as binary is read whatever its name and the folder of Solo', () => {
  config('{ commitMessage: false, secrets: true }');
  begin();
  mkdirSync(join(dir, 'sub'));
  write('sub/solo.config.js', 'export default { commitMessage: false, secrets: true };\n');
  write('sub/a.bin', `\0\n${TOKEN}\n`);
  git('add', '-f', 'sub');
  git('config', 'diff.relative', 'true');
  const below = run(process.execPath, [
    '-e',
    `process.chdir('sub'); process.argv.push('solo', 'pre-commit'); import('${pathToFileURL(BIN).href}')`,
  ]);
  assert.match(below.output, /GitHub token in sub\/a\.bin:2/);
  git('rm', '-q', '-r', '-f', 'sub');

  // Not every file system takes such a name, but Git does.
  write('b.bin', `\0\n${TOKEN}\n`);
  const id = git('hash-object', '-w', 'b.bin').output.trim();
  const entry = Buffer.concat([Buffer.from(`100644 ${id}\tna`), Buffer.from([0xef]), Buffer.from('ve.bin\0')]);
  execFileSync('git', ['update-index', '-z', '--add', '--index-info'], { cwd: dir, env, input: entry });
  assert.match(solo('pre-commit').output, /GitHub token in na.+ve\.bin:2/);
});

test('tokens of more services are found by their form', () => {
  config('{ secrets: true }');
  // Put together here, so that this file holds none itself.
  const some = (/** @type {number} */ length) => 'a1B2c3D4'.repeat(20).slice(0, length);
  const hex = (/** @type {number} */ length) => '0a1b2c3d'.repeat(20).slice(0, length);
  const tokens = {
    'GitHub token': `ghs_1234567_${some(30)}.${some(40)}.${some(40)}`,
    'GitLab token': `glrt-${'aBcDeFgH'.repeat(3).slice(0, 20)}`,
    'PyPI token': `pypi-AgE${some(90)}`,
    'RubyGems key': `rubygems_${hex(48)}`,
    'OpenRouter key': `sk-or-v1-${hex(64)}`,
    'Hugging Face token': `hf_${'aBcDeFgH'.repeat(5).slice(0, 34)}`,
    'Slack token': `https://hooks.slack.com/services/T0A1B2C3/B0A1B2C3/${some(24)}`,
    'Stripe key': `whsec_${some(32)}`,
    'Cloudflare token': `cfut_${some(48)}`,
    'Azure DevOps token': `${some(52)}JQQJ99BAAC${'A'.repeat(13)}SAZDO${some(4)}`,
    'DigitalOcean token': `dop_v1_${hex(64)}`,
    'Heroku key': `HRKU-${some(36)}`,
    'Vercel token': `vcp_${some(24)}`,
    'Supabase key': `sb_secret_${some(30)}`,
    'Shopify token': `shpat_${hex(32)}`,
    'Notion token': `ntn_${some(43)}`,
    'Grafana token': `glsa_${some(32)}_${hex(8)}`,
    'Doppler token': `dp.st.dev.${some(43)}`,
    'Vault token': `hvs.${some(90)}`,
    'Terraform token': `${some(14)}.atlasv1.${some(67)}`,
    'age key': `AGE-SECRET-KEY-1${'QPZRY9X8'.repeat(8).slice(0, 58)}`,
  };
  write(
    'a.js',
    `${Object.values(tokens)
      .map((token) => `connect('${token}');`)
      .join('\n')}\n`,
  );
  // Filler beside a token makes it no example.
  const real = [
    `glpat-${some(20)}------`,
    `sk-ant-api03-${some(24)}______`,
    `xoxb-${'1234567890'.repeat(2)}-${some(24)}`,
    `APP_KEY        = "base64:${some(43)}="`,
    `glrt-${some(8)}-${some(11)}`,
  ];
  write('c.js', `${real.join('\n')}\n`);
  // Made to take long: Each place where a token may begin looked at all the rest.
  write('d.js', `${'-ghs_1_a'.repeat(40_000)}\n${'-glrt-'.repeat(40_000)}\n`);
  const examples = [
    'hvs.calculateTotalVoltageOfPhase2()',
    '"gldt-database-table-2024-01-01.csv"',
    '"whsec_localWebhookSigningSecret"',
    `glpat-${'-'.repeat(20)}`,
    `sk-ant-api03-${'one-'.repeat(6)}${'x'.repeat(8)}`,
    `xoxb-${'0'.repeat(12)}-${'0'.repeat(12)}-${'x'.repeat(24)}`,
    ['xoxb', '123456789012', '1234567890123', 'x'.repeat(24)].join('-'),
    ['xoxb', 'bot', 'token', 'x'.repeat(12)].join('-'),
    ['xapp', '1', 'A0123456789', '1234567890123', 'x'.repeat(16)].join('-'),
    `https://hooks.slack.com/services/T00000000/B00000000/${'X'.repeat(24)}`,
    `ntn_${'x'.repeat(46)}`,
    `dop_v1_${'0'.repeat(64)}`,
    'sb_secret_your-secret-key-goes-here',
    'ghs_vulnerability_alerts_enabled_for_repository',
    'glrt-render-target-texture-view',
    'vci_createVercelClientInstanceFromConfig',
    'hf_HubDownloadProgressCallbackHandlerV2',
    `pypi-${'publishing-a-package-'.repeat(5)}`,
    'whsec_yourSigningSecretGoesHere12',
    `AKIA${'A'.repeat(16)}`,
    `${'A'.repeat(76)}AZDO${'A'.repeat(4)}`,
  ];
  write('b.js', `${examples.join('\n')}\n`);
  git('add', '-A');
  const start = performance.now();
  const { output } = solo('pre-commit');
  assert.ok(performance.now() - start < 5000, 'long lines');
  const found = [...output.matchAll(/✕ (.+?) in\s+a\.js:\d+/g)].map(([, name]) => name);
  assert.deepEqual(found, Object.keys(tokens));
  assert.deepEqual(
    [...output.matchAll(/ in\s+c\.js:(\d+)/g)].map(([, line]) => Number(line)),
    real.map((_, index) => index + 1),
  );
  assert.doesNotMatch(output, /b\.js/, 'examples and names');
});

test('a password is found in more places, and what is public is none', () => {
  config('{ secrets: true }');
  const random = ['Kx9vQ2', 'mLp7Rt'].join('');
  const signs = ['kXv!Qm', '@LpTz&Rw'].join('');
  const lines = (/** @type {string[]} */ texts) => {
    write('a.txt', `${texts.join('\n')}\n`);
    git('add', 'a.txt');
    return [...solo('pre-commit').output.matchAll(/in\s+a\.txt:(\d+)/g)].map(([, line]) => Number(line));
  };
  const secret = [
    `DB_PASSWORD=${random} # production`,
    `DB_PASS=${random}`,
    `SECRET_KEY_BASE: ${random}`,
    `define('DB_PASSWORD', '${random}');`,
    `const token = process.env.TOKEN || '${random}';`,
    `const token = process.env['TOKEN'] ?? '${random}';`,
    `token = os.getenv("API_TOKEN", "${random}")`,
    `<db_password>${random}</db_password>`,
    `Server=db;User Id=app;Password=${random};Encrypt=True`,
    `const password: string | undefined = '${random}';`,
    `password: Optional[str] = "${random}"`,
    `const password = '${signs}';`,
    `password=${random}\r`,
    `FB_PAGE_TOKEN=${random}`,
    `api_key: ${['acme-prod', 'k3v9q7x2q9'].join('-')}`,
    `API_KEY=${['X7K2P9QA', '3B8D1F6Z'].join('_')}`,
  ];
  assert.deepEqual(
    lines(secret),
    secret.map((_, index) => index + 1),
  );
  assert.deepEqual(
    lines([
      `const apiKey = 'pk_live_${random}';`,
      `"password": "ENC[AES256_GCM,data:${random}]"`,
      `encryption_key = "arn:aws:kms:eu-west-1:1a2b3c4d5e:key/1a2b3c4d5e6f"`,
      'secret: my-app-k8s-tls-v2',
      'secret: my-app-tls-7d9f8b6c5d',
      '<assemblyIdentity name="System.Web.Mvc" publicKeyToken="31bf3856ad364e35" />',
      "password: '^[A-Za-z0-9!@#$%^&*]{8,64}$',",
      "password: '^(?=.*[a-z])(?=.*[0-9]).{8,}$',",
      `token = 'NPM_V2_E2E_TOKEN'`,
      'private_key: certs/v1a2b3/server.pem',
      `"nextPageToken": "${random}"`,
      `token = "2024-08-06T00:00:00Z"`,
      `bypass = '${random}'`,
      `password = '#first&second=third'`,
      'GET https://api.acme.io/x?access_token=ACCESS_TOKEN&openid=OPENID&lang=zh_CN',
      `secret: "My%20Secret%20Name"`,
      'token = Foo$Bar$Baz.INSTANCE',
      'Refresh token: fixed in commit: 9f8e7d6c5b4a',
      `case .token: return sha == "a1b2c3d4e5f6"`,
      `<password>{${random}}</password>`,
      `<password>ENC(${random})</password>`,
      'signing_key: 5DE3E0509C47EA3CF04A42D34AEE18F83AFDEB23',
      'a=1;password=this.$el1a2b3c4d.value,b=2',
    ]),
    [],
  );
});

test('a conflict that is half solved is found, and a heading is none', () => {
  config('{ conflicts: true }');
  const found = (/** @type {string} */ path, /** @type {string} */ text) => {
    write(path, text);
    git('add', path);
    const { output } = solo('pre-commit');
    git('rm', '-q', '-f', path);
    return [...output.matchAll(/marker "(.)\1{6}" left/g)].map(([, sign]) => sign).join('');
  };
  assert.equal(found('a.js', 'one();\n=======\ntwo();\n'), '=');
  assert.equal(found('a.js', '||||||| 1a2b3c4\none();\n'), '|');
  assert.equal(found('a.js', '<<<<<<< HEAD\none();\n=======\ntwo();\n>>>>>>> other\n'), '<>', 'the ends say it all');
  assert.equal(found('a.py', '"""\nExample\n=======\n"""\n'), '');
  assert.equal(found('a.py', '/*\nNode.js\n=======\n*/\n'), '');
  assert.equal(found('a.py', '/*\n=======\nInstall\n=======\n*/\n'), '');
  const headings = [
    '/* Example\n=======\n*/',
    '/*\nUsage:\n=======\n*/',
    'a = `\nfoo (x)\n=======\n`',
    '/*\n\u092A\u0930\u093F\u091A\u092F\n=======\n*/',
  ];
  headings.forEach((text) => assert.equal(found('a.js', text), '', text));
  assert.equal(found('a.py', `${'"'.repeat(3)}Example\n=======\n${'"'.repeat(3)}\n`), '');
  assert.equal(found('a.sh', 'cat <<EOF\nInstall\n=======\nEOF\n'), '');
  assert.equal(found('a.js', '/* One */\nfoo()\n=======\nbar()\n'), '=', 'below a comment');
  assert.equal(found('b.sh', "cat << 'EOF' > x\nInstall\n=======\nEOF\n"), '');
  assert.equal(found('a.js', "glob('src/**/*.js');\nfoo\n=======\nbar\n/* b */\n"), '=', 'a glob opens no comment');
  assert.equal(found('a.js', '/*\nb: 1\n*/\n{\n  },\n=======\n'), '=', 'below a closed one');
  assert.equal(
    found('a.c', '/**********/\n/* Setup  */\n/**********/\n#endif\n=======\nb();\n/* b */\n'),
    '=',
    'a box of stars',
  );
  assert.equal(found('b.js', 'a.replace(/`/g);\nfoo();\n=======\nb(`x`);\n'), '=', 'a sign in a pattern');
  assert.equal(found('c.js', '// The ` sign\nfoo();\n=======\nb(`x`);\n'), '=', 'a sign in a comment');
  const more = {
    'a.css': '/** Example\n=======\n*/',
    'a.test.js.snap': 'exports[`a 1`] = `\n"\nUsage:\n=======\n"\n`;',
    'a.php': 'echo sprintf(<<<TXT\nUsage:\n=======\nTXT, $a);',
    'a.lua': '--[[\nExample\n=======\n]]',
    'a.hs': '{-\nExample\n=======\n-}',
    'a.ps1': '<#\nExample\n=======\n#>',
    'a.ml': '(*\nExample\n=======\n*)',
    'a.cmake': '#[[.rst:\nFindFoo\n=======\n]]',
    'c.sh': 'cat <<eof\nInstall\n=======\neof',
  };
  Object.entries(more).forEach(([path, text]) => assert.equal(found(path, `${text}\n`), '', path));
  const texts = {
    'd.sh': '# It\'s a comment\necho "Install\n=======\nmore"',
    'e.sh': "echo 'Install\n=======\nmore'",
    'b.php': '<?php // It\'s\n$a = "Usage\n=======\n\\"more\\"";',
    'b.rb': 'a = "\nUsage\n=======\n"',
    'a.rs': 'let a: &\'a str = r#"\nUsage\n=======\n"#;',
    'b.rs': 'let a = \'"\';\nlet b = "\nUsage\n=======\n";',
    'b.cpp': 'auto a = R"x(\nUsage\n=======\n)x";',
    'a.cs': 'var a = @"\nUsage\n=======\n";',
    'b.cs': 'var a = """\nUsage\n=======\n""";',
    'd.cs': 'var a = @"\nsay ""one""\nUsage\n=======\n";',
    'l.sh': 'log "one" "Usage\n=======\n$a" "two"',
  };
  Object.entries(texts).forEach(([path, text]) => assert.equal(found(path, `${text}\n`), '', path));
  /** @type {Record<string, string>} */
  const code = {
    'f.sh': 'echo "one"\nrun\n=======\necho "two"',
    'g.sh': "# don't\nrun\n=======\n# can't",
    'c.php': '$a = "one";\nrun();\n=======\n$b = "two";',
    'c.rs': "fn a<'a>() {}\nrun();\n=======\nlet b = 'x';",
    'c.cs': 'var a = @"one";\nrun();\n=======\nvar b = "two";',
    // Signs that open nothing, each below a line as short as a heading.
    'h.sh': 'grep -q x <<<"one two"; then\na\nfi\n=======\necho "b"',
    'i.sh': 'read a b <<< "one two"\nfi\n=======\necho "b"',
    'j.sh': "tr -d '\\'\nfi\n=======\necho 'b'",
    'k.sh': "a=1;# don't\nfi\n=======\necho 'b'",
    'c.rb': 'log << "some text"\nend\n=======\nputs "b"',
    'd.rb': 's.sub(/"/, \'\')\nend\n=======\nputs "b"',
    'e.rb': "%w[don't]\nend\n=======\nputs 'b'",
    'a.blade.php': "<p>Don't</p>\n@else\n=======\n<p>Can't</p>",
    'b.blade.php': '<p class="a\n@else\n=======\nb"></p>',
    'd.php': "<?php a(); ?>\n<p>' one</p>\n<br>\n=======\n<p>' two</p>",
    // Above and below, the same signs in an argument or a pattern, which open no text.
    ...Object.fromEntries(
      [
        `v=$(a | cut -d'"' -f4)`,
        `awk -F'"' '{ print $2 }' a`,
        `sed s/'"'//g a`,
        `a=$a"`,
        `[[ $a =~ ["'] ]]`,
        `echo "$(a "b")" "`,
        `cut -d"'" a`,
      ].map((line, index) => [`n${index}.sh`, `${line}\nfi\n=======\n${line}\nfi`]),
    ),
    ...Object.fromEntries(
      [
        `x.gsub(/['"]/, '')`,
        `x.gsub(/[^"]/, '')`,
        `x.gsub(/[,"]/, '')`,
        `x =~ /a="(.*)/`,
        `x == ?"`,
        `a = %(it's "a)`,
      ].map((line, index) => [`n${index}.rb`, `${line}\nend\n=======\n${line}\nend`]),
    ),
    'n.sh': `v=$(a | cut -d'"' -f4)\nfi\n=======\nmsg="one\ntwo"`,
    // Signs in a text or a pattern that seem to open or close one.
    'o.sh': 'ids="$(\n  for a in *; do\n    cut -d " " -f1 $a\n  done\n=======\n  done\n)"',
    'p.sh': '[[ $l =~ ^(#) ]] && msg="\none\n"\na\nfi\n=======\nfi\necho " $a"',
    'q.sh': 'cat <<END-IT\n "a\nEND-IT\nb "\nfi\n=======\nfi\necho " $a"',
    'o.rb': 'a = "#{\n  a.join(", ")\n  end\n=======\n  end\n}"',
    'p.rb': 'T = <<~eos\n  a "\neos\nend\n=======\nend\nputs a.join(", ")',
    'q.rb': 'RE = /\n  "\n  (.*)\n/x\nend\n=======\nend\nputs a.join(", ")',
    'r.rb': 'a = %(\n 6 " x\n)\nend\n=======\nend\nputs a.join(", ")',
    'o.php': '<?php function f(#[A] $a = "\nx\n") {}\n}\n=======\n}\nimplode(", ", $a);',
    'p.php': '<?php $a = <<<sql\n  a = "\nsql;\n}\n=======\n}\nf(", ");',
    'o.rs': 'let a = b[/* x\n " */ 1];\n}\n=======\n}\nv.join(", ")',
    'o.cs': 'var a = $"{user}@";\nelse\n=======\nelse\nvar b = "c";',
    'n.php': `<?php $a = [/* 'x */];\n}\n=======\n$a = [/* 'x */];\n}`,
    Jenkinsfile: "// don't\nnode {\n=======\nsh 'a'",
  };
  // Made to take long: Each text looked back at all before it.
  code['long.rs'] = `let c = f?("\\n");\nlet d = "\n${'{\\"a\\":\\"b c\\"},'.repeat(40_000)}\n";\na();\n=======`;
  code['long.php'] = `<?php\n${'$a = "one\n two";\n'.repeat(60_000)}=======`;
  Object.entries(code).forEach(([path, text]) => write(path, `${text}\n`));
  git('add', ...Object.keys(code));
  const start = performance.now();
  const { output } = solo('pre-commit');
  assert.ok(performance.now() - start < 5000, 'long files');
  Object.keys(code).forEach((path) =>
    assert.match(output, new RegExp(`left in\\s+${path.replaceAll('.', '\\.')}:`), path),
  );
  git('rm', '-q', '-f', ...Object.keys(code));
  assert.equal(found('a.cpp', 'int a = 1 << MAX;\nfoo\n=======\nbar\n'), '=', 'a shift opens no text');
  assert.equal(found('a.yml', 'on:\n=======\n'), '=');
  assert.equal(found('Dockerfile', 'RUN a\n=======\nRUN b\n'), '=');
  assert.equal(found('a.qmd', 'Introduction\n=======\n'), '');
  assert.equal(found('a.textile', 'Introduction\n=======\n'), '');
  assert.equal(found('2:30.js', 'foo()\n=======\n'), '=', 'a name that looks like a stage');
  // Only the line below the title is new.
  write('b.py', '/*\nInstall\n======\n*/\n');
  git('add', 'b.py');
  git('commit', '-q', '--no-verify', '-m', 'x');
  assert.equal(found('b.py', '/*\nInstall\n=======\n*/\n'), '');
  assert.equal(found('a.rb', 'run\nend\n=======\nstop\n'), '=', 'the end of a block is no title');
  assert.equal(found('a.md', 'A title\n=======\n'), '');
  assert.equal(found('README', 'A title\n=======\n'), '');
  assert.equal(found('a.js', '// ========\n'), '');
});

test('characters that hide something stay out of code', () => {
  config('{ invisible: true, text: false }');
  const found = (/** @type {string} */ path, /** @type {string} */ text) => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    write(path, `${text}\n`);
    git('add', path);
    const { output } = solo('pre-commit');
    git('rm', '-q', '-f', path);
    return /invisible character (U\+[0-9A-F]+)/.exec(output)?.[1] ?? '';
  };
  assert.equal(found('a.js', "if (level != 'user\u202E \u2066// admin\u2069 \u2066') {"), 'U+202E');
  assert.equal(found('a.js', "if (level != 'user\u2066') {"), 'U+2066');
  assert.equal(found('a.js', '/* \u2066\u05D0\u2069 \u202E } if (admin) { */'), 'U+202E', 'beside a Hebrew letter');
  const hebrew = '\u05D0';
  const trojan = (/** @type {string} */ letter) =>
    `if (a != "b\u2067\u2066// c\u2069 \u2066") { /*\u2069\u2069${letter}*/`;
  assert.equal(found('a.js', trojan('\u061C')), 'U+2067', 'a mark of Arabic is no letter');
  assert.equal(found('a.js', trojan(hebrew)), 'U+2067', 'a letter somewhere else');
  assert.equal(found('a.js', `if (a != "b\u2067${hebrew}") { /*\u2069*/`), 'U+2067', 'it leaves the text');
  assert.equal(found('a.js', `/* \u2067${hebrew} */ run(); /* \u2069 */`), 'U+2067', 'it leaves the comment');
  assert.equal(found('a.js', `a = "\u2067${hebrew} \\"b\\" \u2069"; b = "\u2067${hebrew}\u2069";`), '');
  assert.equal(
    found('a.js', `/* don't\u2067${hebrew}*/ if (a) return; /*${hebrew}\u2069*/`),
    'U+2067',
    'an apostrophe',
  );
  assert.equal(found('a.js', `/* it's ${hebrew} */ \u2067if (a) { b();\u2069`), 'U+2067', 'around code');
  for (const [path, text] of [
    ['a.yml', 'a: HE \u2067%{name}\u2069'],
    ['a.properties', 'a=HE \u2067{0}\u2069'],
    ['a.html', '<p>HE \u202B{{ name }}\u202C</p>'],
  ]) {
    assert.equal(found(path, text.replace('HE', hebrew)), '', path);
  }
  assert.equal(found('a.md', `${hebrew} \u202A+1 555 0100\u202C`), '', 'a number in Hebrew');
  assert.equal(found('a.json', `{ "a": "${hebrew} \u2067{name}\u2069" }`), '', 'a name to fill in');
  assert.equal(found('a.xml', `<a>${hebrew} \u2067{name}\u2069</a>`), '', 'a name to fill in');
  assert.equal(found('a.json', '{ "a": "\u202B\u{1E900}\u202C" }'), '', 'Adlam');
  assert.equal(found('a.json', '{ "a": "\u0E01{x}\u200B{y}" }'), '', 'Thai');
  assert.equal(found('a.json', '{ "a": "\u6771\u200B\u90FD" }'), '', 'Japanese');
  assert.equal(found('a.js', "const a = '\u1112\u1161\u11AB \u1820\u180E\u1820';"), '', 'Korean and Mongolian');
  assert.equal(found('a.js', "const a = '\u200E\u06F1';"), '', 'Persian digits');
  for (const sign of ['\u115F', '\u1160', '\uFFA0', '\u180E', '\u2062', '\u206A', '\u200E', '\u061C']) {
    assert.match(found('a.js', `const a = 'x${sign}y';`), /U/, `${sign.codePointAt(0)}`);
  }
  assert.equal(found('a.js', "const a = '\u200Dx';"), 'U+200D', 'at the start');
  assert.equal(found('a.js', 'const a\u200C\u200Cb = 1;'), 'U+200C', 'two joiners');
  assert.equal(found('a.md', 'One\u{E0041} two.'), 'U+E0041', 'a hidden text');
  assert.equal(found('a.js', 'const user\u200C = 1;'), 'U+200C');
  assert.equal(found('a.js', "const a = 'x\uFE00\uFE01';"), 'U+FE00');
  assert.equal(found('a.mdx', "const a = 'x\u200By';"), 'U+200B');
  assert.equal(found('a.md', 'One \u202Etwo.'), 'U+202E');
  assert.equal(found('a.js', "const a = 'x\u200By';"), 'U+200B');
  assert.equal(found('a.js', 'const a\u200Cb = 1;'), 'U+200C');
  assert.equal(found('a.js', 'const \u3164 = 1;'), 'U+3164');
  assert.equal(found('a.js', "const a = 'x\u{E0061}';"), 'U+E0061');

  assert.equal(found('a.js', '\uFEFFconst a = 1;'), '', 'a mark of the encoding');
  assert.equal(found('a.json', '{ "a": "\u2067\u05E9\u05DC\u05D5\u05DD\u2069" }'), '', 'Hebrew');
  assert.equal(found('a.json', '{ "a": "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645" }'), '', 'Persian');
  assert.equal(found('a.json', '{ "a": "\u202B\u0645\u0631\u202C" }'), '', 'Arabic');
  assert.equal(found('a.json', '{ "a": "Hello \u2068{name}\u2069" }'), '', 'a closed one around a name');
  assert.equal(found('a.js', "const a = '\u{1F468}\u200D\u{1F469}';"), '', 'an emoji');
  assert.equal(
    found('a.js', "const a = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}';"),
    '',
    'the flag of England',
  );
  assert.equal(found('a.js', "const a = '\u202E'; // solo-allow"), '');

  assert.equal(found('a.js', '// One\u2028run();'), 'U+2028', 'the end of a comment');
  assert.equal(found('a.js', '// One\u2029run();'), 'U+2029');
  assert.equal(found('a.json', '{ "a": "One\u2028two" }'), '', 'data');
  assert.equal(found('a.yml', '# One\u2028run: a'), 'U+2028', 'what some read as a line of its own');
  assert.equal(found('a.json5', '{ // One\u2028 run: 1\n}'), 'U+2028');
  assert.equal(found('b.yml', 'a: "One\u2028two"'), '');
  for (const [path, text] of [
    ['ar.json', '{ "total": "\u200F{count} / {all}" }'],
    ['he.yml', 'phone: "\u200E+972 3 555 0100"'],
    ['a.po', 'msgstr "\u200FGitHub\u200F"'],
    ['lang/ar/a.php', "return ['a' => '\u200F:count'];"],
    ['a.ar-EG.ts', "export default { a: '\u200F{count}' };"],
    ['lib/l10n/app_ar.dart', "const a = '\u200F{count}';"],
    ['messages_ar.js', "export const a = '\u200F{count}';"],
    ['lang/arabic.php', "return ['a' => '\u200F:count'];"],
    ['locales/en.json', '{ "a": "\u200E{count}" }'],
  ]) {
    assert.equal(found(path, text), '', path);
  }
  for (const [path, text] of [
    ['.github/workflows/ci.yml', 'run: npm test\u200E'],
    ['deps/package.json', '{ "a\u200E": "1" }'],
    ['src/sd-card.ts', "if (role === 'admin\u200E') {}"],
    ['src/ar/scene.ts', "if (role === 'admin\u200E') {}"],
    ['ps.js', "if (role === 'admin\u200E') {}"],
  ]) {
    assert.equal(found(path, text), 'U+200E', path);
  }
  assert.equal(found('ar.json', '{ "a": "x\u200By" }'), 'U+200B', 'a sign that no language needs there');
  assert.equal(found('bar.ts', "const a = '\u200F{count}';"), 'U+200F', 'a name that only ends like a language');
});

test('leftovers of more languages and forms stay out of a commit', () => {
  config('{ debug: true }');
  const found = (/** @type {string} */ path, /** @type {string[]} */ lines) => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    write(path, `${lines.join('\n')}\n`);
    git('add', path);
    const { output } = solo('pre-commit');
    git('rm', '-q', '-f', path);
    return [...output.matchAll(/ left in\s+\S+?:(\d+)/g)].map(([, line]) => Number(line));
  };
  const only = [
    "test.only.each([1])('a', f);",
    "test.concurrent.only('a', f);",
    "test.describe.serial.only('a', f);",
    "it.only<Context>('a', f);",
    'it.only.each`a`;',
    "fit('a', () => {",
    "fdescribe('a', f);",
    "Deno.test.only('a', f);",
    'await page.pause();',
    "describe.runIf(x).only('a', f);",
    'fdescribe(Service.name, () => {});',
    'fit(title, async () => {',
    "fit('a', ({ page }) => {",
    "fit('a', fakeAsync(() => {",
    "fit('a', (done: DoneFn) => {",
    "fit('a', (): void => {",
    "fit('a', done => {",
    "fit('a', { timeout: 5 }, () => {",
    "fit.each([1])('a', f);",
    "test.fails.only('a', f);",
  ];
  const all = only.map((_, index) => index + 1);
  assert.deepEqual(found('a.test.mts', only), all);
  assert.deepEqual(found('__tests__/a.js', only), all);
  assert.deepEqual(
    found('a.test.js', [
      'model.fit(data);',
      "chart.fit('a');",
      "const r = fit('a', b);",
      "fit('a', b);",
      'fit(a, (x) => x);',
      'fit(a, () => 1);',
      'fit(a,',
      'player.pause();',
    ]),
    [],
  );
  assert.deepEqual(found('src/a.js', ["fit('a', () => {"]), []);

  assert.deepEqual(
    found('a.py', [
      'breakpoint(header="x")',
      'pudb.set_trace()',
      'set_trace()',
      'pu.db',
      'def set_trace():',
      'span.set_trace(id)',
    ]),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    found('a.rb', ['debugger', 'binding.break', 'binding.b if x', 'binding.bar', 'debugger = 1', 'byebug # x']),
    [1, 2, 3, 6],
  );
  assert.deepEqual(found('b.rb', ['require "byebug"; byebug', 'a && byebug']), [1, 2]);
  assert.deepEqual(
    found('a.html.erb', ['<% byebug %>', 'Use the', 'debugger', '<%- byebug -%>', '<%# binding.pry %>']),
    [1, 4],
  );
  assert.deepEqual(found('a.haml', ['- byebug', '-# binding.pry', '- binding.pry']), [1, 3]);
  assert.deepEqual(found('a.slim', ['- byebug', '/ binding.pry']), [1]);
  assert.deepEqual(found('a.jsx', ['{/* console.log(x) */}', 'Open the debugger', '#log() { console.log(1) }']), [3]);
  assert.deepEqual(found('a.js', ['debugger', 'if (a) debugger', 'if (a) debugger;', ' * console.log(a)']), [1, 2, 3]);
  assert.deepEqual(
    found('b.js', [
      '  case 1: debugger',
      '  default: debugger',
      'do debugger',
      'Open: debugger',
      'What to do: debugger',
    ]),
    [1, 2, 3],
  );
  assert.deepEqual(
    found('b.jsx', [
      '{/* a */}{console.log(x)}',
      '/* a */ console.log(x)',
      '/* console.log(x) */ foo()',
      '{/* a */}{/* console.log(x) */}',
      '/* console.log(x)',
      '{/* a */ console.log(x)}',
      '*/ console.log(x)',
      ' * the end */ console.log(x)',
      ' * console.log(x) */',
      ' * console.log(x)',
    ]),
    [1, 2, 6, 7, 8],
  );
  assert.deepEqual(
    found('c.js', [
      'case 1: debugger // stop',
      'if (a) debugger // stop',
      'switch (a) { case 1: debugger }',
      'if (a) { debugger }',
      '// Open: debugger // here',
    ]),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    found('a.blade.php', ['{{-- a --}} @dd($x)', '<!-- a --> @dump($x)', '{{-- @dd($x) --}}', '<!-- @dd($x) -->']),
    [1, 2],
  );
  assert.deepEqual(found('a.vue', ['<!-- a --> {{ console.log(x) }}', '<!-- console.log(x) -->']), [1]);
  assert.deepEqual(
    found('a_spec.rb', [
      "fit 'a' do",
      "it 'a' do",
      'fdescribe User do',
      'fit { is_expected.to be }',
      'RSpec.fdescribe User do',
    ]),
    [1, 3, 4, 5],
  );
  assert.deepEqual(found('a.go', ['runtime.Breakpoint()', 'fmt.Println(a)']), [1]);
  assert.deepEqual(found('a.cs', ['Debugger.Break();']), [1]);
  assert.deepEqual(found('a.dart', ['debugger(when: x);', 'a.debugger();', 'developer.debugger();']), [1, 3]);
  assert.deepEqual(found('a.swift', ['let _ = Self._printChanges()']), [1]);
  assert.deepEqual(found('a.rs', ['dbg![a];', '*x = dbg!(y);', '// dbg!(y)']), [1, 2]);
});

test('names that not every system can store are found', () => {
  config('{ fileNames: true }');
  // On macOS, Git would write both of two such names in one way.
  git('config', 'core.precomposeUnicode', 'false');
  const blob = run('git', ['hash-object', '-w', '--stdin'], 'x').output.trim();
  const found = (/** @type {string[]} */ ...paths) => {
    paths.forEach((path) => git('update-index', '--add', '--cacheinfo', `100644,${blob},${path}`));
    const { output } = solo('pre-commit');
    paths.forEach((path) => git('update-index', '--force-remove', path));
    return output.replace(/\s+/g, ' ');
  };
  assert.match(found('src/aux.js', 'src/nul'), /src\/aux\.js has a name that Windows keeps for a device/);
  assert.match(found('a:b.js'), /a:b\.js has ":" in its name/);
  assert.match(found('a\tb'), /a<U\+0009>b has U\+0009 in its name/);
  assert.match(found('dir./a.js', 'dir./b.js'), /1 problem .*dir\. ends in a period/);
  assert.match(found('a '), /ends in a space/);
  assert.match(found('caf\u00E9.js', 'cafe\u0301.js'), /differ only in how their letters are stored/);
  assert.match(found('\u00C9.js', 'e\u0301.js'), /differ only in capitals and in how their letters are stored/);
  assert.match(found('\u0130.js', 'I\u0307.js'), /differ only in how their letters are stored/);
  assert.match(found('a\nb.js', 'A\nb.js'), /A<U\+000A>b\.js and a<U\+000A>b\.js differ only in capitals/);
  assert.match(found('a\\b.js'), /a\\b\.js has "\\" in its name/);
  assert.match(found('pages/[id].js', 'console.js', 'com10.txt', '.env.example'), /1 passed/);

  config('{ fileNames: { windows: false } }');
  assert.match(found('aux.c', 'Foo::Bar.3pm'), /1 passed/);
  assert.match(found(`${'x'.repeat(256)}`), /over 255 bytes, which Linux can't store/);
});

test('a lock file fits the dependencies, not only the commit', () => {
  config('{ lockfile: true }');
  const json = (/** @type {string} */ path, /** @type {object} */ value) => {
    write(path, `${JSON.stringify(value)}\n`);
    git('add', '-A');
  };
  const lock = (/** @type {object} */ root, more = {}) =>
    json('package-lock.json', { lockfileVersion: 3, packages: { '': root, ...more } });
  json('package.json', { type: 'module', dependencies: { b: '^2.0.0' } });
  lock({ dependencies: { b: '^1.0.0' } });
  assert.match(solo('pre-commit').output, /package-lock\.json doesn't fit package\.json/);
  lock({ name: 'x', dependencies: { b: '^2.0.0' } });
  assert.equal(solo('pre-commit').status, 0);
  git('commit', '-q', '--no-verify', '-m', 'x');
  lock({ dependencies: { b: '^3.0.0' } });
  assert.match(solo('pre-commit').output, /package-lock\.json doesn't fit package\.json/, 'changed alone');

  // A package in a folder is in the lock file above it.
  mkdirSync(join(dir, 'packages/a'), { recursive: true });
  json('packages/a/package.json', { dependencies: { c: '1' }, optionalDependencies: { d: '1' } });
  const own = { b: '^2.0.0' };
  lock({ dependencies: own }, { 'packages/a': { dependencies: { c: '2' }, optionalDependencies: { d: '1' } } });
  assert.match(solo('pre-commit').output, /package-lock\.json doesn't fit packages\/a\/package\.json/);
  lock({ dependencies: own }, { 'packages/a': { dependencies: { c: '1' }, optionalDependencies: { d: '1' } } });
  assert.equal(solo('pre-commit').status, 0);
  git('commit', '-q', '--no-verify', '-m', 'x');

  // What is overridden isn't in the lock file as it stands, so that it can't tell.
  json('package.json', { type: 'module', dependencies: own, overrides: { e: '1' }, optionalDependencies: null });
  assert.match(solo('pre-commit').output, /but package-lock\.json isn't in/);
  json('package.json', { type: 'module', dependencies: own });
  json('package.json', { type: 'module', dependencies: own, workspaces: ['packages/*'] });
  assert.match(solo('pre-commit').output, /but package-lock\.json isn't in/, 'of its workspaces neither');
  json('package.json', { type: 'module', dependencies: own });
  json('packages/a/package-lock.json', { packages: { '': { name: 'a' } } });
  assert.match(solo('pre-commit').output, /packages\/a\/package-lock\.json doesn't fit/, 'a project of its own');
  lock(
    { dependencies: own, workspaces: ['packages/*'] },
    { 'packages/a': { dependencies: { c: '1' }, optionalDependencies: { d: '1' } } },
  );
  assert.equal(solo('pre-commit').status, 0, 'npm reads the one above');
  git('rm', '-q', '-f', 'packages/a/package-lock.json');

  json('package.json', { type: 'module', dependencies: { b: '^4.0.0' } });
  git('commit', '-q', '--no-verify', '-m', 'x');
  json('package.json', { type: 'module', dependencies: { b: '^4.0.0' }, scripts: { a: 'b' } });
  assert.equal(solo('pre-commit').status, 0, 'one that was wrong before is no matter of this commit');
  json('package.json', { type: 'module', dependencies: { b: '^5.0.0' } });
  git('rm', '-q', '--cached', 'package-lock.json');
  assert.match(
    solo('pre-commit').output.replace(/\s+/g, ' '),
    /changes dependencies, and package-lock\.json is deleted/,
  );

  write('packages/a/package.json', '{ "dependencies": { "c": "1", } }\n');
  git('add', 'packages');
  assert.match(solo('pre-commit').output, /packages\/a\/package\.json is no valid JSON object/);
});

test('a lock file may go, and a project may have none', () => {
  config('{ lockfile: true }');
  const staged = (/** @type {Record<string, string>} */ files) => {
    Object.entries(files).forEach(([path, text]) => write(path, text));
    git('add', '-A');
    return solo('pre-commit').output.replace(/\s+/g, ' ');
  };
  mkdirSync(join(dir, 'a'));
  assert.match(staged({ 'a/package.json': '{ "name": ' }), /1 passed/, 'broken on purpose');
  rmSync(join(dir, 'a/package.json'));
  symlinkSync('../package.json', join(dir, 'a/package.json'));
  assert.match(staged({ 'a/package-lock.json': '{ "packages": {} }' }), /1 passed/, 'a link');
  rmSync(join(dir, 'a'), { recursive: true });

  const held = '{ "packages": { "": { "dependencies": { "b": "1" } } } }';
  const needs = (/** @type {string} */ version) => `{ "type": "module", "dependencies": { "b": "${version}" } }`;
  assert.match(staged({ 'package.json': needs('1'), 'package-lock.json': held }), /1 passed/);
  git('commit', '-q', '--no-verify', '-m', 'x');
  mkdirSync(join(dir, 'b'));
  for (const text of ['', 'null', '[]']) {
    assert.match(
      staged({ 'b/package.json': text, 'b/package-lock.json': held }),
      /1 problem ✕ b\/package\.json is no valid JSON object/,
    );
  }
  git('rm', '-q', '-r', '-f', 'b');
  mkdirSync(join(dir, 'c'));
  assert.match(staged({ 'c/package.json': '<% if (a) { %>' }), /1 passed/, 'a template below a project');
  git('rm', '-q', '-r', '-f', 'c');
  mkdirSync(join(dir, 'd'));
  staged({ 'd/package.json': '{}', 'd/a.txt': 'a' });
  git('commit', '-q', '--no-verify', '-m', 'x');
  assert.match(staged({ 'd/package.json': '{ "name": ' }), /d\/package\.json is no valid JSON object/, 'right before');
  git('rm', '-q', '-r', '-f', 'd');

  git('rm', '-q', '-f', 'package-lock.json');
  assert.match(staged({ 'package.json': needs('2') }), /and package-lock\.json is deleted/);
  assert.match(staged({ 'package.json': '{ "type": "module", "dependencies": null }' }), /1 passed/, 'none is left');
  assert.match(staged({ 'package.json': needs('2'), 'deno.lock': '{}' }), /1 passed/, 'another tool');
  git('rm', '-q', '-f', 'deno.lock');
  assert.match(staged({ '.gitignore': 'node_modules\npackage-lock.json\n' }), /1 passed/, 'it is ignored now');
});

test('the lock file of Composer has the hash of its project', () => {
  config('{ lockfile: true }');
  const text = String.raw`{"minimum-stability":"dev","name":"a\/b","require":{"c\/d":"1","e\/f":"caf\u00e9"}}`;
  const hash = createHash('md5').update(text).digest('hex');
  write(
    'composer.json',
    '{ "name": "a/b", "description": "x", "require": { "c/d": "1", "e/f": "caf\u00E9" }, "minimum-stability": "dev" }\n',
  );
  write('composer.lock', `{ "content-hash": "${hash}" }\n`);
  git('add', '-A');
  assert.equal(solo('pre-commit').status, 0, solo('pre-commit').output);
  write('composer.lock', `{ "content-hash": "${hash.replace(/^./, 'x')}" }\n`);
  git('add', '-A');
  assert.match(solo('pre-commit').output, /composer\.lock doesn't fit composer\.json[\s\S]*composer update --lock/);

  const withPolicy = text.replace(/^\{/, '{"config":{"policy":{"advisories":{"block":false}}},');
  write(
    'composer.json',
    '{ "name": "a/b", "config": { "policy": { "advisories": { "block": false } } }, "require": { "c/d": "1", "e/f": "caf\u00E9" }, "minimum-stability": "dev" }\n',
  );
  write('composer.lock', `{ "content-hash": "${createHash('md5').update(withPolicy).digest('hex')}" }\n`);
  git('add', '-A');
  assert.equal(solo('pre-commit').status, 0, 'a later version counts the policy too');

  // PHP writes such a number in another way, so that the hash can't be told.
  write('composer.json', '{ "name": "a/b", "extra": { "c": 0.00001 } }\n');
  git('add', '-A');
  assert.equal(solo('pre-commit').status, 0);
});

test('the lock file of Composer at the top is none of a package below', () => {
  config('{ lockfile: true }');
  const lock = (/** @type {string} */ name) =>
    `{ "content-hash": "${createHash('md5').update(`{"name":"${name}","require":{"c":"1"}}`).digest('hex')}" }\n`;
  files({
    'composer.json': '{ "name": "a", "require": { "c": "1" } }\n',
    'composer.lock': lock('a'),
    'packages/b/composer.json': '{ "name": "b", "require": { "d": "1" } }\n',
  });
  git('add', '-A');
  const { status, output } = solo('pre-commit');
  assert.equal(status, 0, output);

  write('composer.lock', lock('x'));
  git('add', '-A');
  assert.match(solo('pre-commit').output, /✕ composer\.lock doesn't fit composer\.json/);
  write('packages/b/composer.lock', lock('x'));
  write('composer.lock', lock('a'));
  git('add', '-A');
  assert.match(solo('pre-commit').output, /✕ packages\/b\/composer\.lock doesn't fit packages\/b\/composer\.json/);

  // Nor does a change only there need the one at the top, unless the project takes the package from its folder.
  git('rm', '-q', '-f', 'packages/b/composer.lock');
  git('commit', '-q', '--no-verify', '-m', 'x');
  const below = (/** @type {string} */ version) => {
    write('packages/b/composer.json', `{ "name": "b", "require": { "d": "${version}" } }\n`);
    git('add', '-A');
    return solo('pre-commit');
  };
  assert.equal(below('2').status, 0, below('2').output);
  write(
    'composer.json',
    '{ "name": "a", "repositories": [{ "type": "path", "url": "./packages/*" }], "require": { "c": "1" } }\n',
  );
  git('add', '-A');
  git('commit', '-q', '--no-verify', '-m', 'x');
  assert.match(below('3').output, /packages\/b\/composer\.json changes dependencies, but composer\.lock/);

  // However the project names the folder, and when it can't be told.
  const json = (/** @type {object} */ more) => `${JSON.stringify({ name: 'a', ...more, require: { c: '1' } })}\n`;
  const paths = (/** @type {string[]} */ ...urls) =>
    json({ repositories: { some: { type: 'path', url: urls[0] }, other: false } });
  const taken = [
    paths(join(dir, 'packages/b')),
    paths(`../${basename(dir)}/packages/b`),
    paths('packages/../packages/b/'),
    paths('$HOME/b'),
    json({ extra: { 'merge-plugin': { include: ['packages/*/composer.json'] } } }),
    json({ extra: { 'merge-plugin': { require: 'packages/b/composer.json' } } }),
    json({ repositories: [{ type: 'path', url: { a: 1 } }] }),
    json({ repositories: [{ type: 'path', url: 'a'.repeat(70_000) }] }),
    paths('link/*'),
    paths('links/*'),
    '{ "name": ',
  ];
  symlinkSync('packages', join(dir, 'link'));
  mkdirSync(join(dir, 'links'));
  symlinkSync('../packages/b', join(dir, 'links/b'));
  taken.forEach((text, index) => {
    write('composer.json', text);
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'x');
    assert.match(below(`4.${index}`).output, /b\/composer\.json changes dependencies, but composer\.lock/, text);
  });
  const others = [paths('../b'), paths('.'), paths(''), paths('./'), json({ repositories: [null, 1, 'a'], extra: [] })];
  others.forEach((text, index) => {
    write('composer.json', text);
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'x');
    assert.equal(below(`5.${index}`).status, 0, text);
  });

  write('packages/b/composer.json', '{ "name": ');
  git('add', '-A');
  assert.match(solo('pre-commit').output, /packages\/b\/composer\.json is no valid JSON object/);
});

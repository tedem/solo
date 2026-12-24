// What is checked in a commit besides its message and its texts, and `solo check`.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { TOKEN, begin, config, dir, env, files, git, read, run, solo, withRemote, write } from './repository.js';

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

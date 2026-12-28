// What Solo prints, and what it shows of the commands it runs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BIN, config, env, git, run, solo, write } from './repository.js';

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

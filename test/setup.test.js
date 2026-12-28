// How Solo comes into a project, and what it prints there.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { BIN, PACKAGE, config, dir, env, files, git, read, run, solo, write } from './repository.js';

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

test('agents are told to read the rules, in the files each of them reads', () => {
  write('CONTRIBUTING.md', 'Rules\n');
  write('AGENTS.md', '# Mine\n\nKeep $& this.\n');
  write('CLAUDE.md', 'See below.\n\n@AGENTS.md\n');
  assert.match(solo('agents').output, /✓ AGENTS\.md  updated\n  ✓ CLAUDE\.md  already there\n  ✓ GEMINI\.md  added/);
  const text = read('AGENTS.md');
  assert.match(text, /^# Mine\n\nKeep \$& this\.\n\n<!-- solo:start/);
  assert.match(text, /1\. Read `CONTRIBUTING\.md` first/);
  assert.match(
    text,
    /read it yourself[^\n]*against `CONTRIBUTING\.md` and the rules it links to[^\n]*\n\d\. Only then check it with Solo/,
  );
  assert.match(text, /1\. Read[^\n]*from the first line to the last[^\n]*links to other rules, read those in full too/);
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

test('only the agents in use get their files', () => {
  const FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'];
  const SETTINGS = ['.claude/settings.local.json', '.codex', '.gemini', '.github', '.cursor'];
  const there = () => [...FILES, ...SETTINGS].filter((file) => existsSync(join(dir, file)));
  write('CONTRIBUTING.md', 'Rules\n');
  config('{ agents: true }');
  solo('install');
  assert.equal(there().length, 8, 'all of them unless named');

  config("{ agents: { use: ['claude'] } }");
  solo('install');
  assert.deepEqual(there(), ['CLAUDE.md', '.claude/settings.local.json']);
  assert.match(read('CLAUDE.md'), /Read `CONTRIBUTING\.md` first/);
  assert.match(read('.git/info/exclude'), /start\n\/CLAUDE\.md\n\/\.claude\/settings\.local\.json\n# solo/);

  config("{ agents: { use: ['codex', 'gemini'] } }");
  write('CLAUDE.md', `Mine\n\n${read('CLAUDE.md')}`);
  solo('install');
  assert.deepEqual(there(), [...FILES, '.codex', '.gemini']);
  assert.equal(read('CLAUDE.md'), 'Mine\n', 'the rest stays');
  assert.match(read('GEMINI.md'), /\n@AGENTS\.md\n/);

  config("{ agents: { use: 'all' } }");
  solo('install');
  assert.equal(there().length, 8);

  // The project's own import needs the file it names.
  write('CLAUDE.md', '@AGENTS.md\n');
  config("{ agents: { use: ['claude'] } }");
  solo('install');
  assert.deepEqual(there(), ['AGENTS.md', 'CLAUDE.md', '.claude/settings.local.json']);
  assert.equal(read('CLAUDE.md'), '@AGENTS.md\n');

  for (const use of ["['chatgpt']", '[]', "'claude'"]) {
    config(`{ agents: { use: ${use} } }`);
    const { status, output } = solo('agents');
    assert.equal(status, 1, use);
    assert.match(output, /agents\.use in solo\.config\.js takes 'all', or a list with one or more of:\s+claude, codex/);
  }
});

test('agents say what they read and checked, and read texts themselves too', () => {
  write('CONTRIBUTING.md', 'Rules\n');
  config('{ agents: true }');
  solo('agents');
  assert.match(read('AGENTS.md'), /\n8\. When you propose the message, report in a few short lines: the type and why/);
  assert.doesNotMatch(read('AGENTS.md'), /## Texts/, 'only with `text`');

  config("{ agents: { limits: true }, text: { style: 'strict' } }");
  solo('agents');
  const text = read('AGENTS.md');
  assert.match(text, /## Commit messages[^]*## Texts[^]*## What you leave to a person/);
  assert.match(text, /1\. First read `CONTRIBUTING\.md` and the rules it links to, in full/);
  assert.match(text, /\n2\. Write the text, then read it yourself[^\n]*\n3\. Only then check/);
  assert.match(text, /npx solo text README\.md/);
  assert.match(
    text,
    /\n5\. When you're done, report in a few short lines: what you corrected[^\n]*always say what you didn't read/,
  );

  config('{ agents: { guide: "none.md" }, text: true }');
  solo('agents');
  assert.match(read('AGENTS.md'), /1\. First read `text` in `solo\.config\.js`/);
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
  assert.equal(ask('git commit --no-verify').status, 2, 'on unless turned off');
  config('{ agents: { limits: true } }');
  assert.equal(ask('git commit --no-verify').status, 2, 'on with other settings');

  for (const off of ['{ agents: { guard: false } }', '{ agents: false }', '{}']) {
    config(off);
    assert.equal(ask('git commit --no-verify').status, 0, off);
  }
});

test('the guard has Claude Code read the rules before a commit message', () => {
  const later = () => new Date(Date.now() + 5000).toISOString();
  const copy = 'node_modules/.cache/solo/a-b-main-CONTRIBUTING.md';
  let calls = 0;
  const person = { type: 'user', message: { content: 'go' } };
  /** @param {string} name @param {object} input @param {object} [toolUseResult] @param {object} [more] */
  const call = (name, input, toolUseResult = {}, more = {}) => {
    const id = `t${(calls += 1)}`;
    return [
      { type: 'assistant', cwd: dir, message: { content: [{ type: 'tool_use', id, name, input }] } },
      {
        type: 'user',
        timestamp: later(),
        toolUseResult,
        message: { content: [{ type: 'tool_result', tool_use_id: id }] },
        ...more,
      },
    ];
  };
  /** @param {string} path @param {number} first @param {number} last */
  const lines = (path, first, last) =>
    call(
      'Read',
      { file_path: join(dir, path), offset: first, limit: last - first + 1 },
      { file: { startLine: first, numLines: last - first + 1, totalLines: 9 } },
    );
  /** @param {object[]} entries @param {string} [command] */
  const ask = (entries, command = 'git commit -m x') => {
    write('node_modules/talk.jsonl', entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
    const transcript_path = join(dir, 'node_modules/talk.jsonl');
    return run(
      process.execPath,
      [join(PACKAGE, 'bin/guard.js')],
      JSON.stringify({ transcript_path, tool_input: { command } }),
    );
  };

  write('CONTRIBUTING.md', 'Rules\n');
  config('{ agents: { guard: true } }');
  const own = call('Bash', { command: 'cat CONTRIBUTING.md' });
  const refused = ask([person]);
  assert.equal(refused.status, 2);
  assert.match(refused.output, /CONTRIBUTING\.md wasn't read in full since the person's last message/);
  assert.match(refused.output, /read the message yourself[^]*Only after that check it with Solo/);
  assert.doesNotMatch(refused.output, /links to weren't read/, 'it links to none');

  for (const command of ['npx solo commit-msg', 'echo x | COMMIT_FILES=a node bin/solo.js commit-msg', 'solo commit']) {
    assert.equal(ask([person], command).status, 2, command);
  }

  for (const command of ['git log', 'npx solo text a.md', 'git commit-graph write', 'echo "git commit"']) {
    assert.equal(ask([person], command).status, 0, command);
  }

  assert.equal(ask([person, ...own]).status, 0);
  assert.equal(ask([person, ...own, person]).status, 2, 'each time');
  assert.equal(ask([person, ...call('Bash', { command: 'cat CONTRIBUTING.md | head' })]).status, 2);
  assert.equal(
    ask([person, ...call('Bash', { command: 'cat CONTRIBUTING.md' }, { persistedOutputPath: 'x' })]).status,
    2,
  );

  // The copy is there and new, so nothing is fetched.
  write(
    'CONTRIBUTING.md',
    '[More](https://github.com/a/b/blob/main/CONTRIBUTING.md) and [this](https://semver.org/)\n',
  );
  files({ [copy]: 'More\n', [`${copy}.checked`]: '' });
  const linked = ask([person, ...own]);
  assert.equal(linked.status, 2);
  assert.match(linked.output, /links to weren't read in full[^]*a-b-main-CONTRIBUTING\.md/);
  assert.equal(ask([person, ...lines(copy, 1, 9), ...own]).status, 0);
  assert.equal(ask([person, ...lines(copy, 1, 9), person, ...own]).status, 0, 'once in a conversation');
  assert.equal(ask([person, ...lines(copy, 5, 9), ...lines(copy, 1, 4), ...own]).status, 0, 'in parts');
  assert.equal(ask([person, ...lines(copy, 1, 4), ...lines(copy, 6, 9), ...own]).status, 2, 'a line is missing');
  assert.equal(
    ask([person, ...lines(copy, 1, 9), { type: 'system', subtype: 'compact_boundary' }, person, ...own]).status,
    2,
    'a summary does not hold them',
  );
  const old = call('Read', { file_path: join(dir, copy) }, {}, { timestamp: '2020-01-01T00:00:00.000Z' });
  assert.equal(ask([person, ...old, ...own]).status, 2, 'changed since');

  config('{ agents: { guard: false } }');
  assert.equal(ask([person]).status, 0, 'turned off');
  config(`{ agents: { guard: true, guide: 'none.md' } }`);
  assert.equal(ask([person]).status, 0, 'no rules to read');
});

/**
 * Runs Solo without a network: `answers` has what GitHub sends, by address, and the last line of the output names what
 * was asked for.
 *
 * @param {Record<string, string>} answers @param {string[]} args @param {string} [input]
 */
const offline = (answers, args, input) => {
  const code = `const answers = ${JSON.stringify(answers)}; const asked = [];
    globalThis.fetch = async (url) => {
      asked.push(url);
      if (answers[url] === 'offline') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
      return new Response(answers[url] ?? '', { status: url in answers ? 200 : 404 });
    };
    process.on('exit', () => console.log('asked: ' + asked.join(' ')));`;
  return run(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(code)}`, ...args], input);
};

test('`solo rules` fetches the shared rules at once', () => {
  const copy = 'node_modules/.cache/solo/a-b-main-CONTRIBUTING.md';
  const refs = 'https://github.com/a/b.git/info/refs?service=git-upload-pack';
  const [first, second] = ['1', '2'].map((digit) => digit.repeat(40));
  const at = (/** @type {string} */ commit) => `https://raw.githubusercontent.com/a/b/${commit}/CONTRIBUTING.md`;
  const list = (/** @type {string} */ commit) =>
    `001e# service=git-upload-pack\n00000100${first} HEAD\0multi_ack\n003d${commit} refs/heads/main\n0000`;
  const rules = (/** @type {Record<string, string>} */ answers) => offline(answers, [BIN, 'rules']);
  const times = () => [copy, `${copy}.checked`].map((path) => statSync(join(dir, path)).mtimeMs);
  const link = (/** @type {string} */ ref) => `[More](https://github.com/a/b/blob/${ref}/CONTRIBUTING.md)\n`;

  write('CONTRIBUTING.md', link('main'));
  const none = rules({ [refs]: 'offline' });
  assert.equal(none.status, 1);
  assert.match(none.output, /✕ a\/b  not downloaded: ENOTFOUND\n    no copy yet/);
  assert.ok(!existsSync(join(dir, copy)));

  // The copy counts as current for the guard, but the command looks anyway.
  files({ [copy]: 'Old\n', [`${copy}.checked`]: '' });
  const updated = rules({ [refs]: list(second), [at(second)]: 'New\n' });
  assert.equal(updated.status, 0);
  assert.match(updated.output, /✓ a\/b  updated\n    node_modules\/\.cache\/solo\/a-b-main-CONTRIBUTING\.md\n/);
  assert.equal(read(copy), 'New\n');

  const past = new Date(Date.now() - 1000 * 60 * 30);
  utimesSync(join(dir, copy), past, past);
  utimesSync(join(dir, `${copy}.checked`), past, past);
  const [changed, looked] = times();
  const same = rules({ [refs]: list(second), [at(second)]: 'New\n' });
  assert.equal(same.status, 0);
  assert.match(same.output, /✓ a\/b  already up to date\n    node_modules/);
  assert.equal(times()[0], changed, 'read already, so not asked for again');
  assert.ok(times()[1] > looked);

  // Neither file changes, whichever of the two addresses fails.
  const before = times();
  for (const [answers, reason] of /** @type {[Record<string, string>, RegExp][]} */ ([
    [{}, /not downloaded: github\.com answered 404/],
    [{ [refs]: list(second) }, /not downloaded: raw\.githubusercontent\.com answered 404/],
    [{ [refs]: list(second), [at(second)]: 'offline' }, /not downloaded: ENOTFOUND/],
  ])) {
    const failed = rules(answers);
    assert.equal(failed.status, 1);
    assert.match(failed.output, reason);
    assert.match(failed.output, /a-b-main-CONTRIBUTING\.md, left as it was/);
    assert.equal(read(copy), 'New\n');
    assert.deepEqual(times(), before);
  }

  // A signed tag is asked for by the commit it is on, and a commit as it is.
  write('CONTRIBUTING.md', `${link('v1')}${link(first)}`);
  const tags = `003d${first} refs/tags/v1\n003d${second} refs/tags/v1^{}\n0000`;
  const both = rules({ [refs]: tags, [at(second)]: 'Tag\n', [at(first)]: 'Commit\n' });
  assert.equal(both.status, 0);
  assert.equal(read(copy.replace('main', 'v1')), 'Tag\n');
  assert.equal(read(copy.replace('main', first)), 'Commit\n');

  write('CONTRIBUTING.md', 'Rules, and https://semver.org/\n');
  const without = rules({});
  assert.equal(without.status, 0);
  assert.match(without.output, /✓ CONTRIBUTING\.md  links to no CONTRIBUTING\.md on GitHub\n\nasked: \n/);

  // The file in `guide`, also with the agents off.
  config("{ agents: { guide: 'rules.md', guard: false } }");
  const missing = rules({});
  assert.equal(missing.status, 1);
  assert.match(missing.output, /there is no rules\.md here/);
  write('rules.md', link('main'));
  assert.match(rules({ [refs]: list(second), [at(second)]: 'New\n' }).output, /already up to date/);
});

test('the guard still looks for new shared rules once an hour', () => {
  const copy = 'node_modules/.cache/solo/a-b-main-CONTRIBUTING.md';
  const url = 'https://raw.githubusercontent.com/a/b/main/CONTRIBUTING.md';
  write('CONTRIBUTING.md', 'https://github.com/a/b/blob/main/CONTRIBUTING.md\n');
  config('{ agents: true }');
  files({ [copy]: 'Old\n', [`${copy}.checked`]: '', 'node_modules/talk.jsonl': '' });
  const ask = () =>
    offline(
      { [url]: 'New\n' },
      [join(PACKAGE, 'bin/guard.js')],
      JSON.stringify({ transcript_path: join(dir, 'node_modules/talk.jsonl'), tool_input: { command: 'git commit' } }),
    );
  const soon = ask();
  assert.equal(soon.status, 2);
  assert.match(soon.output, /asked: \n/);
  assert.equal(read(copy), 'Old\n');

  const past = new Date(Date.now() - 1000 * 60 * 61);
  utimesSync(join(dir, `${copy}.checked`), past, past);
  assert.match(ask().output, new RegExp(`asked: ${url}\n`));
  assert.equal(read(copy), 'New\n');
});

test('the guard knows a subagent from its own transcript, and another repository', () => {
  files({
    'CONTRIBUTING.md': 'Rules\n',
    'node_modules/other/a.txt': '',
    'node_modules/talk/subagents/agent-a1.jsonl': '',
  });
  config('{ agents: { limits: true } }');
  run('git', ['init', '-q', 'node_modules/other']);
  const read = (/** @type {boolean} */ isSidechain) => [
    { type: 'user', isSidechain, message: { content: 'go' } },
    {
      type: 'assistant',
      isSidechain,
      cwd: dir,
      message: { content: [{ type: 'tool_use', id: 'a', name: 'Read', input: { file_path: 'CONTRIBUTING.md' } }] },
    },
    { type: 'user', isSidechain, message: { content: [{ type: 'tool_result', tool_use_id: 'a' }] } },
  ];
  const put = (/** @type {string} */ path, /** @type {object[]} */ entries) =>
    write(path, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  /** @param {string} command @param {object} [more] */
  const ask = (command, more = {}) =>
    run(
      process.execPath,
      [join(PACKAGE, 'bin/guard.js')],
      JSON.stringify({
        transcript_path: join(dir, 'node_modules/talk.jsonl'),
        cwd: dir,
        tool_input: { command },
        ...more,
      }),
    );

  put('node_modules/talk.jsonl', read(false));
  assert.equal(ask('git commit -m x').status, 0);
  assert.equal(ask('git commit -m x', { agent_id: 'a1' }).status, 2, 'it read nothing itself');
  put('node_modules/talk.jsonl', read(true));
  put('node_modules/talk/subagents/agent-a1.jsonl', read(true));
  assert.equal(ask('git commit -m x').status, 2, 'only its subagent read them');
  assert.equal(ask('git commit -m x', { agent_id: 'a1' }).status, 0);

  const other = 'node_modules/other';
  for (const command of [
    `git -C ${other} commit -m x`,
    `cd ${other} && git commit -m x`,
    `cd "${dir}/${other}"; git commit`,
  ]) {
    assert.equal(ask(command).status, 0, command);
  }

  assert.equal(ask('git commit -m x', { cwd: join(dir, other) }).status, 0);

  for (const command of ['cd test && git commit', 'cd "$X" && git commit', `git -C ${other} commit && git commit`]) {
    assert.equal(ask(command).status, 2, command);
  }

  for (const command of [
    'git commit --no-gpg-sign -m x',
    'git -c commit.gpgsign=false commit -m x',
    'git config commit.gpgsign false',
    'git config --unset tag.gpgSign',
    'git tag --no-sign v1',
  ]) {
    assert.match(ask(command).output, /doesn't turn signing off here/, command);
    assert.doesNotMatch(ask(command, { cwd: join(dir, other) }).output, /signing/, command);
  }

  for (const command of [
    'git config commit.gpgsign true',
    'git config commit.gpgsign',
    'git log --no-signature',
    'git merge --no-signoff x',
    'echo "--no-gpg-sign"',
  ]) {
    assert.equal(ask(command).status, 0, command);
  }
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

  config('{ agents: { guard: false, limits: true } }');
  assert.equal(ask('git push').status, 0, 'only the guard stops a command');
});

/** Where each agent has its hooks, and how it gives a hook what a tool showed. */
const OTHERS = {
  codex: { file: '.codex/hooks.json', shown: (/** @type {string} */ text) => ({ tool_response: text }) },
  gemini: {
    file: '.gemini/settings.json',
    shown: (/** @type {string} */ text) => ({ tool_response: { llmContent: [{ text }], returnDisplay: 'All of it' } }),
  },
  copilot: {
    file: '.github/hooks/solo.json',
    shown: (/** @type {string} */ text) => ({ tool_result: { result_type: 'success', text_result_for_llm: text } }),
  },
  cursor: {
    file: '.cursor/hooks.json',
    shown: (/** @type {string} */ text) => ({ tool_output: JSON.stringify({ exitCode: 0, stdout: text }) }),
  },
};

test('the guard has every other agent read the rules before a commit message', () => {
  const copy = 'node_modules/.cache/solo/a-b-main-CONTRIBUTING.md';
  const rules = 'See https://github.com/a/b/blob/main/CONTRIBUTING.md first.\n\nOne line of the project itself.\n';
  const more = Array.from({ length: 9 }, (_, index) => `Rule ${index} of the shared rules, said in full.`);
  files({ 'CONTRIBUTING.md': rules, [copy]: `${more.join('\n')}\n`, [`${copy}.checked`]: '', 'deep/a.txt': '' });
  config('{ agents: { limits: true } }');
  solo('install');
  assert.doesNotMatch(git('status', '--short', '-uall').output, /claude|codex|gemini|github|cursor/);

  for (const [agent, { file, shown }] of Object.entries(OTHERS)) {
    /** @type {string[]} */
    const commands = Object.values(JSON.parse(read(file)).hooks).map(([entry]) => (entry.hooks?.[0] ?? entry).command);
    /** Runs what the file has, from a folder inside the project. @param {string} moment @param {object} [input] */
    const tell = (moment, input = {}) =>
      spawnSync(String(commands.find((one) => one.endsWith(` ${agent} ${moment}`))), {
        shell: true,
        cwd: join(dir, 'deep'),
        env: { ...env, CLAUDE_PROJECT_DIR: '' },
        encoding: 'utf8',
        input: JSON.stringify({ session_id: 'one', ...input }),
      });
    /** @param {string} command */
    const ask = (command) => tell('before', { tool_input: { command } });
    const commit = () => ask('git commit -m x').status;
    const show = (/** @type {string} */ text) => tell('after', shown(text));

    assert.equal(commands.length, 4, agent);
    tell('turn');
    const refused = ask('git commit -m x');
    assert.equal(refused.status, 2, agent);
    assert.match(refused.stderr, /CONTRIBUTING\.md wasn't read[^]*a-b-main-CONTRIBUTING\.md[^]*sed -n/);
    assert.equal(ask('git commit --no-verify').status, 2);
    assert.equal(ask('git push').status, 2);
    assert.deepEqual(ask('npm test').stdout, '');

    show(`${rules}${more.slice(0, 5).join('\n')}`);
    assert.equal(commit(), 2, 'the end was cut off');
    show(more.slice(5).join('\n'));
    assert.equal(commit(), 0, `${agent}: in parts`);
    tell('turn');
    assert.equal(commit(), 2, 'the project rules each time');
    show(rules);
    assert.equal(commit(), 0, 'the shared ones once');
    tell('summary');
    show(rules);
    assert.equal(commit(), 2, 'a summary does not hold them');
  }

  // Cursor and Copilot read the reason from the answer. Cursor also runs the hook of Claude Code.
  const answer = (/** @type {string} */ agent, /** @type {object} */ more = {}) =>
    run(
      process.execPath,
      [join(PACKAGE, 'bin/guard.js'), agent, 'before'],
      JSON.stringify({ session_id: 'two', tool_input: '{"command":"git push"}', ...more }),
    );
  assert.match(answer('cursor').output, /"permission":"deny","user_message":"Solo: An agent doesn't push/);
  assert.match(answer('copilot').output, /"permissionDecision":"deny","permissionDecisionReason":"Solo: /);
  assert.equal(answer('claude', { cursor_version: '3' }).status, 0);

  // One whose tools never tell what they showed isn't stopped for good.
  const again = () => answer('codex', { session_id: 'three', tool_input: { command: 'git commit' } }).status;
  assert.deepEqual([again(), again(), again(), again()], [2, 2, 2, 0]);
});

test('an install keeps the hooks a project has for other agents', () => {
  const mine = { theme: 'dark', hooks: { BeforeTool: [{ matcher: 'x', hooks: [{ type: 'command', command: 'y' }] }] } };
  const cursor = { version: 1, hooks: { stop: [{ command: 'mine' }] } };
  files({ '.gemini/settings.json': JSON.stringify(mine), '.codex/hooks.json': '{}\n' });
  files({ '.cursor/hooks.json': JSON.stringify(cursor) });
  git('add', '-f', '.codex/hooks.json');
  config('{ agents: true }');
  solo('install');
  assert.equal(JSON.parse(read('.gemini/settings.json')).hooks.BeforeTool.length, 2);
  assert.equal(read('.codex/hooks.json'), '{}\n', 'in the repository');
  assert.doesNotMatch(read('.git/info/exclude'), /gemini|cursor|codex/, 'not hidden, since it has settings of theirs');
  assert.match(read('.git/info/exclude'), /\/\.github\/hooks\/solo\.json/);

  config('{ agents: { guard: false } }');
  solo('install');
  assert.deepEqual(JSON.parse(read('.gemini/settings.json')), mine);
  assert.deepEqual(JSON.parse(read('.cursor/hooks.json')), cursor);
  assert.ok(!existsSync(join(dir, '.github/hooks')));
});

test('an install adds the guard beside the settings of Claude Code, and takes it out', () => {
  const FILE = '.claude/settings.local.json';
  const guards = () => read(FILE).split('solo/guard').length - 1;
  config('{ agents: true }');
  solo('install');
  solo('install');
  const [group, ...others] = JSON.parse(read(FILE)).hooks.PreToolUse;
  assert.equal(group.matcher, 'Bash');
  assert.match(group.hooks[0].command, /@tedem\/solo\/guard.* claude before$/);
  assert.deepEqual(others, [], 'once');
  assert.doesNotMatch(git('status', '--short', '-uall').output, /claude|codex|gemini|github|cursor/);
  assert.match(read('AGENTS.md'), /ask the person to run the command/);

  config('{ agents: { guard: false } }');
  solo('install');
  assert.ok(!existsSync(join(dir, FILE)), 'nothing else was in it');

  const mine = {
    permissions: { allow: ['Bash(ls)'] },
    hooks: { Stop: [], PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'mine' }] }] },
  };
  files({ [FILE]: JSON.stringify(mine) });
  config('{ agents: { guard: true } }');
  solo('install');
  assert.equal(guards(), 1);
  config('{}');
  solo('install');
  assert.deepEqual(JSON.parse(read(FILE)), mine);

  // The form of 0.5.0 and before makes way for the new one.
  const args = ['${CLAUDE_PROJECT_DIR}/node_modules/@tedem/solo/bin/guard.js'];
  const old = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args }] };
  write(FILE, JSON.stringify({ hooks: { PreToolUse: [old] } }));
  config('{ agents: true }');
  solo('install');
  assert.doesNotMatch(read(FILE), /guard\.js/);
  assert.equal(guards(), 1);

  write(FILE, '{ nope');
  config('{ agents: { guard: true } }');
  assert.match(solo('agents').output, /not valid JSON, left as it is/);
  assert.equal(read(FILE), '{ nope');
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
  const settings = [
    '.claude/settings.local.json',
    '.codex/hooks.json',
    '.gemini/settings.json',
    '.github/hooks/solo.json',
    '.cursor/hooks.json',
  ]
    .map((file) => `/${file}\n`)
    .join('');
  assert.equal(
    exclude(),
    `mine\n# solo agents:start\n/AGENTS.md\n/CLAUDE.md\n/GEMINI.md\n${settings}# solo agents:end\n`,
  );
  assert.doesNotMatch(git('status', '--short').output, /AGENTS|CLAUDE|GEMINI/);

  config('{ agents: { commit: true } }');
  solo('install');
  assert.equal(exclude(), `mine\n# solo agents:start\n${settings}# solo agents:end\n`, 'never for the repository');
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

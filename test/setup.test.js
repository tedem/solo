// How Solo comes into a project.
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
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { BIN, PACKAGE, config, dir, env, files, git, read, run, solo, write } from './repository.js';

test('init adds the config, the hooks, and the prepare script', () => {
  assert.equal(solo('init').status, 0);
  assert.equal(JSON.parse(read('package.json')).scripts.prepare, 'solo install');
  assert.match(read('solo.config.js'), /defineConfig/);
  assert.equal(git('config', 'core.hooksPath').output.trim(), `${realpathSync(dir)}/.solo/_`);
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

test('init counts skills as code, except those for the people working on the project', () => {
  files({
    'SKILL.md': '',
    'writing/SKILL.md': '',
    'skills/review/SKILL.md': '',
    '.claude/skills/own/SKILL.md': '',
    'examples/demo/SKILL.md': '',
    'guides/start.md': '',
  });
  assert.match(solo('init').output, /added, code in SKILL\.md, skills\/, writing\//);
  assert.match(read('solo.config.js'), /app: \['SKILL\.md', 'skills\/\*\*', 'writing\/\*\*'\],/);
  git('add', '-A');
  assert.equal(git('commit', '-m', 'chore: init').status, 0);

  const change = (/** @type {string} */ path, /** @type {string} */ message) => {
    files({ [path]: `${message}\n` });
    git('add', '-A');
    return git('commit', '-m', message);
  };

  for (const [path, message] of [
    ['SKILL.md', 'feat: ask before deleting'],
    ['writing/SKILL.md', 'fix: keep quotations exact'],
    ['skills/review/SKILL.md', 'refactor: shorten steps'],
    ['skills/review/steps.md', 'feat: add steps for reviews'],
    ['guides/start.md', 'docs: explain setup'],
  ]) {
    const { status, output } = change(path, message);
    assert.equal(status, 0, output);
  }

  assert.match(change('guides/start.md', 'feat: add guide').output, /type-fits-files/, 'other texts are no code');
});

test('init counts all of a repository that is one skill as code', () => {
  files({ 'SKILL.md': '', 'references/steps.md': '', 'scripts/run.py': '', 'docs/start.md': '' });
  assert.match(solo('init').output, /added, code in SKILL\.md, references\/, scripts\//);
  git('add', '-A');
  assert.equal(git('commit', '-m', 'chore: init').status, 0);

  for (const [path, message] of [
    ['references/steps.md', 'feat: add steps for reviews'],
    ['scripts/run.py', 'fix: read empty files'],
  ]) {
    files({ [path]: 'a = 1\n' });
    git('add', '-A');
    const { status, output } = git('commit', '-m', message);
    assert.equal(status, 0, output);
  }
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
  assert.match(refused.output, /style is "loose"/);
  assert.equal(solo('nothing').status, 1);
});

test('mistakes in the settings of a check are said all at once', () => {
  config(`{
    commitMessage: { rule: {}, rules: { 'type-enum': 'x', 'body-empty': [3, 'alway'] }, ignores: 'wip', plugins: 5 },
    secrets: { ignored: ['*.md'], patterns: { 'GitHub tokn': false, 'Acme key': 'acme' } },
    debug: { patterns: { mine: { files: '*.js' } } },
    todos: { pattern: 'LATER' },
    lockfile: 'yes',
    text: { files: '*.md', checks: { times: { level: 'warning' } } },
    branch: { allow: ['main', 5, ''] },
    conflicts: new Map([['ignore', []]]),
    staged: { '*.js': ['eslint', 5], '*.css': { title: 'x' } },
    prePush: ['npm test', { files: '*.js' }, ''],
    history: { merges: 'warning' },
    release: { kinds: { features: 'feat' }, message: 'Release' },
  }`);
  const { status, output } = solo('pre-commit');
  assert.equal(status, 1);
  const said = output.replace(/\s+/g, ' ');

  for (const mistake of [
    'unknown key: commitMessage.rule (known: style, extends, rules, ',
    'commitMessage.rules["type-enum"] is "x", not a list such as [2, "always"] or a function',
    'commitMessage.rules["body-empty"][0] is 3, not 0, 1, or 2',
    'commitMessage.rules["body-empty"][1] is "alway", not "always" or "never"',
    'commitMessage.plugins is 5, not a string, a list of names and plugins, or an object with rules',
    'conflicts is an object of another kind, not true, false, or an object with settings',
    'branch.allow[2] is "", not a glob or a regular expression',
    'staged["*.css"].task is undefined, not a function',
    'commitMessage.ignores is "wip", not a list of functions',
    'unknown key: secrets.ignored (known: ignore, files, patterns)',
    'secrets.patterns has nothing named GitHub tokn (known: private key, ',
    'secrets.patterns["Acme key"] is "acme", not a regular expression or false',
    'debug.patterns.mine needs pattern',
    'todos.pattern is "LATER", not a regular expression',
    'lockfile is "yes", not true, false, or an object with settings',
    'text.files is "*.md", not a list of globs',
    'text.checks.times.level is "warning", not "stop", "warn", or false',
    'branch.allow[1] is 5, not a glob or a regular expression',
    'staged["*.js"][1] is 5, not a command, a function, or a list of commands',
    'prePush[1] needs run',
    'prePush[2] is "", not a command or an object with settings',
    'history.merges is "warning", not "stop", "warn", or false',
    'release.kinds.features is "feat", not a list of strings',
    'release.message is "Release", not a function',
  ]) {
    assert.ok(said.includes(mistake), `${mistake}\nin: ${output}`);
  }
});

test('the settings of a promise are checked too, and an instance of a class is no config', () => {
  config(`Promise.resolve({ fileSize: 'big' })`);
  assert.match(solo('pre-commit').output, /fileSize is "big"/);
  config(`(async () => ({ commitMessage: false, fileSize: '5 MB' }))()`);
  assert.equal(solo('pre-commit').status, 0);
  config(`new (class { get fileSize() { return 'big'; } })()`);
  assert.match(solo('pre-commit').output, /solo\.config\.js must export a plain object by default/);
});

test('every setting passes in each form it has', () => {
  config(`{
    commitMessage: {
      style: 'strict', extends: [], plugins: [], ignores: [() => false], defaultIgnores: true, helpUrl: '', $schema: 'x', parserPreset: Promise.resolve({}),
      rules: { 'type-enum': [0], 'type-case': [2, 'always', 'lower-case'], 'body-empty': () => [0] },
    },
    secrets: { ignore: ['*.md'], files: ['*.key'], patterns: { 'GitHub token': false, 'Acme key': /acme/ } },
    conflicts: { ignore: [] },
    debug: { patterns: { 'console.log': false, a: /a/, b: { files: '*.js', pattern: /b/ }, c: { files: ['*.js'], pattern: /c/ } } },
    todos: { pattern: /LATER/, issue: /#/ },
    whitespace: { trailing: false, finalNewline: true, eol: false },
    fileNames: false,
    fileSize: { max: 5000 },
    lockfile: undefined,
    author: { emails: ['*@example.com', /@x/] },
    text: {
      style: 'basic', files: ['*.md'], english: ['*.en.md'], textlintrc: false,
      checks: { times: true, ok: 'warn', days: false, months: { ignore: ['x', /y/] }, own: { pattern: /q/, message: 'x', replace: 'y', level: 'warn' } },
    },
    branch: { allow: ['main', /^x/], add: ['y'], words: 5, forks: false },
    staged: {
      '*.none': 'a', '*.no': ['a', () => 'b', ['c', () => 'd']], '*.not': () => ['a'], '*.nil': { title: 'a', task: () => {}, enabled: true },
    },
    prePush: ['a', { run: 'b', files: 'x', in: ['y'] }],
    remember: true,
    protect: { branches: ['main'], direct: true },
    history: { merges: 'warn', unfinished: false, messages: 'stop', unsigned: false, unverified: false, branches: 'stop', pattern: /x/, main: ['main'], ignore: [] },
    tags: { message: /x/, signed: true, version: false, name: true, keep: true, commit: true, verify: false },
    pullRequest: true,
    output: 'all',
    commit: { types: { feat: 'new' }, body: false, breaking: true, issue: true },
    release: { kinds: { features: ['feat'] }, message: () => 'x', prefix: '', notes: { feat: 'Added', docs: false }, verbs: { add: false, drop: 'Gone' } },
  }`);
  assert.equal(solo('pre-commit').status, 0, solo('pre-commit').output);

  for (const other of [
    `{ commitMessage: { extends: 'x' }, fileSize: '2 KB', prePush: { run: 'a' }, staged: () => [], text: { english: true } }`,
    `{ commitMessage: false, fileSize: 5000, prePush: false, staged: false, tags: { message: false }, release: { verbs: true } }`,
  ]) {
    config(other);
    assert.doesNotMatch(solo('pre-commit').output, /mistake/);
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

test('an install takes out what an earlier version wrote for AI agents, and nothing else', () => {
  const text =
    '<!-- solo:start, written by "solo agents" from solo.config.js -->\n## Commit messages\n<!-- solo:end -->\n';
  const ours = (/** @type {string} */ agent) => ({
    type: 'command',
    command: `node -e "import(require.resolve('@tedem/solo/guard'))" ${agent} before`,
  });
  const theirs = { type: 'command', command: 'echo mine' };
  const json = (/** @type {object} */ value) => `${JSON.stringify(value, null, 2)}\n`;
  const exclude = read('.git/info/exclude');
  const shared = json({ version: 1, hooks: { preToolUse: [ours('cursor')] } });
  const own = json({ hooks: { PreToolUse: [{ hooks: [theirs] }], Stop: [] } });

  // In the repository, so it is for the people there to change.
  files({ 'GEMINI.md': text, '.cursor/hooks.json': shared });
  git('add', '-A');
  git('commit', '-q', '-m', 'x');
  write('.git/info/exclude', `${exclude}# solo agents:start\n/AGENTS.md\n/docs/ai.md\n# solo agents:end\n/mine\n`);
  files({
    'AGENTS.md': text,
    'CLAUDE.md': `# Mine\n\n${text}`,
    'docs/ai.md': text,
    '.claude/settings.local.json': json({
      permissions: { allow: ['Bash(ls:*)'] },
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [ours('claude'), theirs] }],
        Stop: [{ hooks: [ours('claude')] }],
      },
    }),
    '.codex/hooks.json': json({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [ours('codex')] }] } }),
    '.github/hooks/solo.json': json({ version: 1, hooks: { PreToolUse: [ours('copilot')] } }),
    '.gemini/settings.json': own,
    'node_modules/.cache/solo/a-b-main-CONTRIBUTING.md': 'Rules\n',
  });

  for (const time of ['the first time', 'the second time']) {
    const { status, output } = solo('install');
    assert.equal(status, 0, time);
    assert.equal(output, '', time);

    for (const gone of ['AGENTS.md', 'docs', '.codex', '.github', 'node_modules/.cache/solo']) {
      assert.ok(!existsSync(join(dir, gone)), `${gone}, ${time}`);
    }

    assert.equal(read('CLAUDE.md'), '# Mine\n');
    assert.deepEqual(JSON.parse(read('.claude/settings.local.json')), {
      permissions: { allow: ['Bash(ls:*)'] },
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [theirs] }] },
    });
    assert.equal(read('.gemini/settings.json'), own);
    assert.equal(read('GEMINI.md'), text);
    assert.equal(read('.cursor/hooks.json'), shared);
    assert.equal(read('.git/info/exclude'), `${exclude}/mine\n`);
  }
});

test('a config that still has agents says what to do', () => {
  config('{ agents: true }');
  assert.equal(solo('install').status, 0, 'an install goes on');
  const { status, output } = solo('pre-commit');
  assert.equal(status, 1);
  assert.match(output, /✕ Solo has no setting for agents anymore\. Take it out of solo\.config\.js\n/);
});

test('a CommonJS project has its config in an .mjs file', () => {
  write('package.json', '{ "type": "commonjs" }\n');
  assert.match(solo('init').output, /✓ solo\.config\.mjs  added, /);
  assert.equal(git('commit', '-q', '--allow-empty', '-m', 'Added').status, 1);
  assert.match(solo('init').output, /solo\.config\.mjs  already there/);
  write('solo.config.js', read('solo.config.mjs'));
  assert.match(solo('pre-commit').output, /Rename it to\s+solo\.config\.mjs/);
});

test('in a folder below the config, Solo says where to run', () => {
  config('{ secrets: true }');
  mkdirSync(join(dir, 'docs/api'), { recursive: true });
  const below = (/** @type {string} */ command) =>
    run(process.execPath, [
      '-e',
      `process.chdir('docs/api'); process.argv.push('solo', '${command}'); import('${pathToFileURL(BIN).href}')`,
    ]);
  const { status, output } = below('pre-commit');
  assert.equal(status, 1);
  assert.match(output, /solo\.config\.js is in a folder above this one\. Run Solo there:/);
  write('docs/api/solo.config.js', 'export default { commitMessage: false };\n');
  assert.equal(below('pre-commit').status, 0, 'a folder may have its own');
});

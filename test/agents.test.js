// What AI agents read: their files, and the shared rules.
import assert from 'node:assert/strict';
import { existsSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BIN, PACKAGE, config, dir, files, git, read, run, solo, write } from './repository.js';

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

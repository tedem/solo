// What stops a command of an AI agent.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { PACKAGE, config, dir, env, files, git, read, run, solo, write } from './repository.js';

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

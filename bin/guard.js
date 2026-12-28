#!/usr/bin/env node
// AI agents run this before each command, with the command on standard input. Code 2 stops it, and the agent reads why.
// Agents other than Claude Code also run it when a tool showed something, so that Solo knows what they read. It loads
// little, since it runs often; a mistake in the config stops nothing here.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { commits, foldersOf, hasLimits, isGuarded, pushes, skipsHooks, turnsSigningOff } from '../src/guard.js';

const [agent = 'claude', moment = 'before'] = process.argv.slice(1).filter((one) => !one.endsWith('guard.js'));
const input = JSON.parse(readFileSync(0, 'utf8'));
const session = input.session_id ?? input.conversation_id ?? '';

/** What the tool gets. Some agents give it as JSON in a string. */
function given() {
  const { tool_input: one } = input;

  return (typeof one === 'string' ? JSON.parse(one) : one) ?? {};
}

/**
 * Whether a command does this in the repository of the project, or in a folder that can't be told. Another repository
 * has rules of its own.
 *
 * @param {string} line @param {import('../src/guard.js').Look} look @param {string} cwd
 */
async function isHere(line, look, cwd) {
  const { askGit } = await import('../src/git.js');
  /** @param {string} folder */
  const repositoryOf = (folder) => askGit('-C', folder, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const ours = repositoryOf('.');

  return foldersOf(line, look, cwd).some((folder) => ['', ours].includes(repositoryOf(folder)));
}

/** @param {string} reason */
function stop(reason) {
  const text = `Solo: ${reason}`;
  console.error(text);

  // These two read the reason here instead.
  if (agent === 'cursor') {
    console.log(JSON.stringify({ permission: 'deny', user_message: text, agent_message: text }));
  } else if (agent === 'copilot') {
    console.log(JSON.stringify({ permissionDecision: 'deny', permissionDecisionReason: text }));
  }

  process.exitCode = 2;
}

/** Goes to the top of the project, and reads its config. */
async function configHere() {
  if (process.env.CLAUDE_PROJECT_DIR) {
    process.chdir(process.env.CLAUDE_PROJECT_DIR);
  } else {
    const { askGit } = await import('../src/git.js');
    process.chdir(askGit('rev-parse', '--show-toplevel') || '.');
  }

  const { readConfig } = await import('../src/config.js');

  return readConfig();
}

/** The rules the agent didn't read. @param {string} guide */
async function unread(guide) {
  if (agent !== 'claude') {
    const { unshownRules } = await import('../src/shown.js');

    return unshownRules(agent, session, guide);
  }

  const { transcript_path: transcript } = input;

  // Without a transcript, nobody can tell what was read.
  if (!transcript || !existsSync(transcript)) {
    return { own: '', linked: [] };
  }

  const { unreadRules } = await import('../src/reading.js');
  // A subagent has a transcript of its own, beside that of the conversation.
  const own = input.agent_id && `${transcript.replace(/\.jsonl$/, '')}/subagents/agent-${input.agent_id}.jsonl`;

  return own && existsSync(own) ? unreadRules(own, guide, true) : unreadRules(transcript, guide);
}

/** Why a commit message has to wait, or an empty string. @param {import('../types/index.js').SoloConfig} config */
async function readFirst(config) {
  const { guideOf } = await import('../src/agents.js');
  const guide = guideOf(config);

  if (guide === '') {
    return '';
  }

  const { own, linked } = await unread(guide);
  const how =
    agent === 'claude'
      ? 'from the first line to the last with the Read tool, in parts where it is long'
      : `from the first line to the last in the terminal, in parts of 200 lines at most, such as with "sed -n '1,200p'", since a long output is cut off`;
  const reasons = [
    own && `${own} wasn't read in full since the person's last message: Read it ${how}.`,
    linked.length > 0 &&
      `The rules it links to weren't read in full in this conversation, or have changed since: Read ${linked.join(' and ')} ${how}.`,
  ].filter(Boolean);

  return reasons.length === 0
    ? ''
    : `The rules come before a commit message. ${reasons.join(' ')} Where a rule sends you to another section or file, read that and do what it says. Then read the message yourself, line by line against the rules, and correct it. Only after that check it with Solo.`;
}

async function before() {
  const { command = '', working_directory: folder, dir_path: directory = folder } = given();
  const line = String(command);
  const found = skipsHooks(line);
  const unsigned = turnsSigningOff(line);

  if (!found && !unsigned && !pushes(line) && !commits(line)) {
    return;
  }

  const cwd = resolve(input.cwd ?? '.', directory ?? '.');
  const config = await configHere();

  if (!isGuarded(config)) {
    return;
  }

  if (found) {
    stop(
      `The hooks aren't skipped here, and this does so with ${found}. Run it without that, and correct what the hooks refuse. If they have to be skipped, ask the person to run the command.`,
    );
  } else if (unsigned && hasLimits(config) && (await isHere(line, 'unsign', cwd))) {
    stop(
      `An agent doesn't turn signing off here, and this does so with ${unsigned}. Run it without that. When signing fails, leave the changes staged and give the person the command.`,
    );
  } else if (pushes(line) && hasLimits(config)) {
    stop("An agent doesn't push here. Give the person the command, and say what the push contains.");
  } else if (commits(line) && (await isHere(line, 'commit', cwd))) {
    const reason = await readFirst(config);

    if (reason) {
      stop(reason);

      if (agent !== 'claude') {
        const { note } = await import('../src/shown.js');
        note(agent, session, { is: 'refused' });
      }
    }
  }
}

/** Notes what happened between two commands. */
async function between() {
  const config = await configHere();
  const { guideOf } = await import('../src/agents.js');
  const guide = guideOf(config);

  if (!isGuarded(config) || guide === '') {
    return;
  }

  const { note, noteShown } = await import('../src/shown.js');

  if (moment === 'after') {
    noteShown(agent, session, input.tool_response ?? input.tool_result ?? input.tool_output, guide);
  } else {
    note(agent, session, { is: moment === 'summary' ? 'summary' : 'turn' });
  }
}

// Cursor runs the hooks of Claude Code too, beside its own.
if (agent !== 'claude' || !input.cursor_version) {
  await (moment === 'before' ? before() : between());
}

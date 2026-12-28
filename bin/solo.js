#!/usr/bin/env node
import {
  agents,
  check,
  commit,
  commitMsg,
  init,
  install,
  preCommit,
  prePush,
  release,
  rules,
  text,
} from '../src/commands.js';
import { heading, problem, VERSION } from '../src/output.js';

const USAGE = `solo <command>

  init          add solo.config.js and the prepare script, and install the hooks
  install       point Git at the hooks and write what AI agents read; the prepare script runs this
  commit        write a commit message step by step, then commit
  release       show the next version, its tag message and notes
                (--next, --message, or --notes for one of them alone)
  check         run the checks for commits already made, as in a CI
                (--from <commit>, --to <commit>)
  text          check the Markdown and text files of the project, or those named
                (--fix to correct what can be corrected)
  agents        tell AI agents how commit messages are written here, in AGENTS.md
  rules         fetch the newest shared rules that CONTRIBUTING.md links to
  commit-msg    check a commit message: a file, standard input, or commitlint's options
  pre-commit    run the quick checks and the commands for the staged files
  pre-push      check the branches and tags, and run the commands that must pass before a push
`;

/** @type {Record<string, (args: string[]) => number | Promise<number>>} */
const COMMANDS = {
  init,
  install,
  commit,
  release,
  check,
  text,
  agents,
  rules,
  'commit-msg': commitMsg,
  'pre-commit': preCommit,
  'pre-push': prePush,
};

// npm says what it runs and advertises itself; only its errors are of use here.
process.env.npm_config_loglevel ??= 'error';
process.env.npm_config_update_notifier ??= 'false';

const [name = '--help', ...args] = process.argv.slice(2);

if (name === '--help' || name === '-h') {
  console.log(USAGE);
} else if (name === '--version' || name === '-v') {
  console.log(VERSION);
} else if (Object.hasOwn(COMMANDS, name)) {
  try {
    process.exitCode = await COMMANDS[name](args);
  } catch (error) {
    console.error(`${heading()}${problem(error instanceof Error ? error.message : String(error))}\n`);
    process.exitCode = 1;
  }
} else {
  console.error(`${heading()}${problem(`there is no command "${name}"`)}\n\n${USAGE}`);
  process.exitCode = 1;
}

#!/usr/bin/env node
// Claude Code runs this before each command, with the command on standard input. Code 2 stops it, and Claude reads
// why. It loads little, since it runs often; a mistake in the config stops nothing here.
import { readFileSync } from 'node:fs';
import { readConfig } from '../src/config.js';
import { isGuarded, skipsHooks } from '../src/guard.js';

const { tool_input: input } = JSON.parse(readFileSync(0, 'utf8'));
const found = skipsHooks(input?.command ?? '');

if (found && isGuarded(await readConfig(process.env.CLAUDE_PROJECT_DIR))) {
  console.error(
    `Solo: the hooks are not skipped here, and this does so with ${found}. Run it without that, and correct what the hooks refuse. If they have to be skipped, ask the person to run the command.`,
  );
  process.exitCode = 2;
}

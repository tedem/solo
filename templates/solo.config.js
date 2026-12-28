// The settings of Solo for this project: Change, remove, or add what you like.
// A check that isn't here doesn't run. All of them: https://github.com/tedem/solo#configure
import { defineConfig } from '@tedem/solo';

export default defineConfig({
  // ─── The commit message ──────────────────────────────────────────────────────────────────────
  commitMessage: {
    // 'conventional', 'radar', or 'strict'. To go without the check: `commitMessage: false`.
    style: 'strict',
    rules: {
      // Where your code is, when it isn't a Laravel app: `feat` and `fix` need a change there.
      // 'type-fits-files': [2, 'always', { add: { app: ['src/**'] } }],
      // Names to spell as you do.
      // 'names-spelled-by-makers': [2, 'always', { add: ['YourApp'] }],
      // Any rule can be turned off. All of them: https://github.com/tedem/commitlint-plugin-radar#rules
      // 'one-change': [0],
    },
  },

  // ─── Before each commit ──────────────────────────────────────────────────────────────────────
  secrets: true, // no keys, tokens, passwords, or .env files
  conflicts: true, // no conflict markers left behind
  fileSize: '5 MB', // no larger files
  lockfile: true, // the lock file goes with package.json or composer.json
  // debug: true, // no console.log, dd(), and the like left behind
  // todos: true, // no TODO without an issue, such as "TODO: #12"
  // whitespace: true, // no spaces at the end of a line, no Windows line ends
  // fileNames: true, // no two names that differ only in capitals
  // author: true, // an author's address that is set, not made up
  // text: { style: 'strict' }, // one writing style in Markdown and text files; plain mistakes are found without it
  // branch: true, // main, or a name such as feat/dark-theme

  // Commands for the staged files, by pattern.
  // staged: {
  //   '*.js': 'eslint --fix',
  //   '*.php': 'vendor/bin/pint',
  // },

  // ─── Before each push ────────────────────────────────────────────────────────────────────────
  // Commands that must pass, in order.
  // prePush: ['npm test'],
  // remember: true, // one that passed doesn't run again for the same commit
  // protect: true, // no push straight to main
  // history: true, // no merges, "wip", unsigned commits, or refused messages
  // tags: true, // version tags are signed, and their message is "Release 1.2.0"
  // output: 'all', // show what the commands print when they pass, too

  // ─── In a CI, with `solo check` ─────────────────────────────────────────────────────────────
  // pullRequest: true, // the title of a pull request, the commit message after a squash merge

  // ─── AI agents ───────────────────────────────────────────────────────────────────────────────
  // They read CONTRIBUTING.md before a commit message. Each install writes AGENTS.md and the
  // like on this computer, and Git leaves them out. Agents such as Claude Code and Codex can't
  // commit before they have read the rules, and they can't skip the hooks.
  // { guard: false } leaves them with the text alone.
  // Only the agents you use: { use: ['claude'] }, with one or more of 'claude', 'codex', 'gemini',
  // 'copilot', and 'cursor'.
  agents: true, // all of them
});

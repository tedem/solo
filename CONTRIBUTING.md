# Contributing

The [shared contributing rules](https://github.com/tedem/.github/blob/main/CONTRIBUTING.md) hold here: signing, commit messages, writing style, types, branches, pull requests, and releases. This file adds only what this package needs.

## Setup

You need [Node.js](https://nodejs.org) 22.22.1 or newer, and Git.

```bash
npm install
```

`npm install` also sets up the Git hooks, which run Solo itself:

- **pre-commit:** runs the quick checks: secrets, conflict markers, debug leftovers, tasks without an issue, whitespace, file names, large files, the author's address, the lock file, and the name of the branch. Then it formats the staged files and runs the linter on them with `vp check --fix`, and looks for mistakes in the texts.
- **commit-msg:** checks the message.
- **pre-push:** stops a push that rewrites `main`, looks for merges, unfinished or unsigned commits, and refused messages, checks the name, the message, and the signature of a version tag, then runs the formatting and lint check, the type check, and the tests. A command that passed for a commit doesn't run again for it. Skip once with `git push --no-verify`.

`npm install` writes the hooks to `.solo/_/`, the text for Claude Code to `CLAUDE.md`, and the settings that have it ask Solo before each command to `.claude/settings.local.json`. None of them is in the repository. To work with another agent, add it to `use` in `solo.config.js`.

The hooks run `bin/solo.js` from the working tree, so each commit is checked by the code as it is now. When that code doesn't run at all, neither do the hooks: Commit the repair with `git commit --no-verify`.

- `npm test`: the tests, with Node's own test runner. They run Solo in throwaway repositories, as a person would. The files run at the same time, and the tests in a file one after another. A new test goes in the file of its subject, and a file that takes much longer than the others is split.
- `npm run check`: the formatting and the linter; `npm run check:fix` corrects what it can.
- `npm run types:check`: the type check of the JSDoc in `src/` and the types in `types/`.

To try a change in another project before a release, pack it and install the file there:

```bash
npm pack
npm install --save-dev ../solo/tedem-solo-0.1.0.tgz  # in the other project
npm run prepare
```

## Project structure

```text
bin/solo.js                The `solo` command: picks the command and prints its errors
bin/guard.js               What AI agents ask before each command, unless `agents.guard` is `false`
src/
  commands.js              What each command does
  project.js               What `solo init` finds in a project: its code, its tests, and its commands
  hooks.js                 Writes the script of each hook, and points Git at them
  config.js                Reads `solo.config.js`
  commitlint.config.js     `commitMessage` in commitlint's own terms, with the styles
  message-report.js        What commitlint found, in Solo's words, and how to solve it
  checks.js                The quick checks before a commit
  text.js                  Which texts are checked, and what is said of them
  text-checks.js           The checks of texts, by name: patterns of its own, and the rules of radar's preset
  textlint.js              Runs textlint with these checks, or with a project's own config
  commit.js                `solo commit`: asks for the message step by step
  release.js               `solo release`, and the check of version tags
  agents.js                `solo agents`: what AI agents read before a commit message or a text
  agent-hooks.js           The settings that have AI agents ask `bin/guard.js`
  guard.js                 Whether a command commits, pushes, turns signing off, or skips the hooks, and in which folder
  reading.js               The rules a project links to, and whether Claude Code read them all, from its transcript
  shown.js                 Whether another agent read them all, from what its tools showed
  history.js               Whether the commits of a push leave a clean history
  push.js                  What a push brings: protected branches, and the commands for what changed
  passed.js                The commands of `prePush` that passed, for `remember`
  range.js                 The commits `solo check` looks at
  git.js                   Runs Git and returns what it prints
  staged.js                Runs lint-staged for `staged`
  reports.js               Reads the problems out of what PHPStan, TypeScript, Vitest, and Pest print
  output.js                How everything looks in the terminal
vite.config.js             The formatting and the linter, for `vp check`
templates/solo.config.js   What `solo init` fits to a project and puts there; the one at the top is for this repository only
types/index.d.ts           The types of `solo.config.js`
test/
  repository.js            The throwaway repository of each test, and what the tests do there
  setup.test.js            How Solo comes into a project
  output.test.js           What Solo prints, and what it shows of the commands it runs
  agents.test.js           What AI agents read: their files, and the shared rules
  guard.test.js            What stops a command of an AI agent
  messages.test.js         Commit messages: the check, and `solo commit`
  styles.test.js           The rules for messages: the styles, and what a project changes in them
  types.test.js            Which type of message fits a commit
  commits.test.js          The other checks before a commit
  check.test.js            `solo check`
  pushes.test.js           Pushes: their commands, protected branches, and the history
  releases.test.js         Version tags, and `solo release`
  texts.test.js            The checks of texts
.github/assets/            The social preview
```

## Code

- **One config file:** Everything a project sets goes in `solo.config.js`. A new setting comes with its types in `types/index.d.ts`, tests, and its place in `README.md`. A key Solo doesn't know stays an error.
- **Simple output:** A check that passes prints one line. One that fails prints what is wrong and, where it is known, how to solve it, and nothing else, unless `output` asks for more. All of it goes through `src/output.js`, in plain words, without the names of the tools inside.
- **Nothing lost:** `solo init` keeps the files and settings that are there, and a failed check leaves the person's work and message as they were.
- **Few dependencies:** What Node.js can do needs no package. Every dependency is installed in each project that uses Solo.
- **Every system:** Hooks are plain `sh`, which Git brings to Windows too. Nothing else may count on a shell or on `/` in paths.

## Commit messages

Solo checks its own commits with the `strict` style. `solo.config.js` tells `type-fits-files` where this repository keeps its files. To check a message before staging, name the files of the commit:

```bash
echo "fix: keep colors in hook output" | COMMIT_FILES="src/output.js test/setup.test.js" node bin/solo.js commit-msg
```

A verb the rules don't know is added in `solo.config.js` (`subject-starts-with-verb`, `add`) in the commit that first needs it.

### Choosing the type

The shared rules decide. Here, "whoever uses the project" is someone whose project runs Solo:

- A new command, setting, or check is `feat`. So is a new or clearer message: What Solo prints is part of what it does.
- Solo passed what it should stop, stopped what it should pass, or said something untrue: `fix`.
- A new version of commitlint, lint-staged, textlint, or radar is `build`. When it changes what Solo accepts or does, the body says so.
- A removed or renamed command or setting, a file in `.solo/` that has to change, or a newer Node.js is breaking, since a project has to act on it.

## Releases

The release commit changes only the `version` in `package.json` and `package-lock.json`. `node bin/solo.js release` shows the next version, the tag message, and the notes. Read the notes over before using them: A subject is written for whoever reads the code.

The package on npm is published by the owner from the tagged commit; `prepublishOnly` runs the type check and the tests first:

```bash
npm publish
```

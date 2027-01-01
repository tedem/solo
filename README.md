# Solo

![Solo: Git hooks, commit messages, and staged files in one package. Three purple circles overlap, with one check mark where they meet, above the label "git commit"](.github/assets/social-preview.png)

[![Node.js](https://img.shields.io/badge/Node.js-22.22.1+-5fa04e?logo=nodedotjs&logoColor=fff)](https://nodejs.org/)
[![commitlint](https://img.shields.io/badge/commitlint-21.x-d99a00?logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjZmZmIiBzdHJva2Utd2lkdGg9IjIuNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIj48cGF0aCBkPSJNNCA0aDE2djEySDEwbC02IDV6TTkgMTBsMiAyIDQtNCIvPjwvc3ZnPg%3D%3D)](https://commitlint.js.org/)
[![commitlint-plugin-radar](https://img.shields.io/badge/commitlint--plugin--radar-0.3.x-248a3d)](https://github.com/tedem/commitlint-plugin-radar)
[![lint-staged](https://img.shields.io/badge/lint--staged-17.x-e8590c?logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjZmZmIiBzdHJva2Utd2lkdGg9IjIuNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIj48cGF0aCBkPSJNOCAzaDhsNCA0djEwSDh6TTQgOHYxM2gxMSIvPjwvc3ZnPg%3D%3D)](https://github.com/lint-staged/lint-staged)
[![License](https://img.shields.io/badge/License-MIT-155dfc?logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjZmZmIiBzdHJva2Utd2lkdGg9IjIuNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIj48cGF0aCBkPSJNMTIgM3YxOE03IDIxaDEwTTQgN2gxNk00IDdsLTIgN2g1ek0yMCA3bC0zIDdoNXoiLz48L3N2Zz4%3D)](LICENSE)

Git hooks, commit message checks, and staged file checks in one package, with one config file.

Solo runs your Git hooks itself and brings together [commitlint](https://commitlint.js.org/), [lint-staged](https://github.com/lint-staged/lint-staged), [textlint](https://textlint.org), and radar, for [commit messages](https://github.com/tedem/commitlint-plugin-radar) and for [texts](https://github.com/tedem/textlint-rule-preset-radar). A project installs Solo alone and sets all of them in `solo.config.js`.

## Install

```bash
npm install --save-dev @tedem/solo
npx solo init
```

`init` adds what is missing and keeps what is there:

- `solo.config.js`, [the settings](templates/solo.config.js) with a comment for each, yours to change. `init` looks at the project first: It writes down where your code and tests are, and proposes the commands you have, such as `npm test`, in comments. The quick checks are on (`solo.config.mjs` where `package.json` says `"type": "commonjs"`).
- the `prepare` script `solo install`

Only these two go to the repository. Each `npm install` runs the script, which writes the hooks to `.solo/_/` on that computer, where Git leaves them out.

To update Solo, install the new version, and then run the script yourself, since npm doesn't run it on an install that names a package:

```bash
npm install --save-dev @tedem/solo@latest
npm run prepare
```

The hooks are then those of the new version.

Up to version 0.6.0, Solo also wrote files for AI agents. When you come from there, take `agents` out of `solo.config.js`. `npm run prepare` then takes out what Solo wrote on that computer: its text in `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md`, and its hooks in the settings of the agents. What you wrote there stays, and so does a file that is in the repository: Delete the part between `solo:start` and `solo:end` there yourself.

It needs Node.js 22.22.1 or newer, and `solo.config.js` beside `package.json` at the top of the repository.

## Configure

```js
// solo.config.js
import { defineConfig } from '@tedem/solo';

export default defineConfig({
  commitMessage: {
    style: 'strict',
    rules: {
      'type-fits-files': [2, 'always', { add: { app: ['src/**'] } }],
      'subject-starts-with-verb': [2, 'always', { add: ['deprecate'] }],
    },
  },
  secrets: true,
  conflicts: true,
  fileSize: '5 MB',
  lockfile: true,
  branch: true,
  staged: {
    '*.js': 'eslint --fix',
    '*.rs': 'rustfmt --edition 2024',
  },
  prePush: ['npm run types:check', 'npm test'],
  tags: true,
});
```

Each part is an option of its own. A check that isn't in the file doesn't run, except for the commit message and plain mistakes in texts:

| Key                 | What it does                                                                                                                                                                               | Unless set   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ |
| `commitMessage`     | Checks the message of each commit. `false` turns it off                                                                                                                                    | On, `strict` |
| `secrets`           | Stops a commit that adds a key, a token, a password, or a file such as `.env`                                                                                                              | Off          |
| `conflicts`         | Stops a commit with conflict markers left in it                                                                                                                                            | Off          |
| `invisible`         | Stops a commit that adds characters to code that can't be seen, or that show it in another order than it runs                                                                              | Off          |
| `debug`             | Stops a commit that adds `console.log`, `debugger`, `dd()`, `dbg!`, and the like                                                                                                           | Off          |
| `todos`             | Stops a commit that adds a `TODO`, `FIXME`, or `HACK` without an issue, such as `TODO: #12`                                                                                                | Off          |
| `whitespace`        | Stops a commit that adds spaces at the end of a line, Windows line ends, or a file without a last newline                                                                                  | Off          |
| `fileNames`         | Stops a commit with a name that Windows can't store, such as `aux.js` or `a:b.js`, or with two that differ only in capitals, which macOS and Windows take for one                          | Off          |
| `fileSize`          | Stops a commit with a file over this size                                                                                                                                                  | Off          |
| `lockfile`          | Stops a commit that changes the dependencies in `package.json` or `composer.json` without the lock file, or with one that doesn't fit                                                      | Off          |
| `author`            | Stops a commit with an author's address made up from the name of the computer, or not among yours                                                                                          | Off          |
| `text`              | Checks what a commit adds to Markdown and text files: [plain mistakes](#check-your-texts), such as "the the", and a writing style if you choose it. `false` turns it off                   | On, `basic`  |
| `branch`            | Stops a commit on a branch with another name than `main`, `master`, or one such as `feat/dark-theme` or `release/1.4.0`                                                                    | Off          |
| `staged`            | Runs commands for the staged files before each commit, as [lint-staged takes them](https://github.com/lint-staged/lint-staged#configuration)                                               | Off          |
| `prePush`           | Runs one command, or several in order, before each push, except one that only deletes, and stops at the first that fails                                                                   | Off          |
| `remember`          | Doesn't run a command of `prePush` [again for the same commit](#push-the-same-commit-again)                                                                                                | Off          |
| `protect`           | Stops a push straight to `main` or `master`, and one that rewrites or deletes them                                                                                                         | Off          |
| `history`           | Looks at the commits of a push: merges, unfinished commits, unsigned ones, refused messages, and branches left out                                                                         | Off          |
| `tags`              | Stops a push of a version tag that isn't signed, or whose message isn't [the one of the release](#releases), or that isn't the version in `package.json`, `composer.json`, or `Cargo.toml` | Off          |
| `pullRequest`       | Has [`solo check`](#check-in-a-ci) look at the title of a pull request too, which a squash merge makes the commit message                                                                  | Off          |
| `commit`, `release` | What `solo commit` asks, and what `solo release` shows                                                                                                                                     |              |
| `output`            | Which of the commands in `staged` and `prePush` show what they print: those that `failed`, or `all`                                                                                        | `failed`     |

A name Solo doesn't know, or a value it can't use, is an error, in the settings of a check too. A mistake then doesn't turn a check off unseen.

`commitMessage.style` is one of:

| Style          | Rules                                                                                                                                                                                                                                                       |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conventional` | [Conventional Commits](https://www.conventionalcommits.org/)                                                                                                                                                                                                |
| `radar`        | The same, and [the general rules of radar](https://github.com/tedem/commitlint-plugin-radar#rules): The type fits the changed files, the subject starts with a verb, names keep their spelling, a breaking change has a `BREAKING CHANGE:` footer, and more |
| `strict`       | Every rule of radar, [its writing style](https://github.com/tedem/commitlint-plugin-radar#writing-style), a header of at most 50 characters without the `(#12)` of a squash merge, a body wrapped at 72, and a warning for a scope                          |

The rules of radar know the folders of a Laravel app. In any other project, `solo init` finds the folders of your code, and those of skills with a `SKILL.md`, and names them in `type-fits-files`; add a new one there, or a `feat` or `fix` that changes only that folder is refused. In a project without code yet, `init` leaves the rule off, for you to turn on later.

In every style, the footer of a breaking change is `BREAKING CHANGE: ...`: Without its colon or its capitals nobody reads it as one, and `solo release` would count a smaller change. The rule is Solo's own, `breaking-change-form`.

To go without the rules of radar, choose `conventional`. To go without one of them, turn it off with `[0]`, or make it a warning with `1`. To use another set of rules, name it in `extends`, as commitlint does: It takes the place of the style, or goes over one you name too. Other commitlint plugins go beside Solo's: Install the package and name it, or write the rule in the file:

```js
commitMessage: {
  style: 'conventional',
  plugins: [
    'commitlint-plugin-example',
    { rules: { 'has-ticket': ({ raw }) => [/ABC-\d+/.test(raw), 'name the ticket, such as ABC-12'] } },
  ],
  rules: {
    'has-ticket': [2, 'always'],
    'header-max-length': [2, 'always', 72],
    'subject-case': [0],
  },
},
```

The options you give a rule take the place of the ones the style gives it. In `strict`, two rules have some, so keep them when you add your own:

```js
rules: {
  'code-in-backticks': [2, 'always', { more: true, names: { NEWS: 'NEWS.md' } }],
  'header-length': [2, 'always', { max: 72 }],
},
```

A length you set for `header-max-length`, commitlint's own rule, still counts: `strict` then leaves out `header-length`.

Beside `style`, it takes commitlint's own settings: `rules`, `plugins`, `extends`, `ignores`, and the rest.

These messages pass as they are, since nobody writes them:

- `fixup!`, `squash!`, and `amend!`, which are joined later
- that of a merge, as Git, GitHub, and others write it, when the commit is one
- "Merged PR 12: ..." of Azure DevOps and "Merged in ..." of Bitbucket, on a commit that is made already
- `Revert "..."` of `git revert` and the version alone of `npm version`, except in `strict`, where they are `revert: ...` and `chore: release ...`

`git revert` runs the hook for the message only after a conflict. Otherwise `strict` refuses its commit later: with `history` at the push, or in `solo check`. `defaultIgnores: true` brings back the longer list of commitlint, which goes by the first words alone, and `false` leaves no message out.

### Skip a rule once

A rule can be wrong about one message. Name it in `COMMIT_SKIP`, and the other rules still hold; the name is at the end of each problem. This works for the rules of radar and Solo's own, not for commitlint's, such as `header-max-length`. Several names are separated by commas, and `all` skips every rule of radar and of Solo:

```bash
COMMIT_SKIP=code-in-backticks git commit
```

With `history: true`, the push looks at the message again, so it needs the same variable: `COMMIT_SKIP=code-in-backticks git push`.

### Make the checks your own

In place of `true`, each check takes settings:

```js
export default defineConfig({
  secrets: {
    ignore: ['test/fixtures/**'],
    files: ['*.credentials'],
    patterns: { 'Acme key': /acme_[a-z0-9]{32}/, 'Google key': false },
  },
  conflicts: { ignore: ['*.md'] },
  invisible: { ignore: ['dist/**'] },
  debug: {
    ignore: ['scripts/**'],
    patterns: { 'console.log': false, inspect: { files: '**/*.php', pattern: /\binspect\(/ } },
  },
  todos: { pattern: /\b(TODO|LATER)\b/, issue: /ABC-\d+/ },
  whitespace: { eol: false, ignore: ['vendor/**'] },
  fileNames: { windows: false, ignore: ['legacy/**'] },
  fileSize: { max: '10 MB', ignore: ['*.psd'] },
  lockfile: { ignore: ['examples/**'] },
  author: { emails: ['*@example.com'] },
  branch: { allow: ['main', 'release/*', /^[A-Z]+-\d+$/] },
  protect: { branches: ['main', 'release/*'], direct: true },
  history: { merges: 'warn', branches: false },
  tags: { signed: false, message: /^Release \d/ },
  commit: { types: { feat: 'something new', fix: 'a repair' }, body: false },
  release: { prefix: 'v', notes: { docs: 'Documentation', perf: 'Faster' } },
});
```

A pattern set to `false` takes one of Solo's own away, in `secrets` and in `debug`. A line that only looks like a secret passes with `solo-allow` in it, such as in a comment.

`secrets` and `conflicts` also read files that Git shows only as binary, up to 50 MB each: One zero byte is enough for that, or a line in `.gitattributes`. Among the bytes of a picture or a program, only keys and tokens of a known form count, and a conflict only with both of its markers.

The hook of a commit can be skipped, and `git rebase`, `git cherry-pick`, and some tools don't run it. So `secrets`, `conflicts`, and `author` look at the commits of a push once more, before they leave.

`secrets` finds the keys and tokens of well-known services by their form, and two kinds of password by where they stand:

| Name                    | Finds                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| `address with password` | `postgres://name:password@host`, unless the host is this computer or one for examples, such as `example.com`  |
| `password or key`       | A value that looks random, given to a name that ends in `password`, `secret`, `token`, `api_key`, or the like |

Values read from elsewhere, such as `process.env.DB_PASSWORD`, and examples, such as `your-password-here`, pass, and so do keys that are made to be seen, such as `pk_live_...`. A password made of words, such as `sunshine2024`, passes too, and so may a short random one: It doesn't replace care.

`conflicts` also finds a conflict that is half solved, with only `=======` or `|||||||` left. In texts, such as Markdown, these may be a heading or a table, and pass, and so does a heading of up to seven letters in a comment or a text of several lines in a program.

`invisible` finds the characters that turn the direction of a text, in every file, and those that can carry a hidden text, and in code also others that can't be seen, such as U+200B. Soft hyphens (U+00AD) pass. What Arabic, Hebrew, Persian, and other scripts need is left alone, and so are emoji.

`fileNames` also stops a name over 255 bytes, which Linux can't store. With `windows: false`, names that only Windows can't store pass.

`lockfile` compares `package-lock.json` and `composer.lock` with the dependencies of the project. Of the lock files of pnpm, Yarn, and Bun, it only looks at whether they are in the same commit.

`debug` looks for these, and passes a line that is a comment as a whole:

| Files                               | Leftovers                                                                                                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JavaScript, TypeScript, Vue, Svelte | `console.log` (and `debug`, `dir`, `table`, `trace`), `debugger`. In `.mjs` and `.cjs` files, `bin/` and `scripts/`, only `debugger`, since scripts print |
| Tests in them                       | `.only` in all its forms, `fit` and `fdescribe`, and `page.pause()` and `cy.pause()`                                                                      |
| PHP and Blade                       | `dd`, `dump` (and `var_dump`), `ray`                                                                                                                      |
| Rust                                | `dbg!`                                                                                                                                                    |
| Python                              | `breakpoint` (and `set_trace` of any debugger, `pu.db`, `debugpy.breakpoint`)                                                                             |
| Ruby                                | `binding.pry` (and `binding.irb`, `binding.break`, `byebug`, `debugger`), and in specs `fit` and `fdescribe`                                              |
| Go                                  | `runtime.Breakpoint()`                                                                                                                                    |
| C#                                  | `Debugger.Break()` and `Debugger.Launch()`                                                                                                                |
| Dart                                | `debugger()`                                                                                                                                              |
| Swift                               | `Self._printChanges()` and `Self._logChanges()`                                                                                                           |

### Check your texts

Solo looks at the Markdown and text files of a commit with [textlint](https://textlint.org), which comes with it. Only the lines the commit adds count, as they are staged. Without a setting, it finds what is always a mistake:

| Check           | Finds                                                                                                                      |
| --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `repeatedWords` | "the the", "a a", "an an", "and and", "our our", "your your", and "their their", in English texts. "Had had" is left alone |
| `invisible`     | Invisible characters, such as a zero-width space. Those that emoji and other scripts need are left alone                   |
| `control`       | Control characters, such as those a terminal leaves in a copied text                                                       |
| `broken`        | The sign that stands where a letter was lost                                                                               |

To hold your texts to one writing style too, choose `strict`:

```js
text: { style: 'strict' },
```

It brings the rules of [`@tedem/textlint-rule-preset-radar`](https://github.com/tedem/textlint-rule-preset-radar#rules), which explains each with examples. Nothing has to be installed for them. A certain mistake stops the commit, and a guess only warns:

| Checks                                                                                                                                                                                 | When found |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| The parts of [`writing-style`](https://github.com/tedem/textlint-rule-preset-radar#writing-style), each by its own name: `times`, `days`, `contractions`, `dashes`, `quotes`, and more | Stops      |
| `americanEnglish`, `namesSpelledByMakers`, `turkishComma`                                                                                                                              | Stops      |
| `serialComma`, `numbersInWords`, `capitalAfterColon`, `joinedSentences`, `quotationMarks`, `possessives`, `listItemPeriods`, `headingCapitals`, `figureAtStart`                        | Warns      |

Most of them read American English only. Turkish texts get `turkishComma`, `headingCapitals`, `capitalAfterColon`, and `quotes`, and texts in other languages only `quotes`.

All of it can be changed:

```js
text: {
  style: 'strict',
  checks: {
    contractions: false,
    ellipses: 'warn',
    ok: { ignore: ['Okay Studio'] },
    company: { pattern: /\bacme\b/, message: 'the company is "ACME",', replace: 'ACME' },
  },
  files: ['*.md', '*.mdx'],
  ignore: ['CHANGELOG.md'],
  english: ['docs/en/**'],
},
```

- `checks`: `false` turns one off, `'warn'` only says it, and `true` adds one to `basic`. A check with a `pattern` is your own.
- `files` and `ignore`: which files are checked. Unless set, `*.md`, `*.markdown`, and `*.txt`.
- `english`: which of them are in American English. Unless set, Solo tells it by the name of a file, such as `README.tr.md` or `docs/tr/`, and by its words. In other languages it checks only characters, and with `strict` also what the house style has for them.

Code, web addresses, quotations, and words in italics are left alone. So is a line with `solo-allow` in it, such as in a comment: `<!-- solo-allow -->`. For a longer passage, use the comments of textlint, each with an empty line around it:

```md
<!-- textlint-disable -->

This passage shows what not to write, e.g. this.

<!-- textlint-enable -->
```

A text in another encoding than UTF-8 can't be read, and Solo warns of it.

To check all texts, not only what a commit adds, run `npx solo text`, or name files and folders after it. With `--fix`, it corrects what it can. To have that done before each commit, add it to `staged`: `'*.md': 'solo text --fix'`.

**A project with its own `.textlintrc`** has made its choice, so Solo adds nothing to it. With `text: true`, Solo runs the rules named there, and only those; you install them yourself, and Solo tells you the command when one is missing. With a `style` or `checks`, Solo's own checks run beside them. `textlintrc` names another file, and `textlintrc: false` leaves it out.

### Name branches

With `branch: true`, a branch is `main`, `master`, or one of these:

| Form                                                   | Example                         |
| ------------------------------------------------------ | ------------------------------- |
| A commit type and a short name in lowercase            | `feat/dark-theme`               |
| `release/` or `hotfix/`, and the version without a `v` | `release/1.4.0`, `hotfix/1.4.1` |
| What a tool or GitHub names by itself                  | `dependabot/npm_and_yarn/vite`  |

A push that makes a branch is held to the same names, except those in `ignore` of [`history`](#push-a-clean-history), such as `backup/**`.

These settings change it:

```js
branch: {
  words: 5,
  add: ['wip/*'],
  forks: false,
},
```

- `words`: the most words a short name may have. An issue number in front doesn't count: `fix/12-login-redirect`. With it, dates, dots, underscores, and names that say nothing, such as `feat/new`, are refused too.
- `add`: more names. `allow` takes the place of all of Solo's own instead.
- `forks`: `false` lets a pull request from a fork keep its branch name in [`solo check`](#check-in-a-ci), since the branch goes away on merging.

`protect` with `direct: true` lets a push go straight to the branch, and still keeps its history.

### Push a clean history

With `history: true`, a push is checked before it leaves. Only commits no remote has are looked at, so what is pushed already stays as it is. It makes no difference whether a branch, a tag, or another ref takes them there.

| Setting      | Finds                                                                                          | Unless set |
| ------------ | ---------------------------------------------------------------------------------------------- | ---------- |
| `merges`     | Merge commits, which split the history in two lines                                            | `stop`     |
| `unfinished` | First lines such as `fixup! ...`, `wip`, or `fix: tmp`; `pattern` is for your own              | `stop`     |
| `messages`   | Messages `commitMessage` refuses, which got past the hook                                      | `stop`     |
| `unsigned`   | Commits without a signature                                                                    | `stop`     |
| `unverified` | Commits whose signature Git can't verify here, because it's bad or its key isn't known         | `false`    |
| `branches`   | On a push of `main` or `master`: other branches with commits it leaves out, except `backup/**` | `warn`     |

Each is `stop`, `warn` (it is said, and the push goes on), or `false`. `main` names other main branches, and `ignore` the branches that may stay behind.

## Several packages in one repository

A command in `prePush` can run only for what changed. `in` runs it in each folder with a change, and `files` runs it once when one of the files changed:

```js
prePush: [
  { run: 'npm test', in: 'packages/*' },
  { run: 'composer test', files: ['app/**', 'tests/**'] },
  'npm run lint',
],
```

`solo.config.js` stays at the top of the repository.

## Push the same commit again

A version tag pushed after its branch, or a push tried again after the network failed, runs the commands of `prePush` on a commit they passed for. With `remember: true` they don't run again:

```text
✓ npm run lint  passed before
✓ npm test      passed before
```

A command runs again when the commit, the command, the installed packages, or Node.js is another, and whenever there are changes that aren't committed. One that failed always runs again. `solo check` runs them all.

Leave it off when a command depends on something else, such as a database, a service, the date, an environment variable, or a file Git leaves out, such as `.env`: Solo doesn't see a change there. To run one again, type it yourself.

## Check in a CI

Hooks can be skipped. `solo check` runs the same checks for commits already made: each message, what each commit adds, the texts, the name of the branch, and the commands of `prePush`. In a merge, it looks for secrets and conflict markers that are in none of the merged branches. It finds the commits of a pull request, a merge queue, or a push by itself in GitHub Actions and GitLab CI; elsewhere it takes those the remote doesn't have. Commits that the main branch already has don't count again when they are merged into another one. In another CI, name the commit before the first one with `--from`. Without it, Solo checks a branch from where it left the main one. Where the clone doesn't tell, it checks none, and says so. A new branch counts from where it left the main one, and so does one whose commits a forced push replaced. When the main branch itself is replaced, all of its commits count. Without a new commit, as for a tag on the main branch, only the commands run, and all of them; so they do after the first push of the main branch in a child pipeline of GitLab, which can't be told from a schedule. When some of the commits are missing from the clone, it stops and says so.

```yaml
# .github/workflows/solo.yml
on: [push, pull_request]

jobs:
  solo:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npx solo check
```

Name the commits yourself with `--from` and `--to`, such as `npx solo check --from v1.2.0`.

A squash merge makes one commit of a pull request, and proposes its title as the message. With `pullRequest: true`, `solo check` holds the title to the rules of `commitMessage` too, with the files of the whole pull request. The number GitHub adds, such as `(#12)`, doesn't count toward the 50 characters of `strict`; it does in `header-max-length`, which the other styles use. In GitLab it reads the title of the merge request. For a title that is changed later, have GitHub run the check again:

```yaml
on:
  push:
  pull_request:
    types: [opened, synchronize, reopened, edited]
```

In the settings of the repository on GitHub, let squash merges take the title of the pull request. A message changed by hand while merging isn't seen before it is merged.

## Write a commit step by step

```bash
npx solo commit
```

It asks for the type, the subject, the reason, and what breaks, checks the message, and commits. With the `strict` style, a `revert` also asks for the hash of the commit it takes back, and a breaking change has its `BREAKING CHANGE:` footer without a `!` before the colon. With `commit: { issue: true }`, it asks for the issue too, and writes `Closes: #12`. What follows the command goes to `git commit`, such as `npx solo commit -a`.

## Releases

```bash
npx solo release
```

It reads the commits since the last version tag and shows the next version, the tag message, and the notes. It changes nothing: The tag and the release stay yours to make. For a script, `--next`, `--message`, and `--notes` print one of them alone:

```bash
npx solo release --notes > notes.md
```

The next version follows the commits:

| Commits                                         | From `1.4.2` | Before `1.0.0`, from `0.4.2` |
| ----------------------------------------------- | ------------ | ---------------------------- |
| A breaking change                               | `2.0.0`      | `0.5.0`                      |
| `feat`                                          | `1.5.0`      | `0.5.0`                      |
| `fix`, `perf`, `revert`                         | `1.4.3`      | `0.4.3`                      |
| Only others, such as `docs`, `refactor`, `test` | No release   | No release                   |

The first release takes the version in `package.json`, or `0.1.0` where there is none or it is `0.0.0`.

They are counted from the last full version: After `1.5.0-beta.1`, the next one is `1.5.0`, with everything since `1.4.2`. A change that a later commit takes back before the release doesn't count, and neither does that `revert`. Solo knows it by the `Refs: <hash>` footer, or by the words Git writes itself.

After the first release, a version that another branch has a tag for, such as that of a hotfix, is left out: The next free one takes its place. When the tag is on a later commit of the same branch, `solo release` says so and stops.

The tag message is `Release 1.5.0`. The notes have a heading for each kind of change, "Breaking changes" first, then "Added", "Changed", and "Fixed", and end with the "Full Changelog" link on GitHub.

A `feat` may also remove something. With `verbs: true`, its first word decides: "remove" goes under "Removed", "deprecate" under "Deprecated", and "change", "rename", and the like under "Changed", in the order of [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). An object adds verbs of your own: `verbs: { retire: 'Removed' }`. "Security" is left to you, since a subject alone doesn't say it.

With the `strict` style, `solo release` also shows the commands for the release commit, `chore: release 1.5.0`, and for the push of both.

To write the message your own way, give `release.message` a function. It gets the `version`, the `kinds` of change (`features`, `changes`, `fixes`), the `types` of the commits, and whether the release is the `first` or `breaking`:

```js
release: {
  message: ({ version, first, kinds }) => (first ? 'First version' : `Version ${version}: ${kinds.join(' + ')}`),
},
```

`solo release` then shows your message, and `tags` expects it. To allow any text of one form, set a pattern instead: `tags: { message: /^Version \d/ }`.

Types of your own count in a release once `release.kinds` names them, and `release.notes` gives each its heading:

```js
release: {
  kinds: { features: ['feat', 'new'], changes: ['perf'], fixes: ['fix'], docs: ['docs'] },
  notes: { new: 'Added', docs: 'Documentation' },
},
```

With `tags: true`, a push of a tag with another message stops, with the command that makes it right. More can be asked of a tag, each only when you set it:

```js
tags: {
  name: true,
  keep: true,
  commit: true,
  verify: true,
},
```

- `name`: A tag with a version in it is named `v1.5.0`, not `1.5.0` or `v1.5`. A regular expression is for names of your own.
- `keep`: A version tag that is on the remote is never moved or deleted.
- `commit`: The tag is on the commit `chore: release 1.5.0`. A scope and the `(#12)` of a squash merge are fine.
- `verify`: Git can verify the signature, as with `git verify-tag`. For an SSH key, that needs `gpg.ssh.allowedSignersFile`.

## Hooks

Solo runs its hooks by itself, so a project needs no files for them. To run something of your own, add a shell script named after any [Git hook](https://git-scm.com/docs/githooks) to `.solo/`, and commit it. One named `commit-msg`, `pre-commit`, or `pre-push` takes the place of Solo's, so call Solo in it:

```sh
# .solo/pre-push
echo "Pushing to $2"
solo pre-push
```

Git clients that don't read your shell profile may need the path of a tool. Add it on your computer, for all projects:

```sh
# ~/.config/solo/init.sh
export PATH="$HOME/.cargo/bin:$PATH"
```

Each worktree of the repository (`git worktree add`) has the same hooks, and reads its own `solo.config.js` and `.solo/`. Where its packages aren't installed yet, a commit or a push stops and says so. After you move or rename the folder of the project, run `npm install` again: Git has the full path of the hooks.

Skip the hooks once with `git commit --no-verify` or `git push --no-verify`, or with `SOLO=0` before the command.

## What it prints

One line for each check that passes:

```text
$ git commit -m "feat: add dark theme"

  ● Solo

  ✓ Staged files    2 commands, 194ms
  ✓ Commit message  feat: add dark theme
```

For a check that doesn't pass, what is wrong and how to go on:

```text
$ git commit -m "feat: add a dark theme."

  ● Solo

  ✓ Staged files    2 commands, 197ms
  ✕ Commit message  2 problems

    ✕ leave out the period at the end subject-full-stop
    ✕ leave out articles (a, an, the), here "a": "add dark theme."
      subject-no-articles

    Edit and commit again:
      git commit -e -F .git/COMMIT_EDITMSG
```

The output of a command is shown only when it fails, without progress bars and the lines npm and Composer add. The problems PHPStan and TypeScript find, and the tests that fail in Vitest and Pest, are listed the way Solo lists its own, with the file and the line above each. To see all of it as it is, test results included, set `output: 'all'` in `solo.config.js`, or ask for it once:

```bash
SOLO_OUTPUT=all git push
```

The time a check took is green under a second, and yellow from there on. Colors follow the terminal, and `NO_COLOR` turns them off.

## Check a message by hand

```bash
echo "feat: add dark theme" | npx solo commit-msg
echo "fix: keep theme on reload" | COMMIT_FILES="src/theme.js" npx solo commit-msg
npx solo commit-msg --last
```

## Move from husky, commitlint, and lint-staged

1. Install Solo and run `npx solo init`. A `prepare` script that is only `husky` becomes `solo install`.
2. Move the rules of `commitlint.config.js` under `commitMessage`, the commands of `lint-staged.config.js` under `staged`, and those of `.husky/pre-push` under `prePush`. Other lines of your hooks go to files of the same names in `.solo/`.
3. Delete `.husky/`, `commitlint.config.js`, and `lint-staged.config.js`, and uninstall what Solo brings:

   ```bash
   npm uninstall husky lint-staged @commitlint/cli @commitlint/config-conventional @tedem/commitlint-plugin-radar
   ```

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains the setup, the commit messages, and the releases.

## License

[MIT](LICENSE)

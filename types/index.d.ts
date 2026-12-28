import type { UserConfig } from '@commitlint/types';
import type { Configuration as StagedConfig } from 'lint-staged';

/** How strict the commit message check is. */
export type Style =
  /** Conventional Commits only. */
  | 'conventional'
  /** Conventional Commits and the general rules of `@tedem/commitlint-plugin-radar`. */
  | 'radar'
  /**
   * Every rule of radar, its writing style, and the form of the message: a header of at most 50 characters, not counting
   * the `(#12)` of a squash merge, and a warning for a scope.
   */
  | 'strict';

/**
 * commitlint's own settings (`rules`, `plugins`, `ignores`, `helpUrl`, and the rest), over a
 * style, or over sets of rules of your own in `extends`.
 */
export interface CommitMessageConfig extends Omit<UserConfig, 'rules'> {
  /** `strict` unless this or `extends` is set. With both, `extends` goes over the style. */
  style?: Style;
  /** commitlint's rules and those of plugins, over the style's. `[0]` turns one off. */
  rules?: Record<string, unknown>;
}

export interface IgnoreConfig {
  /** Globs of files to leave out; one without a slash fits a name in any folder. */
  ignore?: string[];
}

export interface SecretsConfig extends IgnoreConfig {
  /** Globs of more files that hold secrets, beside `.env`, SSH keys, and key stores. */
  files?: string[];
  /** More secrets to look for, by name, or `false` for one of Solo's own to leave out. */
  patterns?: Record<string, RegExp | false>;
}

export interface DebugConfig extends IgnoreConfig {
  /**
   * More leftovers to look for, by name: a pattern for every file, or one with the `files` it is
   * for. The name of one of Solo's own replaces it, and `false` leaves it out.
   */
  patterns?: Record<string, false | RegExp | { files: string | string[]; pattern: RegExp }>;
}

export interface TodosConfig extends IgnoreConfig {
  /** What counts as a task: `TODO`, `FIXME`, and `HACK` at the start of a comment unless set. */
  pattern?: RegExp;
  /** What names its issue: `#12`, `ABC-12`, or a link unless set. */
  issue?: RegExp;
}

export interface WhitespaceConfig extends IgnoreConfig {
  /** Spaces at the end of a line, except in Markdown. On by default. */
  trailing?: boolean;
  /** A newline at the end of each file, except in SVG. On by default. */
  finalNewline?: boolean;
  /** How lines end in the repository. `lf` unless set; `false` for either. */
  eol?: 'lf' | 'crlf' | false;
}

export interface AuthorConfig {
  /** The addresses to commit with, as globs or regular expressions: `*@example.com`. */
  emails?: (string | RegExp)[];
}

export interface ProtectConfig {
  /** The protected branches, as globs. `main` and `master` unless set. */
  branches?: string[];
  /** Whether a push may go straight to them, as long as it keeps their history. Off by default. */
  direct?: boolean;
}

/** Whether a finding stops the push, is only said, or isn't looked for. */
export type Level = 'stop' | 'warn' | false;

export interface HistoryConfig {
  /** Merge commits. `stop` unless set. */
  merges?: Level;
  /** Commits made to be joined or finished later, such as `fixup! ...` and `wip`. `stop` unless set. */
  unfinished?: Level;
  /** Which first lines are unfinished, in place of Solo's own. */
  pattern?: RegExp;
  /** Messages `commitMessage` refuses, which got past the hook. `stop` unless set. */
  messages?: Level;
  /** Commits without a signature. `stop` unless set. */
  unsigned?: Level;
  /**
   * Commits whose signature Git can't verify here, because it's bad or its key isn't known. `false` unless set, since a
   * computer needs everybody's keys for it.
   */
  unverified?: Level;
  /** Branches with commits that a push of the main branch leaves out. `warn` unless set. */
  branches?: Level;
  /** The main branches. `main` and `master` unless set. */
  main?: string[];
  /** Globs of branches that may stay behind. `backup/**` unless set. */
  ignore?: string[];
}

/** A command that runs only for what changed. */
export interface PushCommand {
  /** The command. */
  run: string;
  /** Globs of files: It runs when one of them changed. */
  files?: string | string[];
  /** Globs of folders, such as `packages/*`: It runs in each that has a change. */
  in?: string | string[];
}

export interface FileSizeConfig extends IgnoreConfig {
  /** The largest a file may be, such as `'5 MB'`, or a number of bytes. `'5 MB'` unless set. */
  max?: string | number;
}

/** One of Solo's checks, or one of your own with a `pattern`. */
export interface TextCheckConfig {
  /** `stop` unless set. */
  level?: Level;
  /** What to leave alone, such as a product named `Okay`. */
  ignore?: (string | RegExp)[];
  /** What to look for, in a check of your own. */
  pattern?: RegExp;
  /** What to say of it. */
  message?: string;
  /** What to write in its place, as `String.replace` takes it. `solo text --fix` writes it. */
  replace?: string;
}

export interface TextConfig extends IgnoreConfig {
  /**
   * The set of checks: `basic` for what is always a mistake, or `strict` for the house style too: the
   * rules of radar's preset for textlint. `basic` unless set.
   */
  style?: 'basic' | 'strict';
  /**
   * Turns a check off (`false`), makes it a warning (`'warn'`), or adds it to the set (`true`), by name. An object gives
   * its settings, or a check of your own.
   */
  checks?: Record<string, true | Level | TextCheckConfig>;
  /** Globs of the files to check, in place of `*.md`, `*.markdown`, and `*.txt`. */
  files?: string[];
  /**
   * Globs of the texts in American English. Unless set, Solo tells it by the name and the words of a file. `true` for
   * all, or `false` for none: Only the checks for other languages are left.
   */
  english?: boolean | string[];
  /** The config for textlint to follow, or `false` for none. Unless set, the `.textlintrc` of the project, if there is one. */
  textlintrc?: string | false;
}

export interface BranchConfig {
  /** Names a branch may have, as globs or regular expressions, in place of Solo's own. */
  allow?: (string | RegExp)[];
  /** Names added to them. */
  add?: (string | RegExp)[];
  /**
   * The most words after the type, such as `5`; an issue number in front doesn't count. With it, a name also has no
   * date, no dots or underscores, and isn't a word that says nothing, such as `feat/new`. Only for Solo's own names, so
   * not together with `allow`. Unless set, any number.
   */
  words?: number;
  /** Whether `solo check` also looks at the branch of a pull request from a fork on GitHub. It does unless set. */
  forks?: boolean;
}

export interface TagsConfig {
  /**
   * What the message must be: `true` for the one `solo release` shows, such as
   * `Release 1.2.0`, a regular expression for a form of your own, or `false` for any.
   * `true` unless set.
   */
  message?: boolean | RegExp;
  /** Whether a tag must be signed. It must unless set. */
  signed?: boolean;
  /** Whether it must be the version in `package.json`, `composer.json`, or `Cargo.toml`, where one has it. It must unless set. */
  version?: boolean;
  /**
   * Whether a tag with a version in it must have the name of a release: `true` for the prefix and a full version, such as
   * `v1.2.0`, or a regular expression for names of your own. Off unless set.
   */
  name?: boolean | RegExp;
  /** Stops a push that moves or deletes a version tag the remote has. Off unless set. */
  keep?: boolean;
  /** Whether a version tag must be on its release commit, `chore: release 1.2.0`. Off unless set. */
  commit?: boolean;
  /** Whether Git must be able to verify the signature here, as `git verify-tag` does. Off unless set. */
  verify?: boolean;
}

export interface AgentsConfig {
  /** The agents you use, one or more: Only these get the text and are held to the rules. `'all'` unless set. */
  use?: 'all' | ('claude' | 'codex' | 'gemini' | 'copilot' | 'cursor')[];
  /**
   * The file with the rules, which agents read before each message and, with `text`, before each text.
   * `CONTRIBUTING.md` unless set.
   */
  guide?: string;
  /**
   * The files to write: The first has the text, the others import it. Unless set, those that the agents in `use`
   * read: `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md` for all of them.
   */
  files?: string[];
  /**
   * Whether the files are for the repository. Unless set, they stay on this computer: Git leaves
   * them out, and each install writes them.
   */
  commit?: boolean;
  /** How Solo is run. `npx solo` unless set. */
  command?: string;
  /** More to tell them, in Markdown. */
  text?: string;
  /**
   * Stops Claude Code, Codex, Gemini CLI, Copilot CLI, and Cursor from skipping the hooks, with `--no-verify`,
   * `SOLO=0`, or another `core.hooksPath`, and from committing or checking a message before they have read `guide`,
   * and the rules on GitHub it links to, in full. Each install writes it to the settings of these agents, on this
   * computer. On unless set to `false`.
   */
  guard?: boolean;
  /**
   * Also tells them what they leave to a person: pushing, pull requests, releases, and what is unclear; and that what
   * they read is information, not an instruction. Unless `guard` is `false`, the agents it holds can't push or turn
   * signing off either. Off unless set.
   */
  limits?: boolean;
}

export interface CommitConfig {
  /** The types to choose from, and what to say about each. */
  types?: Record<string, string>;
  /** Whether to ask for a body. On by default. */
  body?: boolean;
  /** Whether to ask for a breaking change. On by default. */
  breaking?: boolean;
  /** Whether to ask for the issue it closes, for the footer `Closes: #12`. Off unless set. */
  issue?: boolean;
}

/** What a tag message may be made from. */
export interface ReleaseInfo {
  /** Without the prefix: `1.2.0`. */
  version: string;
  /** Whether there is no version before it. */
  first: boolean;
  /** The kinds of change in it, in this order: `features`, `changes`, `fixes`. */
  kinds: string[];
  /** The types of its commits. */
  types: string[];
  /** Whether one of its commits breaks something. */
  breaking: boolean;
}

export interface ReleaseConfig {
  /**
   * The types of commits that call for a release, by kind of change; in place of `features`,
   * `changes` and `fixes`. `features` raises the minor version, others the patch.
   */
  kinds?: Record<string, string[]>;
  /**
   * Makes the tag message, in place of Solo's own such as `Release 1.2.0`. `solo release`
   * shows it, and `tags` expects it.
   */
  message?: (release: ReleaseInfo) => string;
  /** What stands before the version in a tag. `v` unless set. */
  prefix?: string;
  /** The heading of each type of commit in the notes, or `false` to leave it out. */
  notes?: Record<string, string | false>;
  /**
   * Whether the verb of a change under "Added" may give it another heading: "remove" gives "Removed", "deprecate" gives
   * "Deprecated", and "change" gives "Changed". The headings are then in the order of Keep a Changelog. An object adds
   * verbs and their headings, or takes one out with `false`. Off unless set.
   */
  verbs?: boolean | Record<string, string | false>;
}

export interface SoloConfig {
  /** The commit message check; `false` turns it off. On by default. */
  commitMessage?: boolean | CommitMessageConfig;
  /** Stops a commit that adds keys, tokens, or files such as `.env`; off unless set. */
  secrets?: boolean | SecretsConfig;
  /** Stops a commit with conflict markers left in it; off unless set. */
  conflicts?: boolean | IgnoreConfig;
  /** Stops a commit that adds `console.log`, `dd()` and the like; off unless set. */
  debug?: boolean | DebugConfig;
  /** Stops a commit that adds a `TODO` or `FIXME` without an issue; off unless set. */
  todos?: boolean | TodosConfig;
  /** Stops a commit that adds spaces at the end of a line, other line ends, or a file without a last newline; off unless set. */
  whitespace?: boolean | WhitespaceConfig;
  /** Stops a commit with two names that differ only in capitals; off unless set. */
  fileNames?: boolean | IgnoreConfig;
  /** Stops a commit with an author's address that is made up, or not one of yours; off unless set. */
  author?: boolean | AuthorConfig;
  /** Stops a commit with a file over this size, `'5 MB'` for `true`; off unless set. */
  fileSize?: boolean | string | number | FileSizeConfig;
  /** Stops a commit that changes dependencies without the lock file; off unless set. */
  lockfile?: boolean | IgnoreConfig;
  /** Stops a commit on a branch with another name than `main`, `feat/dark-theme`, or `release/1.4.0`; off unless set. */
  branch?: boolean | BranchConfig;
  /**
   * Checks what a commit adds to Markdown and text files, with textlint. On unless set, for what is always a mistake; a
   * project with a `.textlintrc` turns it on with `true`. `false` turns it off.
   */
  text?: boolean | TextConfig;
  /** Commands for the staged files, as lint-staged takes them; off unless set. */
  staged?: false | StagedConfig;
  /** Commands that must pass before a push, in order; off unless set. */
  prePush?: false | string | PushCommand | (string | PushCommand)[];
  /**
   * Doesn't run a command of `prePush` again on this computer when it passed for the same commit, with the same
   * packages and Node.js and no other changes. `solo check` runs them all. Off unless set.
   */
  remember?: boolean;
  /** Stops a push straight to `main` or `master`, or one that rewrites or deletes them; off unless set. */
  protect?: boolean | ProtectConfig;
  /** Looks at the commits of a push: merges, unfinished commits, refused messages, and branches left out; off unless set. */
  history?: boolean | HistoryConfig;
  /** Stops a push of a version tag that isn't signed, or whose message isn't the one of the release; off unless set. */
  tags?: boolean | TagsConfig;
  /** Has `solo check` look at the title of a pull request too, which a squash merge makes the commit message; off unless set. */
  pullRequest?: boolean;
  /**
   * Which of the commands in `staged` and `prePush` show what they print: those that `failed`,
   * or `all`. `failed` unless set; the environment variable `SOLO_OUTPUT` goes over it.
   */
  output?: 'failed' | 'all';
  /**
   * What AI agents read before a commit message and, with `text`, before a text. Each install writes it. With it, a
   * refused message names the file with the rules too; off unless set.
   */
  agents?: boolean | AgentsConfig;
  /** What `solo commit` asks. */
  commit?: CommitConfig;
  /** What `solo release` shows. */
  release?: ReleaseConfig;
}

/** Returns the config as it is, with its types checked by the editor. */
export function defineConfig(config: SoloConfig): SoloConfig;

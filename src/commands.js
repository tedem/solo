import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { text as readAll } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import picomatch from 'picomatch';
import { branchName, checksOfCommits, OF_PUSH, quickChecks } from './checks.js';
import { commitStepByStep } from './commit.js';
import { foundConfig, newConfig, readConfig, showsAll } from './config.js';
import { sourcesOf } from './diff.js';
import { ADD_AGAIN, amendsLast, askGit, envOfCommands, git, parentsOf, rebaseFrom } from './git.js';
import { checkSkip, withoutConflicts, writtenMessage } from './message.js';
import { checkCommits, historySettings, newCommits, openBranches } from './history.js';
import { installHooks } from './hooks.js';
import { removeLeftovers } from './leftovers.js';
import { COMMIT, HEADED, MESSAGE_FILE, REFUSED_ONLY, SUBJECT } from './message-report.js';
import {
  alreadyHeaded,
  block,
  count,
  good,
  isHeaded,
  print,
  problem,
  progress,
  reported,
  roomInBlock,
  row,
  suggest,
  tidy,
} from './output.js';
import { passedBefore } from './passed.js';
import { fitted } from './project.js';
import { checkProtected, commandsFor, filesBetween, pushedFiles, readPushed } from './push.js';
import { namedRange, readPullRequest, readRange, squashed } from './range.js';
import { checkTags, release as showRelease } from './release.js';
import { readReport } from './reports.js';
import { runStaged } from './staged.js';
import { allTexts, changedTexts, checkTexts, fixTexts, readTexts, textPaths } from './text.js';

/** What `init` fits to a project and puts there, for the people there to change. Solo's own settings are another file. */
const STARTER_CONFIG = new URL('../templates/solo.config.js', import.meta.url);

/** The room for what `init` names. */
const SETUP = 'solo.config.mjs'.length;

/** Points Git at the project's hooks. Run by the `prepare` script after each install. */
export function install() {
  const reason = putHooks();

  if (reason) {
    console.log(`solo: hooks not installed: ${reason}`);
  }

  return 0;
}

/** Installs the hooks, and takes out what an earlier version left. @returns {string} Why it couldn't, or nothing. */
function putHooks() {
  const reason = installHooks();

  if (!reason) {
    try {
      removeLeftovers();
    } catch (error) {
      // The hooks are there, and that is what counts.
      console.log(`solo: files for AI agents not taken out: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return reason;
}

/** Adds the config and the `prepare` script, and installs the hooks. What is already there is kept. */
export async function init() {
  if (!existsSync('package.json') || !existsSync('.git')) {
    print(
      `${problem("this isn't the top of a Git repository with a package.json", 'Go to that folder, or run "git init" and "npm init" first.')}\n`,
    );
    return 1;
  }

  const text = readFileSync('package.json', 'utf8');
  const manifest = JSON.parse(text);
  const prepare = manifest.scripts?.prepare;
  const found = foundConfig();
  const name = found || newConfig(manifest);
  let done = 'already there';

  if (!found) {
    const { text: config, note } = fitted(readFileSync(STARTER_CONFIG, 'utf8'));
    writeFileSync(name, config);
    done = `added, ${note}`;
  }

  print(row('good', name, done, SETUP));

  if (prepare === undefined || prepare === 'husky') {
    manifest.scripts = { ...manifest.scripts, prepare: 'solo install' };
    const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? '  ';
    writeFileSync('package.json', JSON.stringify(manifest, null, indent) + (text.endsWith('\n') ? '\n' : ''));
    print(row('good', 'package.json', 'prepare script set', SETUP));
  } else if (!prepare.includes('solo install')) {
    print(row('warn', 'package.json', 'prepare script kept', SETUP));
    print(`\n${problem(`Add "solo install" to it: "${prepare} && solo install"`, '', '', 'warn')}\n`);
  }

  const reason = putHooks();
  print(row(reason ? 'bad' : 'good', 'Git hooks', reason || 'installed', SETUP));

  print(
    `\n  ${reason ? 'Solve this, then run "npx solo install".' : `${good('Ready.')} Your settings are in ${name}.`}\n`,
  );

  return reason ? 1 : 0;
}

/**
 * Checks a commit message with commitlint: the file Git names, or standard input without one.
 * Options go to commitlint as they are, such as `--last`.
 *
 * @param {string[]} args
 */
export async function commitMsg(args) {
  const config = await readConfig();

  if (config.commitMessage === false) {
    return 0;
  }

  await checkSkip();
  const range = namedRange(args);

  if (range) {
    return showMessages(await checkMessages(range.commits, range.rest, true));
  }

  const file = args.length === 1 && !args[0].startsWith('-') ? args[0] : '';

  const made = args.includes('--last') || args.includes('-l') || (file !== '' && amendsMessageOnly());

  const more = {
    // Its own files are judged, not those staged or changed since.
    ...(made ? { COMMIT_REF: 'HEAD' } : {}),
    [MESSAGE_FILE]: file,
    [HEADED]: basename(file) === 'COMMIT_EDITMSG' && takeHeaded() ? '1' : '',
  };
  const message =
    file && existsSync(file)
      ? writtenMessage(file)
      : made && args.length === 1
        ? withoutConflicts(askGit('show', '-s', '--format=%B', 'HEAD'))
        : '';

  // Git makes no commit without a message, and says so itself.
  return message.trim() === '' ? runCommitlint(file ? ['--edit', file] : args, more) : runCommitlint([], more, message);
}

/**
 * Shows each message of a range, and what is wrong with it.
 *
 * @param {{ code: number, output: string }[]} reports
 */
function showMessages(reports) {
  const shown = reports.map(({ output }) => output.trimEnd()).filter(Boolean);
  const code = Math.max(...reports.map((report) => report.code));

  if (shown.length > 0) {
    // What is wrong stands apart from the lines around it.
    const lines = shown.map((output) => (output.includes('\n') ? `${output}\n` : output));
    print(`${lines.join('\n').trimEnd()}\n`);
  }

  return code;
}

/** Whether the commit being made is the last one with another message. An empty commit has a date of its own. */
const amendsMessageOnly = () =>
  !process.env.COMMIT_REF && amendsLast() && askGit('diff', '--cached', '--name-only') === '';

/** The arguments that run commitlint with Solo's config. */
function commitlint() {
  const manifest = createRequire(import.meta.url).resolve('@commitlint/cli/package.json');
  const { bin } = JSON.parse(readFileSync(manifest, 'utf8'));
  const cli = join(dirname(manifest), typeof bin === 'string' ? bin : bin.commitlint);

  return [cli, '--config', fileURLToPath(new URL('commitlint.config.js', import.meta.url))];
}

/** @param {string[]} args @param {Record<string, string>} more For its environment. @param {string} [message] */
function runCommitlint(args, more, message) {
  const { error, status } = spawnSync(process.execPath, [...commitlint(), ...args], {
    stdio: [message === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
    input: message,
    env: { ...process.env, ...more },
  });

  if (error) {
    throw error;
  }

  return status ?? 1;
}

/** Asks for a commit message step by step, then commits. @param {string[]} args For `git commit`. */
export async function commit(args) {
  const config = await readConfig();
  await checkSkip();
  const check = (/** @type {string} */ message) =>
    config.commitMessage === false
      ? 0
      : runCommitlint([], { [MESSAGE_FILE]: '', [HEADED]: '1', [REFUSED_ONLY]: '1' }, message);

  return commitStepByStep(config, check, args);
}

/** Shows the next release. @param {string[]} args */
export const release = async (args) => showRelease(await readConfig(), args);

/** Runs the quick checks, then the commands for the staged files with lint-staged. */
export async function preCommit() {
  const config = await readConfig();
  const { commitMessage, staged } = config;
  takeHeaded();

  // `solo commit` has printed the name above its questions.
  if (process.env[HEADED]) {
    alreadyHeaded();
  }

  const start = performance.now();
  const { ran, found } = quickChecks(config);

  if (found.length > 0) {
    showFound(found);
    return 1;
  }

  if (ran > 0) {
    print(row('good', 'Quick checks', `${ran} passed`, undefined, performance.now() - start));
  }

  const halfStaged = staged ? halfStagedInFirstCommit() : [];

  if (halfStaged.length > 0) {
    print(row('bad', 'Staged files', halfStaged.join(', ')));
    print(
      `\n${problem('the first commit takes whole files only', 'A command that fails could lose what isn\'t staged. Add the rest with "git add", or unstage the file.')}\n`,
    );
    return 1;
  }

  if (staged) {
    const before = askGit('write-tree');

    if (!(await runStaged(staged, showsAll(config)))) {
      return 1;
    }

    // What the commands wrote goes into the commit too.
    const { found: since } = askGit('write-tree') === before ? { found: [] } : quickChecks(config);

    if (since.length > 0) {
      showFound(since);
      return 1;
    }
  }

  // After the commands, which may have corrected a text.
  if (!(await showTexts(config, changedTexts(config)))) {
    return 1;
  }

  if (commitMessage === false) {
    if (isHeaded()) {
      print('');
    }
  } else if (isHeaded()) {
    writeFileSync(headedFile(), '');
  }

  return 0;
}

/** Says what the quick checks found. @param {ReturnType<typeof quickChecks>['found']} found @param {number} [room] */
function showFound(found, room) {
  print(row('bad', 'Quick checks', count(found.length, 'problem'), room));
  print(`\n${found.map(({ text, hint, name }) => problem(text, hint, name)).join('\n')}\n`);
}

/**
 * Checks texts, and says what is wrong in them.
 *
 * @param {import('../types/index.js').SoloConfig} config @param {import('./text.js').Text[]} files @param {number} [room]
 * @returns {Promise<boolean>} Whether it may go on.
 */
async function showTexts(config, files, room) {
  if (files.length === 0) {
    return true;
  }

  const found = await checkTexts(config, files);
  const stops = found.some((one) => one.stops);

  if (found.length === 0) {
    print(row('good', TEXTS, count(files.length, 'file'), room));
    return true;
  }

  print(row(stops ? 'bad' : 'warn', TEXTS, count(found.length, stops ? 'problem' : 'warning'), room));
  print(
    `\n${found.map(({ text, hint, name, stops }) => problem(text, hint, `text: ${name}`, stops ? 'bad' : 'warn')).join('\n')}\n`,
  );

  return !stops;
}

/** The line for what is written in Markdown and text files. */
const TEXTS = 'Texts';

/** Checks the texts of the project, or those named, as a whole. @param {string[]} args */
export async function text(args) {
  const config = await readConfig();

  if (config.text === false) {
    print(`${row('warn', TEXTS, `off in ${foundConfig()}`)}\n`);
    return 0;
  }

  // Asked for, so a config for textlint counts without a setting.
  const asked = { ...config, text: config.text ?? true };
  const unknown = args.find((arg) => arg.startsWith('-') && arg !== '--fix');

  if (unknown) {
    throw new Error(`solo text takes --fix and names of files, not ${unknown}`);
  }

  const named = args
    .filter((arg) => arg !== '--fix')
    .map((path) => relative(process.cwd(), path).split(sep).join('/') || '.');
  const missing = named.find((path) => !existsSync(path));

  if (missing !== undefined) {
    throw new Error(`there is no file ${missing}`);
  }

  const all = named.length === 0 || named.some((path) => statSync(path).isDirectory()) ? allTexts(asked) : [];
  const paths =
    named.length === 0
      ? all
      : named.flatMap((path) =>
          statSync(path).isDirectory()
            ? all.filter((one) => path === '.' || one.startsWith(`${path}/`))
            : textPaths(asked, [path]),
        );

  if (args.includes('--fix')) {
    const changed = await fixTexts(asked, paths);

    if (changed.length > 0) {
      print(row('good', 'Corrected', changed.join(', ')));
    }
  }

  const passed = await showTexts(asked, readTexts(paths));

  if (paths.length === 0) {
    print(row('good', TEXTS, 'no files to check'));
  }

  return passed ? 0 : 1;
}

/** A file that tells `commit-msg` that `pre-commit` printed Solo's name for this commit. */
const headedFile = () =>
  spawnSync('git', ['rev-parse', '--git-path', 'solo-headed'], { encoding: 'utf8' }).stdout.trim();

/** Whether it was there; it is taken away, so that it counts once. */
function takeHeaded() {
  const file = headedFile();
  const there = file !== '' && existsSync(file);

  if (there) {
    rmSync(file);
  }

  return there;
}

/**
 * The files staged in part, when the repository has no commit yet. There lint-staged has nothing
 * to go back to: When a command fails, it loses what wasn't staged.
 */
function halfStagedInFirstCommit() {
  /** @param {string[]} args */
  const git = (...args) => spawnSync('git', args, { encoding: 'utf8' });

  if (git('rev-parse', '--verify', '--quiet', 'HEAD').status === 0) {
    return [];
  }

  // Without a commit every file in the index is staged, so any change past it is half of one.
  return git('diff', '--name-only', '-z').stdout.split('\0').filter(Boolean);
}

/**
 * Checks what is pushed, then runs the commands that must pass, and stops at the first that doesn't.
 *
 * @param {string[]} args The remote and its address, when Git runs the hook.
 */
export async function prePush(args) {
  const config = await readConfig();
  const looks = OF_PUSH.some((name) => config[/** @type {'secrets'} */ (name)]);
  // Git gives the hook what is pushed; typed by hand there is nothing to read.
  const reads =
    config.tags ||
    config.protect ||
    config.history ||
    (args.length > 0 && (config.prePush || config.branch || looks)) ||
    [config.prePush].flat().some((entry) => typeof entry === 'object');
  const { SOLO_PUSHED: kept } = process.env;
  const pushed = readPushed(
    kept && existsSync(kept)
      ? readFileSync(kept, 'utf8')
      : // Read as it comes: Git may still be writing, and a read in one go would fail then.
        reads && !process.stdin.isTTY
        ? await readAll(process.stdin)
        : '',
  );
  // A command may push another project, which has an input of its own.
  delete process.env.SOLO_PUSHED;
  const { tags, found } = checkTags(config, pushed);
  const refused = checkProtected(config.protect, pushed);
  // A push that only deletes brings nothing they could look at.
  const deletes = pushed.length > 0 && pushed.every(({ id }) => id === '');
  const commands = deletes ? [] : commandsFor(config.prePush, () => pushedFiles(pushed));
  const names = wrongNames(config, pushed, args[0]);
  const fresh = config.history || looks ? newCommits(pushed, args[1] ?? args[0]) : [];
  const quick = checksOfCommits(config, looks ? sourcesOf(fresh) : [], OF_PUSH);
  const open = config.history ? openBranches(historySettings(config), pushed) : [];
  const room = roomFor([
    ...(tags.length > 0 ? ['Tags'] : []),
    ...(refused.length > 0 ? ['Protected branch'] : []),
    ...(quick.ran > 0 ? ['Quick checks'] : []),
    ...(names.length > 0 ? ['Branch name'] : []),
    ...(config.history && fresh.length + open.length > 0 ? ['Git history'] : []),
    ...commands.map(({ title }) => title),
  ]);

  for (const { title, name, problems } of [
    { title: 'Protected branch', name: 'protect', problems: refused },
    { title: 'Branch name', name: 'branch', problems: names },
    { title: 'Tags', name: 'tags', problems: found },
  ]) {
    if (problems.length > 0) {
      print(row('bad', title, count(problems.length, 'problem'), room));
      print(`\n${problems.map(({ text, hint }) => problem(text, hint, name)).join('\n')}\n`);
      return 1;
    }
  }

  if (tags.length > 0) {
    print(row('good', 'Tags', tags.join(', '), room));
  }

  if (quick.found.length > 0) {
    showFound(quick.found, room);
    print(`${howToCorrect(quick.found, fresh, pushed)}\n`);
    return 1;
  }

  if (quick.ran > 0) {
    print(row('good', 'Quick checks', count(fresh.length, 'commit'), room));
  }

  if (config.history && fresh.length + open.length > 0) {
    await checkSkip();

    if (!(await showHistory(config, fresh, open, room))) {
      return 1;
    }
  }

  const { code, gap } = await runCommands(
    commands,
    showsAll(config),
    room,
    config.remember ? passedBefore() : undefined,
  );

  if (code === 0 && commands.length + tags.length + quick.ran + (config.history ? fresh.length + open.length : 0) > 0) {
    print(`${gap}  ${good('All passed.')} Pushing...\n`);
  }

  return code;
}

/**
 * What is wrong with the names of the branches a push makes. One that a remote has is there already, and may be copied
 * to another.
 *
 * @param {import('../types/index.js').SoloConfig} config @param {import('./push.js').Pushed[]} pushed
 * @param {string} [remote] Its name or address.
 */
function wrongNames(config, pushed, remote = 'origin') {
  const { branch } = config;
  const { ignore } = historySettings(config);
  const current = askGit('symbolic-ref', '--quiet', '--short', 'HEAD');
  const there = branch ? askGit('for-each-ref', 'refs/remotes', '--format=%(refname:lstrip=3)').split('\n') : [];

  return !branch
    ? []
    : pushed
        .filter(({ id, before, ref }) => id !== '' && before === '' && ref.startsWith('refs/heads/'))
        .map(({ from, ref }) => ({
          from: /^(?:HEAD|@)$/.test(from) ? current || from : from.replace(/^refs\/heads\//, ''),
          name: ref.slice('refs/heads/'.length),
        }))
        .filter(({ name }) => !there.includes(name) && !picomatch.isMatch(name, ignore))
        .flatMap(({ from, name }) =>
          // It may be another than the one that is checked out, and have its name only there.
          branchName(
            branch,
            name,
            from === name
              ? `git branch -m ${inShell(name)} <name>`
              : `git push ${shownRemote(remote)} ${inShell(from)}:refs/heads/<name>`,
          ),
        )
        .map(({ text, hint = '' }) => ({ text, hint }));
}

/** A name as the shell takes it. @param {string} name */
const inShell = (name) => (/^[\w./:@+-]+$/.test(name) ? name : `'${name.replaceAll("'", String.raw`'\''`)}'`);

/**
 * Where a push goes, as it may be shown: An address can have a password in it, or a token.
 *
 * @param {string} remote
 */
const shownRemote = (remote) =>
  /:\/\/.*[@?]/.test(remote) && !/^ssh:\/\/[^:@/?]+@[^@?]+$/.test(remote) ? '<address>' : inShell(remote);

/**
 * How to correct commits that were made, from the first one that needs it on. A rebase leaves out the merges unless it
 * is told to keep them, and makes them again without what a person changed in them.
 *
 * @param {{ text: string, name: string }[]} found @param {string[]} commits Oldest first.
 * @param {import('./push.js').Pushed[]} pushed
 */
function howToCorrect(found, commits, pushed) {
  const isIn = (/** @type {string} */ commit) => found.filter(({ text }) => text.endsWith(commit.slice(0, 7)));
  const wrong = commits.filter((commit) => isIn(commit).length > 0);
  const first = wrong[0] ?? '';
  const isBelow = (/** @type {string} */ one, /** @type {string} */ other) => askGit('merge-base', one, other) === one;
  // By their names here, which may be others there.
  const tags = pushed
    .filter(({ id, ref }) => id !== '' && ref.startsWith('refs/tags/'))
    .map(({ from, id }) => ({ name: from.replace(/^refs\/tags\//, ''), id: askGit('rev-parse', `${id}^{commit}`) }))
    .filter(({ name, id }) => isBelow(first, id) && askGit('show-ref', '--verify', `refs/tags/${name}`));
  // Those that alone keep commits, which would be lost with them.
  const alone = tags.filter(
    ({ id }) => !isBelow(id, 'HEAD') && askGit('for-each-ref', '--count=1', `--contains=${id}`, 'refs/heads') === '',
  );
  const top = alone.find(({ id }) => !alone.some((other) => other.id !== id && isBelow(id, other.id)));
  const isHere = !top && isBelow(first, 'HEAD');
  const last = commits.at(-1) ?? 'HEAD';
  const hasBranch = askGit('for-each-ref', '--count=1', `--contains=${first}`, 'refs/heads') !== '';
  const where = top
    ? `No branch has the commits of the tag ${top.name}. Make one with "git switch -c <name> ${inShell(top.name)}", and correct`
    : isHere
      ? ''
      : hasBranch
        ? 'On the branch that has them, after "git switch", correct'
        : `No branch has them. Make one with "git switch -c <name> ${last.slice(0, 7)}", and correct`;
  const tip = top?.id ?? (isHere ? askGit('rev-parse', 'HEAD') : hasBranch ? undefined : last);
  // Only what is made again with the branch may go.
  const old = tags.filter(({ id }) => !top || isBelow(id, top.id)).map(({ name }) => name);
  const again =
    old.length > 0
      ? suggest(
          `Then delete the ${old.length === 1 ? 'tag, which still has the old commit, and make it' : 'tags, which still have the old commits, and make them'} again:`,
          `git tag -d ${old.map(inShell).join(' ')}`,
        )
      : '';
  const hasAuthor = wrong.filter((commit) => isIn(commit).some(({ name }) => name === 'author'));

  return [correction(wrong, tip, last, where, hasAuthor), again].filter(Boolean).join('\n');
}

/**
 * What `git commit --amend` needs for the address of an author. Only a commit of one's own may take the author anew.
 *
 * @param {string[]} commits Those with a wrong one.
 */
const ofAuthor = (commits) =>
  commits.every((commit) => askGit('show', '-s', '--format=%an', commit) === askGit('config', 'user.name'))
    ? '--reset-author'
    : '--author="Name <address>"';

/**
 * @param {string[]} wrong The commits that need it, oldest first. @param {string | undefined} tip The last commit of the
 *   branch to correct, where it is known. @param {string} last The last one pushed.
 * @param {string} where What to do before, when it isn't on this branch.
 * @param {string[]} hasAuthor Those with a wrong address of the author.
 */
function correction(wrong, tip, last, where, hasAuthor) {
  const [first] = wrong;
  const amend = `git commit --amend${hasAuthor.includes(first) ? ` ${ofAuthor([first])}` : ''}`;

  if (first === tip) {
    return suggest(`${where || 'Correct'} the commit itself, for a later one leaves it in the history:`, amend);
  }

  const id = first.slice(0, 7);
  const { keep, base, merges } = rebaseFrom(id, ...(tip ? [tip] : [last, '--branches']));
  const what = `${where || 'Correct'} the commits themselves, for a later one leaves it in the history`;
  const more = merges ? `. ${ADD_AGAIN}` : '';

  if (parentsOf(first).length > 1) {
    return suggest(
      `${what}${more}. This one is a merge: Write "break" as the first line, correct it with ${inQuotes(amend)}, and go on with "git rebase --continue":`,
      `git rebase -i --rebase-merges ${id}`,
    );
  }

  const ofMerge = wrong.some((commit) => parentsOf(commit).length > 1) ? ', or "break" below it if it is a merge' : '';
  const all = hasAuthor.length === wrong.length;
  const use = all ? `git commit --amend ${ofAuthor(hasAuthor)}` : 'git commit --amend';
  const only = all ? '' : `, and ${inQuotes(ofAuthor(hasAuthor))} with it only where the address is wrong`;
  const how =
    hasAuthor.length > 0 || ofMerge
      ? `. Write "edit" in place of "pick" for each one${ofMerge}, and then use ${inQuotes(use)}${hasAuthor.length > 0 ? only : ''}`
      : '';

  return suggest(`${what}${more}${how}:`, `git rebase -i ${keep}${base}`);
}

/** A command in a sentence. @param {string} command */
const inQuotes = (command) => (command.includes('"') ? command : `"${command}"`);

/**
 * Says what isn't clean in the history, and whether it may go on.
 *
 * @param {import('../types/index.js').SoloConfig} config @param {string[]} commits
 * @param {import('./history.js').Found[]} open @param {number} room
 * @param {boolean} [messages] Whether to check the messages too.
 */
async function showHistory(config, commits, open, room, messages = true) {
  const settings = historySettings(config);
  const found = [...checkCommits(settings, commits), ...open];
  const reports =
    messages && settings.messages && config.commitMessage !== false
      ? (await checkMessages(commits)).filter(({ code }) => code !== 0)
      : [];
  const stops = found.some((one) => one.stops) || (reports.length > 0 && settings.messages === 'stop');
  const total = found.length + reports.length;

  print(
    row(
      stops ? 'bad' : total > 0 ? 'warn' : 'good',
      'Git history',
      `${count(commits.length, 'commit')}${total > 0 ? `, ${count(total, stops ? 'problem' : 'warning')}` : ''}`,
      room,
    ),
  );

  if (total > 0) {
    const lines = found
      .map(({ text, hint, stops }) => problem(text, hint, 'history', stops ? 'bad' : 'warn'))
      .join('\n');
    print(`\n${[...(lines ? [lines] : []), ...reports.map(({ output }) => output.trimEnd())].join('\n\n')}\n`);
  }

  return !stops;
}

/**
 * The checks of the hooks for commits already made, as in a CI: each message, what each commit
 * adds, the name of the branch, and the commands of `prePush`.
 *
 * @param {string[]} args
 */
export async function check(args) {
  const config = await readConfig();
  await checkSkip();
  const { from, to, commits, all, isPart, isUnsure } = readRange(args);
  // Without a new commit, as for a tag on the main branch, no file tells which commands are needed: All are.
  const commands = commandsFor(config.prePush, () => (from && all.length > 0 ? filesBetween(from, to) : undefined));
  const pullRequest = config.pullRequest && config.commitMessage !== false && from ? readPullRequest() : undefined;
  const room = roomFor(['Commit messages', ...(pullRequest ? [TITLE] : []), ...commands.map(({ title }) => title)]);
  let failed = false;

  if (isUnsure) {
    print(row('warn', 'Commits', 'none found', room));
    print(
      `\n${suggest('To check them in this CI, name the commit before the first one:', 'npx solo check --from <commit>')}\n`,
    );
  }

  if (config.commitMessage !== false && commits.length > 0) {
    const reports = await checkMessages(commits);
    const refused = reports.filter(({ code }) => code !== 0);
    failed = refused.length > 0;
    print(
      row(
        failed ? 'bad' : 'good',
        'Commit messages',
        failed ? `${refused.length} of ${commits.length} refused` : `${commits.length} passed`,
        room,
      ),
    );

    if (failed) {
      print(`\n${refused.map(({ output }) => output.trimEnd()).join('\n\n')}\n`);
    }
  }

  if (pullRequest && !(await checkTitle(pullRequest, squashed(from, to), room))) {
    failed = true;
  }

  const ofBranch = quickChecks({ branch: config.branch });
  // A merge may bring something that is in none of its parents.
  const sources = sourcesOf(all);
  const ofCommits = checksOfCommits({ ...config, branch: false }, sources);
  const ran = ofBranch.ran + ofCommits.ran;
  const found = [...ofBranch.found, ...ofCommits.found];

  if (found.length > 0) {
    failed = true;
    showFound(found, room);
  } else if (ran > 0) {
    print(row('good', 'Quick checks', `${ran} passed`, room));
  }

  // As they are at the end, for a later commit may have corrected an earlier one.
  const diff = from ? [`${from}...${to}`] : [git(['hash-object', '-t', 'tree', '--stdin'], '').trim(), to];

  // What others changed meanwhile isn't checked here.
  const own = new Set(isPart ? sources.flatMap((source) => source.paths()) : []);
  const texts =
    commits.length > 0 ? changedTexts(config, diff, `${to}:`).filter(({ path }) => !isPart || own.has(path)) : [];

  if (commits.length > 0 && !(await showTexts(config, texts, room))) {
    failed = true;
  }

  if (config.history && !(await showHistory(config, all, [], room, false))) {
    failed = true;
  }

  const { code, gap } = await runCommands(commands, showsAll(config), room);

  if (failed || code !== 0) {
    return code || 1;
  }

  print(`${gap}  ${good('All passed.')} ${count(commits.length, 'commit')} checked.\n`);

  return 0;
}

/** The line for the title of a pull request. */
const TITLE = 'Pull request title';

/**
 * Checks the title of a pull request as the commit message it becomes.
 *
 * @param {{ title: string, merged: string }} pullRequest @param {string} commit What it would be merged as.
 * @param {number} room
 */
async function checkTitle({ title, merged }, commit, room) {
  const more = { COMMIT_REF: commit, [COMMIT]: '', [SUBJECT]: TITLE.padEnd(room) };
  let report = await checkMessage(title, more);

  // The number GitHub adds counts in the length of some rules, but would hide a period before it.
  if (report.code === 0 && merged !== title) {
    report = await checkMessage(merged, more);
  }

  print(report.code === 0 ? row('good', TITLE, title, room) : `${report.output.trimEnd()}\n`);

  return report.code === 0;
}

/**
 * Checks the messages of commits, a few at a time, each by its own files.
 *
 * @param {string[]} commits @param {string[]} [options] For commitlint.
 * @param {boolean} [passed] Whether to report those that pass too.
 */
async function checkMessages(commits, options = [], passed = false) {
  /** @type {{ code: number, output: string }[]} */
  const reports = [];
  const atOnce = Math.min(availableParallelism(), 4);

  for (let index = 0; index < commits.length; index += atOnce) {
    reports.push(
      ...(await Promise.all(
        commits
          .slice(index, index + atOnce)
          .map((commit) =>
            checkMessage(
              withoutConflicts(git(['show', '-s', '--format=%B', commit])),
              { COMMIT_REF: commit, [COMMIT]: commit.slice(0, 7), [REFUSED_ONLY]: passed ? '' : '1' },
              options,
            ),
          ),
      )),
    );
  }

  return reports;
}

/**
 * Checks one message, and keeps what there is to say of it.
 *
 * @param {string} message @param {Record<string, string>} more For the environment of commitlint.
 * @param {string[]} [options] For commitlint.
 */
function checkMessage(message, more, options = []) {
  const colors = process.stdout.isTTY && !process.env.NO_COLOR ? { FORCE_COLOR: '1' } : {};

  return collect(
    spawn(process.execPath, [...commitlint(), ...options], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...colors, [MESSAGE_FILE]: '', [HEADED]: '1', [REFUSED_ONLY]: '1', ...more },
    }),
    message,
  );
}

/** The room for the titles of some lines. @param {string[]} titles */
const roomFor = (titles) => Math.min(Math.max(0, ...titles.map((title) => title.length)), 40);

/**
 * Runs commands in order, and stops at the first that fails.
 *
 * @param {import('./push.js').Command[]} commands @param {boolean} all Whether those that pass show what they print.
 * @param {number} room @param {ReturnType<typeof passedBefore>} [passed] What need not run again.
 * @returns {Promise<{ code: number, gap: string }>} `gap` is what stands before a line that follows.
 */
async function runCommands(commands, all, room, passed) {
  let gap = '\n';

  for (const entry of commands) {
    const { command, title, cwd } = entry;

    if (passed?.has(entry)) {
      print(row('good', title, 'passed before', room));
      gap = '\n';
      continue;
    }

    const start = performance.now();
    const stop = progress(title, room);
    const runIt = () =>
      collect(
        // Git writes what is pushed to the hook's input; the commands aren't given it.
        spawn(command, {
          cwd,
          shell: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...(process.stdout.isTTY && !process.env.NO_COLOR ? { FORCE_COLOR: '1' } : {}),
            ...envOfCommands(),
            ...(process.stdout.isTTY ? { COLUMNS: `${roomInBlock()}` } : {}),
          },
        }),
      );
    const { code, output } = await (passed ? passed.during(entry, runIt) : runIt()).finally(stop);
    const report = code !== 0 && !all ? readReport(output) : undefined;
    const found = report ? count(report.total, report.word) : '';
    print(row(code === 0 ? 'good' : 'bad', title, found, room, performance.now() - start));

    if (code !== 0) {
      print(
        `\n${report ? reported(report) : block(tidy(output) ? output : `It ended with code ${code} and printed nothing.`)}\n`,
      );
      return { code, gap };
    }

    const shown = all && tidy(output) !== '';
    gap = shown ? '' : '\n';

    if (shown) {
      print(`\n${block(output)}\n`);
    }
  }

  return { code: 0, gap };
}

/**
 * What a program prints, once it ends.
 *
 * @param {import('node:child_process').ChildProcess} child @param {string} [input]
 * @returns {Promise<{ code: number, output: string }>}
 */
function collect(child, input) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    child.stdout?.on('data', (chunk) => chunks.push(chunk));
    child.stderr?.on('data', (chunk) => chunks.push(chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve({ code: status ?? 1, output: Buffer.concat(chunks).toString() }));
    child.stdin?.end(input);
  });
}

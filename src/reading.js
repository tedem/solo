// The rules a project links to, and whether Claude Code read them all before a commit message. It keeps a transcript of
// the conversation, which says which files it read, and which of their lines it was shown.
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** Where the copies of linked rules are kept, for agents to read in full. */
const COPIES = 'node_modules/.cache/solo';

/** How long a copy counts as current, in milliseconds. */
const FRESH = 60 * 60 * 1000;

/** A link to the contributing rules of another repository on GitHub. */
const LINK = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/blob\/([\w.-]+)\/((?:[\w.-]+\/)*CONTRIBUTING\.md)\b/gi;

/** @typedef {[first: number, last: number, all: number]} Part The lines of a file that were shown. */
/** @typedef {Record<string, any>} Entry A line of the transcript. */

/** @param {string} path */
const realOf = (path) => (existsSync(path) ? realpathSync(path) : resolve(path));

/**
 * @typedef {{ owner: string, name: string, ref: string, path: string }} Link
 * @typedef {{ copy: string, link: Link, done: 'updated' | 'current' | 'failed', reason: string }} Refreshed `reason` says
 *   why it failed.
 */

/** @param {string} url */
async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });

  if (!response.ok) {
    throw new Error(`${new URL(url).host} answered ${response.status}`);
  }

  return response.text();
}

/**
 * The commit a branch or tag is at. GitHub keeps the file of a branch for five minutes, whatever is asked for, but not
 * this list, which Git itself reads. The file of a commit never changes.
 *
 * @param {Link} link
 */
async function newestCommit({ owner, name, ref }) {
  const list = await download(`https://github.com/${owner}/${name}.git/info/refs?service=git-upload-pack`);
  // Each line begins with its length, in four digits.
  const commits = new Map(
    [...list.matchAll(/[0-9a-f]{4}([0-9a-f]{40}) ([^\0\n]+)/g)].map(([, commit, full]) => [full, commit]),
  );

  // A signed tag is an object of its own; `^{}` is the commit it is on. What isn't in the list is a commit already.
  return (
    [`refs/heads/${ref}`, `refs/tags/${ref}^{}`, `refs/tags/${ref}`, ref]
      .map((full) => commits.get(full))
      .find(Boolean) ?? ref
  );
}

/**
 * Brings the copy of a linked file up to date. When that fails, the one that is there stays.
 *
 * @param {string} copy @param {Link} link @param {boolean} now Whether to look even when the copy counts as current.
 * @returns {Promise<Refreshed>}
 */
async function refresh(copy, link, now) {
  const checked = `${copy}.checked`;

  if (!now && existsSync(copy) && existsSync(checked) && Date.now() - statSync(checked).mtimeMs < FRESH) {
    return { copy, link, done: 'current', reason: '' };
  }

  try {
    const at = now ? await newestCommit(link) : link.ref;
    const text = await download(`https://raw.githubusercontent.com/${link.owner}/${link.name}/${at}/${link.path}`);
    const changed = !existsSync(copy) || readFileSync(copy, 'utf8') !== text;
    mkdirSync(dirname(copy), { recursive: true });

    // The time of the copy says since when the rules are as they are.
    if (changed) {
      writeFileSync(copy, text);
    }

    writeFileSync(checked, '');
    utimesSync(checked, new Date(), new Date());

    return { copy, link, done: changed ? 'updated' : 'current', reason: '' };
  } catch (error) {
    // The guard goes on: What can't be fetched can't be asked for.
    const { message, cause } = /** @type {Error & { cause?: { code?: string } }} */ (error);

    return { copy, link, done: 'failed', reason: cause?.code ?? message };
  }
}

/** Where the rules a file links to are, by the path of their copy. @param {string} guide @returns {Map<string, Link>} */
const linksIn = (guide) =>
  new Map(
    [...readFileSync(guide, 'utf8').matchAll(LINK)].map(([, owner, name, ref, path]) => [
      `${COPIES}/${[owner, name, ref, ...path.split('/')].join('-')}`,
      { owner, name, ref, path },
    ]),
  );

/** The copies that are there, as they are. @param {string} guide */
export const copiesOf = (guide) => [...linksIn(guide).keys()].filter((copy) => existsSync(copy));

/**
 * Brings the copies up to date, and says how it went for each link.
 *
 * @param {string} guide @param {boolean} [now] Whether to look for a new version at once, not once an hour.
 */
export async function refreshRules(guide, now = false) {
  /** @type {Refreshed[]} */
  const all = [];

  for (const [copy, link] of linksIn(guide)) {
    all.push(await refresh(copy, link, now));
  }

  return all;
}

/** The copies that are there, brought up to date. @param {string} guide */
export async function linkedRules(guide) {
  await refreshRules(guide);

  return copiesOf(guide);
}

/** Whether a person's message begins here, or for a subagent the task it was given. @param {Entry} entry @param {any} content */
const beginsTurn = ({ type, isMeta, origin }, content) =>
  type === 'user' &&
  !isMeta &&
  (origin?.kind ?? 'human') === 'human' &&
  (typeof content === 'string' || !content.some((/** @type {Entry} */ block) => block.type === 'tool_result'));

/**
 * The files a call showed, each with the lines of it.
 *
 * @param {Entry} call @param {string} cwd @param {Entry} result
 * @returns {[path: string, part: Part][]}
 */
function shownBy({ name, input = {} }, cwd, result) {
  if (name === 'Read' && input.file_path) {
    const { startLine = 1, numLines = 0, totalLines } = result.file ?? {};
    const whole = !input.offset && !input.limit;

    if (totalLines === undefined && !whole) {
      return [];
    }

    return [
      [input.file_path, totalLines === undefined ? [1, 1, 1] : [startLine, startLine + numLines - 1, totalLines]],
    ];
  }

  // Of a long output, only the beginning is shown. A pipe or a redirect may leave out lines too.
  const [, files] = /^\s*cat((?:\s+[^\s;&|<>-][^\s;&|<>]*)+)\s*$/.exec(input.command ?? '') ?? [];

  if (name !== 'Bash' || !files || result.persistedOutputPath) {
    return [];
  }

  return files
    .trim()
    .split(/\s+/)
    .map((file) => [resolve(cwd, file.replace(/^(['"])(.*)\1$/, '$2')), [1, 1, 1]]);
}

/** Whether the parts make the whole file. @param {Part[]} parts */
function isWhole(parts) {
  let seen = 0;

  for (const [first, last] of [...parts].sort(([a], [b]) => a - b)) {
    if (first > seen + 1) {
      break;
    }

    seen = Math.max(seen, last);
  }

  return parts.length > 0 && seen >= Math.max(...parts.map(([, , all]) => all));
}

/**
 * The rules that weren't read in full: the project's own since the person's last message, and those it links to in
 * this conversation, since they last changed. A summary of the conversation doesn't hold them, so it begins anew there.
 *
 * @param {string} transcript @param {string} guide
 * @param {boolean} [ofSubagent] Whether it is the transcript of a subagent, which only has lines of its own.
 * @returns {Promise<{ own: string, linked: string[] }>}
 */
export async function unreadRules(transcript, guide, ofSubagent = false) {
  const linked = await linkedRules(guide);
  /** @type {Map<string, { failed: boolean, result: Entry, at: number }>} */
  const results = new Map();
  /** @type {{ path: string, part: Part, at: number, inTurn: boolean }[]} */
  const shown = [];
  let inTurn = true;

  for (const line of readFileSync(transcript, 'utf8').split('\n').reverse()) {
    if (line.trim() === '') {
      continue;
    }

    /** @type {Entry} */
    let entry;

    try {
      entry = JSON.parse(line);
    } catch {
      // The last line may still be on its way.
      continue;
    }

    const content = entry.message?.content ?? [];

    // What a subagent read, the one that started it didn't.
    if (entry.isSidechain && !ofSubagent) {
      continue;
    }

    if (entry.isCompactSummary || entry.subtype === 'compact_boundary') {
      break;
    }

    if (beginsTurn(entry, content)) {
      inTurn = false;
    }

    if (typeof content === 'string') {
      continue;
    }

    for (const block of content) {
      if (block.type === 'tool_result') {
        const result = typeof entry.toolUseResult === 'object' ? (entry.toolUseResult ?? {}) : {};
        results.set(block.tool_use_id, { failed: block.is_error === true, result, at: Date.parse(entry.timestamp) });
      } else if (block.type === 'tool_use') {
        const answer = results.get(block.id);

        if (answer && !answer.failed) {
          for (const [path, part] of shownBy(block, entry.cwd ?? process.cwd(), answer.result)) {
            shown.push({ path: realOf(path), part, at: answer.at, inTurn });
          }
        }
      }
    }
  }

  /** @param {string} file @param {(one: { at: number, inTurn: boolean }) => boolean} counts */
  const wasRead = (file, counts) =>
    isWhole(shown.filter((one) => one.path === realOf(file) && counts(one)).map(({ part }) => part));

  return {
    own: wasRead(guide, (one) => one.inTurn) ? '' : guide,
    linked: linked.filter((copy) => !wasRead(copy, ({ at }) => at >= statSync(copy).mtimeMs)),
  };
}

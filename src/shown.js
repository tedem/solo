// Whether an agent other than Claude Code read the rules before a commit message. Their transcripts have no form to rely
// on, so Solo notes itself which lines of the rules a tool showed them.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { copiesOf, linkedRules } from './reading.js';

/** So many refusals in a turn are enough for an agent that never tells what its tools showed. */
const ENOUGH = 3;

/** A line at least this long is hardly in another output by chance. */
const TELLING = 20;

/**
 * @typedef {{ is: 'turn' | 'summary' | 'output' | 'refused' } | { is: 'shown', file: string, version: string, lines: number[] }} Note
 */

/** @param {string} text */
const hashOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** The notes of one conversation. @param {string} agent @param {string} session */
const notesOf = (agent, session) => `node_modules/.cache/solo/shown/${agent}-${hashOf(session)}.jsonl`;

/** Tools run at the same time, so a note is only ever added. @param {string} agent @param {string} session @param {Note} one */
export function note(agent, session, one) {
  const path = notesOf(agent, session);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(one)}\n`);
}

/** The notes after the last one of a kind. @param {Note[]} notes @param {Note['is']} kind */
const notesAfter = (notes, kind) => notes.slice(notes.map(({ is }) => is).lastIndexOf(kind) + 1);

/** The lines of a file that say something, by number. @param {string} text */
const linesOf = (text) =>
  text
    .split('\n')
    .map((line, index) => /** @type {[number, string]} */ ([index, line.trim()]))
    .filter(([, line]) => line !== '');

/** All text in what a tool gave back, whatever its form. @param {any} value @returns {string} */
function textOf(value) {
  if (typeof value === 'string') {
    // Some agents give it as JSON in a string.
    if (/^\s*[[{]/.test(value)) {
      try {
        return `${value}\n${textOf(JSON.parse(value))}`;
      } catch {
        // Only text that begins like it.
      }
    }

    return value;
  }

  // What Gemini shows the person isn't what the model gets.
  return value && typeof value === 'object'
    ? Object.entries(value)
        .filter(([key]) => key !== 'returnDisplay')
        .map(([, one]) => textOf(one))
        .join('\n')
    : '';
}

/** Notes which lines of the rules a tool showed. @param {string} agent @param {string} session @param {any} response @param {string} guide */
export function noteShown(agent, session, response, guide) {
  const text = textOf(response);
  let any = false;

  for (const file of [guide, ...copiesOf(guide)].filter((one) => existsSync(one))) {
    const rules = readFileSync(file, 'utf8');
    const all = linesOf(rules);
    const seen = all.filter(([, line]) => text.includes(line));

    if (seen.length > 0 && (seen.length === all.length || seen.some(([, line]) => line.length >= TELLING))) {
      note(agent, session, { is: 'shown', file, version: hashOf(rules), lines: seen.map(([index]) => index) });
      any = true;
    }
  }

  if (!any && text !== '') {
    note(agent, session, { is: 'output' });
  }
}

/**
 * The rules an agent wasn't shown in full, as `unreadRules` has them for Claude Code.
 *
 * @param {string} agent @param {string} session @param {string} guide
 * @returns {Promise<{ own: string, linked: string[] }>}
 */
export async function unshownRules(agent, session, guide) {
  const linked = await linkedRules(guide);
  const path = notesOf(agent, session);
  /** @type {Note[]} */
  const notes = existsSync(path)
    ? readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : [];
  const sinceSummary = notesAfter(notes, 'summary');
  const inTurn = notesAfter(sinceSummary, 'turn');

  // An agent whose tools never tell what they showed could read as often as it likes.
  if (
    !notes.some(({ is }) => is === 'output' || is === 'shown') &&
    inTurn.filter(({ is }) => is === 'refused').length >= ENOUGH
  ) {
    return { own: '', linked: [] };
  }

  /** @param {string} file @param {Note[]} among */
  const wasShown = (file, among) => {
    const rules = readFileSync(file, 'utf8');
    const version = hashOf(rules);
    const seen = new Set(
      among.flatMap((one) => (one.is === 'shown' && one.file === file && one.version === version ? one.lines : [])),
    );

    return linesOf(rules).every(([index]) => seen.has(index));
  };

  return {
    own: wasShown(guide, inTurn) ? '' : guide,
    linked: linked.filter((copy) => !wasShown(copy, sinceSummary)),
  };
}

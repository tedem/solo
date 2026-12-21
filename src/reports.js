// Reads the problems and the failed tests out of what a tool printed, to show them the way Solo shows its own.

import { stripVTControlCharacters } from 'node:util';
import { tidy } from './output.js';

/**
 * `diff` is what was expected and what came instead, line by line.
 *
 * @typedef {{ where: string, text: string, hint: string, name: string, diff?: string[] }} Found
 */
/** @typedef {{ problems: Found[], total: number, word: string, rest: string }} Report `rest` is what else was printed. */

/** Puts the lines of a table's cell together: a word as long as the cell was cut. @param {string[]} lines @param {number} room */
const joined = (lines, room) =>
  lines.reduce((text, line, index) => {
    const before = lines[index - 1];

    return index === 0 ? line : `${text}${before.length >= room && !before.includes(' ') ? '' : ' '}${line}`;
  }, '');

/**
 * The tables of PHPStan: one for each file, with the number of the line beside each problem.
 *
 * @param {string[]} lines @returns {Report | undefined}
 */
function phpstan(lines) {
  /** @type {{ where: string, text: string[], hint: string[], name: string[] }[]} */
  const problems = [];
  /** @type {string[]} */
  const rest = [];
  /** @type {'outside' | 'header' | 'rows'} */
  let place = 'outside';
  /** @type {string[]} */
  let part = [];
  let file = '';
  let at = 0;
  let room = 0;
  let total = -1;

  for (const line of lines) {
    const rule = /^ (-+) (-+)$/.exec(line);
    const found = /^ \[ERROR\] Found (\d+) errors?$/.exec(line);

    if (rule) {
      place = place === 'outside' ? 'header' : place === 'header' ? 'rows' : 'outside';
      at = rule[1].length + 3;
      room = rule[2].length - 2;
    } else if (place === 'header') {
      if (!/^ {2}Line {3}/.test(line)) {
        return undefined;
      }

      file = line.slice(at).trim();
    } else if (place === 'rows') {
      const number = line.slice(0, at).trim();
      const text = line.slice(at).trim();
      const mark = /^(🪪|💡|✏️?)\s+/u.exec(text);

      if (number) {
        const [, path, context = ''] = /^(.*?)( \(.*\))?$/.exec(file) ?? ['', file];
        problems.push({ where: `${path}:${number}${context}`, text: [], hint: [], name: [] });
        part = problems[problems.length - 1].text;
      } else if (mark) {
        const last = problems.at(-1);
        // The pencil stands before a link to an editor.
        part = mark[1] === '🪪' ? (last?.name ?? []) : mark[1] === '💡' ? (last?.hint ?? []) : [];
      }

      part.push(mark ? text.slice(mark[0].length) : text);
    } else if (found) {
      total = Number(found[1]);
    } else if (!line.startsWith('Note: Using configuration file ')) {
      rest.push(line);
    }
  }

  return problems.length === total
    ? {
        problems: problems.map(({ where, text, hint, name }) => ({
          where,
          text: joined(text, room),
          hint: joined(hint, room),
          name: name.join(''),
        })),
        total,
        word: 'problem',
        rest: rest.join('\n'),
      }
    : undefined;
}

/**
 * What TypeScript prints, in both of its forms: one line for each problem, or the code under it.
 *
 * @param {string[]} lines @returns {Report | undefined}
 */
function typescript(lines) {
  /** @type {Found[]} */
  const problems = [];
  /** @type {string[]} */
  const rest = [];
  let total = -1;
  // In the longer form, whether the code is reached, which the person has at hand.
  let code = false;

  for (const line of lines) {
    const start = /^(\S.*?)(?:\((\d+),(\d+)\): |:(\d+):(\d+) - )error (TS\d+): (.*)$/.exec(line);
    const found = /^Found (\d+) errors?\b/.exec(line);
    const last = problems.at(-1);
    const about = /^ {2}(\S.*:\d+:\d+) - (.*)$/.exec(line);

    if (start) {
      const [, file, row, column, otherRow, otherColumn, name, text] = start;
      problems.push({ where: `${file}:${row ?? otherRow}:${column ?? otherColumn}`, text, hint: '', name });
      code = false;
    } else if (found) {
      total = Number(found[1]);
      code = false;
    } else if (last && total < 0 && code && about) {
      last.hint += `${last.hint && '\n'}${about[2]} (${about[1]})`;
    } else if (last && total < 0 && !code && /^ {2,}\S/.test(line)) {
      last.hint += `${last.hint && '\n'}${line.trim()}`;
    } else if (last && total < 0 && line === '') {
      code = true;
    } else if (
      !(last && total < 0 && code && /^ *(\d+|~+|\.\.\.)?( |$)/.test(line)) &&
      !/^ +\d+ +\S+:\d+$|^Errors +Files$/.test(line)
    ) {
      rest.push(line);
    }
  }

  return problems.length > 0 && (total < 0 || total === problems.length)
    ? { problems, total: problems.length, word: 'problem', rest: rest.join('\n') }
    : undefined;
}

/** Whether a place is in the project's own code. @param {string} place */
const isOwn = (place) => !/(^|[\\/])(node_modules|vendor)[\\/]|^node:/.test(place);

/**
 * A failed test: where it went wrong first, and under it the way there.
 *
 * @param {{ names: string[], message: string[], diff: string[], places: string[], more: string[], file: string }} parts
 * @returns {Found}
 */
function failedTest({ names, message, diff, places, more, file }) {
  const [where = file, ...way] = [...new Set(places.filter(isOwn))];

  return {
    where,
    text: [...names, ...message].filter(Boolean).join('\n'),
    hint: [...more, ...way.map((place) => `from ${place}`)].join('\n'),
    name: '',
    diff: diff.filter((line) => line.trim() !== ''),
  };
}

/** @param {string[]} lines @param {(line: string) => boolean} test @returns {[string[], string[]]} */
function splitAt(lines, test) {
  const index = lines.findIndex(test);

  return index < 0 ? [lines, []] : [lines.slice(0, index), lines.slice(index)];
}

/**
 * The failed tests of Vitest: each with its names, the error, the difference and the way there.
 *
 * @param {string[]} lines @returns {Report | undefined}
 */
function vitest(lines) {
  /** @type {Found[]} */
  const problems = [];
  /** @type {string[]} */
  const rest = [];
  /** @type {string[] | undefined} */
  let test;
  let total = 0;
  let seen = 0;

  for (const line of lines) {
    const section = /^⎯+ (.*?) (\d+) ⎯+$/.exec(line);

    if (section) {
      // Errors outside of tests have no name to count by.
      if (!/^Failed (Suites|Tests)$/.test(section[1])) {
        return undefined;
      }

      total += Number(section[2]);
    } else if (/^⎯+\[\d+\/\d+\]⎯+$/.test(line)) {
      if (test) {
        const [heads, body] = splitAt(test, (line) => !line.startsWith(' FAIL '));
        const [before, after] = splitAt(body, (line) => line.startsWith(' ❯ '));
        const [message, diff] = splitAt(before, (line) => line === '- Expected');
        const titles = heads.map((head) => head.slice(6).trim());
        seen += titles.length;
        problems.push(
          failedTest({
            names: titles.map((title) => title.split(' > ').slice(1).join(' > ')),
            message: message.map((line) => line.replace(/^AssertionError: /, '').trim()),
            diff: diff.slice(2),
            places: after.flatMap((line) => /^ ❯ (?:.* )?(\S+:\d+:\d+)$/.exec(line)?.[1] ?? []),
            more: after.filter((line) => !/^( ❯ | +\d*\||$)/.test(line)).map((line) => line.trim()),
            file: titles[0].split(' > ')[0].replace(/ \[ .* \]$/, ''),
          }),
        );
      }

      test = undefined;
    } else if (test || line.startsWith(' FAIL ')) {
      test = [...(test ?? []), line];
    } else if (
      !/^ *[✓✔❯×↓→] |^ RUN |^ +(Test Files|Tests|Start at|Duration|Snapshots|Type Errors|Errors) {2}/.test(line)
    ) {
      rest.push(line);
    }
  }

  return total > 0 && seen === total && !test
    ? { problems, total, word: 'failed test', rest: rest.join('\n') }
    : undefined;
}

/**
 * The failed tests of Pest, and of PHPUnit with `php artisan test`.
 *
 * @param {string[]} lines @returns {Report | undefined}
 */
function pest(lines) {
  /** @type {string[][]} */
  const tests = [];
  /** @type {string[]} */
  const rest = [];
  let inside = false;
  let total = -1;

  for (const line of lines) {
    const result = /^ {2}Tests: +(?:(\d+) failed)?/.exec(line);

    if (result) {
      total = Number(result[1] ?? 0);
      inside = false;
    } else if (/^ {2}─{10,}$/.test(line)) {
      inside = true;
      tests.push([]);
    } else if (inside) {
      tests[tests.length - 1].push(line);
    } else if (
      !/^[ .⨯✓!…\-a-zA-Z→]$|^ +[.⨯✓!…\-→ ]+$|^ +[⨯✓!…\-→] |^ +(FAIL|PASS|WARN) {2}|^ {2}(Duration|Parallel|Random Order Seed): /.test(
        line,
      )
    ) {
      rest.push(line);
    }
  }

  if (tests.length === 0 || tests.length !== total || tests.some(([title = '']) => !title.startsWith('   FAILED  '))) {
    return undefined;
  }

  const problems = tests.map(([title, ...body]) => {
    const [name, error = ''] = title.slice(11).split(/ {2,}/);
    const [before, after] = splitAt(body, (line) => /^ {2}at \S.*:\d+$/.test(line));
    const [message, diff] = splitAt(before, (line) => /^ {2}[-+ ]/.test(line));
    const own = message.map((line) => line.trim()).filter(Boolean);

    return failedTest({
      names: [name.split(' > ').slice(1).join(' > ') || name],
      message: error ? [`${error}: ${own[0] ?? ''}`, ...own.slice(1)] : own,
      diff: diff.map((line) => line.slice(2)),
      places: after.flatMap((line) => /^ {2}(?:at|\d+) +(\S.*:\d+)$/.exec(line)?.[1] ?? []),
      more: after
        .filter((line) => !/^ {2}(at|\d+) |^ *(➜ +)?\d+▕|^ *\+\d+ vendor|^$/.test(line))
        .map((line) => line.trim()),
      file: name.split(' > ')[0],
    });
  });

  return { problems, total, word: 'failed test', rest: rest.join('\n') };
}

/**
 * The problems in what a command printed, or nothing when no tool here is known in it or not all
 * of them were found: then it is shown as it is.
 *
 * @param {string} output
 * @returns {Report | undefined}
 */
export function readReport(output) {
  const lines = stripVTControlCharacters(tidy(output))
    .split('\n')
    .map((line) => line.trimEnd());

  return phpstan(lines) ?? vitest(lines) ?? pest(lines) ?? typescript(lines);
}

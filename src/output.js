// How Solo looks in the terminal. Everything it prints goes through here.
import { readFileSync } from 'node:fs';
import { WriteStream } from 'node:tty';
import { stripVTControlCharacters, styleText } from 'node:util';

/**
 * Styled when the terminal shows colors; `NO_COLOR` and `FORCE_COLOR` are followed.
 *
 * @param {Parameters<typeof styleText>[0]} format @param {string} text
 */
const style = (format, text) => styleText(format, text, { stream: process.stdout });

/**
 * Solo's purple, the one of its picture. The colors with a name are left to the theme of the terminal,
 * where magenta may look red; one that knows no others still gets it.
 *
 * @param {string} text
 */
function purple(text) {
  if (style('magenta', 'x') === 'x') {
    return text;
  }

  // Asked of the class, for in a hook the output may be no terminal.
  const depth = WriteStream.prototype.getColorDepth();
  const color = depth >= 24 ? '38;2;165;102;255' : depth >= 8 ? '38;5;135' : '35';

  return `\x1b[${color}m${text}\x1b[39m`;
}

const width = () => Math.min(process.stdout.columns || 80, 100);

/** @param {string} text */
const visibleLength = (text) => Array.from(stripVTControlCharacters(text)).length;

/** @param {string} text @param {number} room */
function shorten(text, room) {
  const characters = Array.from(text.replace(/\s+/g, ' '));

  return characters.length > room ? `${characters.slice(0, Math.max(room - 1, 1)).join('')}…` : characters.join('');
}

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

let headed = false;

/** Keeps the name from being printed: It's on the screen already, from the hook before. */
export const alreadyHeaded = () => {
  headed = true;
};

export const isHeaded = () => headed;

/** Solo's name above its first line, or nothing when it is there. */
export function heading() {
  if (headed) {
    return '';
  }

  headed = true;

  return `\n  ${purple('●')} ${style('bold', purple('Solo'))} ${style('dim', VERSION)}\n\n`;
}

/** @param {string} text */
export const print = (text) => console.log(`${heading()}${text}`);

/** @typedef {'good' | 'bad' | 'warn'} Tone */

/** @param {Tone} tone */
const mark = (tone) =>
  tone === 'good' ? style('green', '✓') : tone === 'bad' ? style('red', '✕') : style('yellow', '!');

/** The room for the titles of a commit's checks, so that what follows them is in line. */
const TITLES = 'Commit message'.length;

/**
 * One thing and how it went, in one line.
 *
 * @param {Tone} tone @param {string} title @param {string} [detail] @param {number} [room] For the title.
 * @param {number} [ms] How long it took, which stands last.
 */
export function row(tone, title, detail = '', room = TITLES, ms) {
  const name = shorten(title, width() - 24);
  const time = ms === undefined ? '' : duration(ms);
  const left = width() - 6 - Math.max(name.length, room) - (time && detail ? time.length + 2 : 0);
  const said = [
    ...(detail ? [style('dim', shorten(detail, left) + (time && ','))] : []),
    ...(ms === undefined ? [] : [timed(ms)]),
  ].join(' ');

  return `  ${mark(tone)} ${said ? `${name.padEnd(room)}  ${said}` : name}`;
}

/**
 * Breaks a text between words, so that its lines stay beside their mark.
 *
 * @param {string} text @returns {string[]}
 */
function wrap(text) {
  const room = width() - 8;
  const lines = [''];

  for (const word of text.split(/\s+/)) {
    const line = lines[lines.length - 1];

    if (line && visibleLength(`${line} ${word}`) > room) {
      lines.push(word);
    } else {
      lines[lines.length - 1] = line ? `${line} ${word}` : word;
    }
  }

  return lines;
}

/**
 * A problem, and under it how to solve it.
 *
 * @param {string} text @param {string} [hint] @param {string} [name] @param {Tone} [tone]
 * @param {string} [where] The place in a file, on a line of its own.
 * @param {string[]} [diff] What was expected, with `-` in front, and what came instead, with `+`.
 */
export function problem(text, hint, name, tone = 'bad', where = '', diff = []) {
  const lines = text.split('\n').flatMap(wrap);

  if (name) {
    const last = lines[lines.length - 1];
    const fits = visibleLength(`${last} ${name}`) <= width() - 8;
    lines.splice(-1, 1, ...(fits ? [`${last} ${style('dim', name)}`] : [last, style('dim', name)]));
  }

  if (diff.length > 0) {
    lines.push(
      `${style('green', '- expected')}  ${style('red', '+ received')}`,
      ...diff.map((line) => (/^[-+]/.test(line) ? style(line[0] === '-' ? 'green' : 'red', line) : style('dim', line))),
    );
  }

  if (hint) {
    lines.push(
      ...hint
        .split('\n')
        .flatMap(wrap)
        .map((line) => style('dim', line)),
    );
  }

  if (where) {
    lines.unshift(style('bold', where));
  }

  return `    ${mark(tone)} ${lines.join('\n      ')}`;
}

/** Back to the start of the line, or the line taken away: what a program does to draw over it. */
// eslint-disable-next-line no-control-regex -- Terminals are told so.
const REDRAW = /\x1b\[(?:[01]?G|2K)/g;

/** What else moves the cursor, clears the screen, or hides something. Colors end in `m`, and stay. */
// eslint-disable-next-line no-control-regex -- The same.
const MOVES = /\x1b\[[\d;?]*[A-Za-ln-z]/g;

/** A progress bar, such as ` 12/40 [▓▓░░]  30%`. */
const BAR = /\d\s*%|\d+\/\d+ \[/;

/** What Composer adds under a script that failed, which the line above it says already. */
const COMPOSER = /^Script .* handling the \S+ event returned with error code \d+$/;

/** A line as it looks in the end, or nothing for a progress bar. @param {string} line */
function settled(line) {
  const drawn = line.split('\r').filter((part) => stripVTControlCharacters(part).trim() !== '');
  const last = drawn.at(-1) ?? '';

  return drawn.length > 1 && BAR.test(stripVTControlCharacters(last)) ? [] : [last.trimEnd()];
}

/**
 * What a command printed, without progress bars and the lines npm and Composer add.
 *
 * @param {string} text
 */
export const tidy = (text) =>
  text
    .replace(/\r\n/g, '\n')
    .replace(REDRAW, '\r')
    .replace(MOVES, '')
    .split('\n')
    .flatMap(settled)
    .filter((line) => !line.startsWith('npm notice run ') && !COMPOSER.test(stripVTControlCharacters(line)))
    .join('\n')
    // The two lines older versions of npm put above a script.
    .replace(/^> \S+(@\S+)? \S+\n> .*\n/gm, '')
    .replace(/^(\s*\n)+|\s+$/g, '')
    .replace(/\n{3,}/g, '\n\n');

/** The columns left beside the line `block` draws, for commands that fit what they print. */
export const roomInBlock = () => (process.stdout.columns || 80) - 6;

/**
 * What a command printed, set apart from Solo's own lines.
 *
 * @param {string} text
 */
export const block = (text) =>
  tidy(text)
    .split('\n')
    .map((line) => `    ${style('dim', '│')} ${line}`)
    .join('\n');

/**
 * The problems a tool found, and under them what else it printed.
 *
 * @param {import('./reports.js').Report} report
 */
export const reported = ({ problems, rest }) =>
  [
    problems.map(({ where, text, hint, name, diff }) => problem(text, hint, name, 'bad', where, diff)).join('\n'),
    ...(rest.trim() ? [block(rest)] : []),
  ].join('\n\n');

/** @param {string} text @param {string} command A command to copy. */
export const suggest = (text, command) => `    ${text}\n      ${purple(command)}`;

/** A question, and its answer once there is one. @param {string} title @param {string} [answer] */
export const ask = (title, answer) =>
  `  ${answer === undefined ? purple('?') : mark('good')} ${title}${answer === undefined ? '' : `  ${style('dim', answer)}`}`;

/** One of the answers to choose from. @param {boolean} chosen @param {string} name @param {string} about */
export const choice = (chosen, name, about) =>
  `    ${chosen ? purple(`❯ ${name}`) : `  ${name}`}  ${style('dim', shorten(about, width() - 10 - name.length))}`;

/** A longer text of Solo's own, in line with the rest. @param {string} text */
export const plain = (text) =>
  text
    .split('\n')
    .map((line) => (line ? `    ${line}` : line))
    .join('\n');

/** @param {string} text */
export const good = (text) => style('green', text);

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/**
 * A line for what is running, its time ticking, in a person's terminal only.
 *
 * @param {string} title @param {number} [room] For the title, as in `row`.
 * @returns {() => void} Takes the line away.
 */
export function progress(title, room = TITLES) {
  if (!process.stdout.isTTY || process.env.CI) {
    return () => {};
  }

  const start = performance.now();
  let frame = 0;
  const tick = () => {
    const seconds = Math.floor((performance.now() - start) / 1000);
    const time = seconds > 0 ? `  ${colored(`${seconds}s`, 'yellow')}` : '';
    process.stdout.write(
      `\r  ${style('yellow', FRAMES[frame++ % FRAMES.length])} ${shorten(title, width() - 24).padEnd(room)}${time}`,
    );
  };

  process.stdout.write(heading());
  const timer = setInterval(tick, 80);
  tick();

  return () => {
    clearInterval(timer);
    process.stdout.write('\r\x1b[2K');
  };
}

/** @param {number} ms */
const duration = (ms) =>
  ms < 1000
    ? `${Math.round(ms)}ms`
    : ms < 60_000
      ? `${(ms / 1000).toFixed(1)}s`
      : `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`;

/** A time in a color, its units dimmed in the same one. @param {string} time @param {'green' | 'yellow'} color */
const colored = (time, color) =>
  time.replace(/([\d.]+)([a-z]+)/g, (_, number, unit) => style(color, number + style('dim', unit)));

/** How long something took: green under a second, and yellow from there on. @param {number} ms */
const timed = (ms) => colored(duration(ms), ms < 1000 ? 'green' : 'yellow');

/** @param {number} count @param {string} word */
export const count = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

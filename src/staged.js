import { stripVTControlCharacters } from 'node:util';
import lintStaged from 'lint-staged';
import { withoutPlaces } from './git.js';
import { block, count, print, progress, reported, row } from './output.js';
import { readReport } from './reports.js';

const TITLE = 'Staged files';

/**
 * Runs lint-staged and says in one line that all passed, or shows what failed. What lint-staged
 * warns of (how to get work back, say) is shown as it is.
 *
 * @param {import('lint-staged').Configuration} config
 * @param {boolean} all Whether commands that pass show what they print too.
 * @returns {Promise<boolean>}
 */
export async function runStaged(config, all) {
  /** @type {(() => void) | undefined} */
  let stop;
  let done = 0;
  /** @type {string[]} */
  const failed = [];
  /** @type {string[]} */
  const said = [];

  /** @param {boolean} keep Whether a line that isn't a command's result is worth showing. */
  const listen =
    (keep) =>
    (/** @type {unknown[]} */ ...parts) => {
      const text = parts.join(' ');
      const plain = stripVTControlCharacters(text);

      if (plain.includes('Running tasks for staged files')) {
        stop = progress(TITLE);
      } else if (/(Done running|Failed to run) tasks for staged files/.test(plain)) {
        stop?.();
        stop = undefined;
      } else if (stop && plain.startsWith('✔ ')) {
        done += 1;
      } else if (stop && plain.startsWith('✖ ')) {
        failed.push(plain.slice(2));
      } else if (all && !stop && /^→ .*:\n/.test(plain.trim())) {
        said.push(text);
      } else if (
        keep &&
        !(stop && plain.startsWith('↓ ')) &&
        plain.trim() !== '' &&
        !plain.includes('Skipping backup')
      ) {
        said.push(text);
      }
    };

  const start = performance.now();
  let passed;

  try {
    // lint-staged gives its commands the environment as it is.
    passed = await withoutPlaces(() =>
      lintStaged(
        { config, verbose: all },
        { log: listen(false), debug: listen(false), warn: listen(true), error: listen(true) },
      ),
    );
  } finally {
    stop?.();
  }

  // Nothing matched the patterns: There is nothing to say.
  if (!passed || done > 0) {
    print(
      row(
        passed ? 'good' : 'bad',
        TITLE,
        passed ? count(done, 'command') : failed.join(', '),
        undefined,
        passed ? performance.now() - start : undefined,
      ),
    );
  }

  if (said.length > 0) {
    // With one command failed, its name is in the line above already.
    const text = said.join('\n').trim();
    const first = stripVTControlCharacters(text.split('\n', 1)[0]);
    const output = failed.length === 1 && first === `✖ ${failed[0]}:` ? text.slice(text.indexOf('\n') + 1) : text;
    const report = failed.length === 1 && !all ? readReport(output) : undefined;
    print(`\n${report ? reported(report) : block(output)}\n`);
  }

  return passed;
}

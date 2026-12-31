// Whether the commits of a push leave a clean history: in one line, finished, and nothing forgotten.
import picomatch from 'picomatch';
import { askGit, git } from './git.js';
import { count } from './output.js';

/** @typedef {{ text: string, hint: string, stops: boolean }} Found */

/** How each finding counts: `stop` refuses the push, `warn` only says so. @type {Required<import('../types/index.js').HistoryConfig>} */
const DEFAULTS = {
  merges: 'stop',
  unfinished: 'stop',
  messages: 'stop',
  unsigned: 'stop',
  unverified: false,
  branches: 'warn',
  // Behind a type, "temp" and "tmp" may be the first word of a real subject, such as "feat: temp sensor support".
  pattern: new RegExp(
    [
      '^(?:fixup|squash|amend)! ',
      '^(?:tmp|temp)\\b',
      String.raw`^(?:\w+(?:\([^)]*\))?!?: )?(?:\[?wip|\[(?:tmp|temp))\b`,
      String.raw`^\w+(?:\([^)]*\))?!?: (?:tmp|temp)(?:: | - |\W*$|\W+(?:changes?|commit|fix|hack|save|work|\d+)\W*$)`,
    ].join('|'),
    'i',
  ),
  main: ['main', 'master'],
  ignore: ['backup/**'],
};

/** @param {import('../types/index.js').SoloConfig} config */
export const historySettings = ({ history }) => ({ ...DEFAULTS, ...(typeof history === 'object' ? history : {}) });

/**
 * The commits a push brings, oldest first: those no branch of a remote has. What is there already
 * stays as it is.
 *
 * @param {import('./push.js').Pushed[]} pushed
 */
export function newCommits(pushed) {
  const heads = pushed.filter(({ id, ref }) => id !== '' && ref.startsWith('refs/heads/'));
  const known = heads
    .map(({ before }) => before)
    .filter((before) => before && askGit('cat-file', '-t', before) === 'commit');

  return heads.length === 0
    ? []
    : git(['rev-list', '--reverse', '--topo-order', ...heads.map(({ id }) => id), '--not', '--remotes', ...known])
        .split('\n')
        .filter(Boolean);
}

/**
 * What isn't clean in commits.
 *
 * @param {ReturnType<typeof historySettings>} settings @param {string[]} commits
 * @returns {Found[]}
 */
export function checkCommits({ merges, unfinished, unsigned, unverified, pattern }, commits) {
  if (commits.length === 0) {
    return [];
  }

  // Read in one go: A first push may bring thousands.
  const log = git(['log', '--no-walk=unsorted', '--stdin', '--format=%h%x00%P%x00%s'], `${commits.join('\n')}\n`);

  // Whether there is a signature, not whether it is good: That needs everybody's keys.
  const raw =
    unsigned || unverified
      ? git(['cat-file', '--batch'], `${commits.join('\n')}\n`).split(/^(?=[0-9a-f]{40,64} commit \d+$)/m)
      : [];
  const bare = raw
    .filter((one) => !/^gpgsig(?:-sha256)? /m.test(one.split('\n\n', 1)[0]))
    .map((one) => one.split(' ', 1)[0]);
  /** @type {Found[]} */
  const notSigned =
    !unsigned || bare.length === 0
      ? []
      : [
          {
            text: `${bare.length === 1 ? `${bare[0].slice(0, 7)} isn't` : `${bare.length} commits aren't`} signed`,
            hint: `Sign ${bare.length === 1 ? 'it' : 'them'}:\ngit rebase --exec "git commit --amend --no-edit -S" ${askGit('rev-parse', '--verify', '--quiet', `${bare[0]}^`) ? `${bare[0].slice(0, 7)}~1` : '--root'}`,
            stops: unsigned === 'stop',
          },
        ];

  // Asked only when wanted: It runs a program for each signature.
  const doubtful = unverified
    ? git(['log', '--no-walk=unsorted', '--stdin', '--format=%H %G?'], `${commits.join('\n')}\n`)
        .split('\n')
        .filter((line) => line !== '' && !/ [GU]$/.test(line))
        .map((line) => line.split(' ')[0])
        .filter((id) => !bare.includes(id))
    : [];

  if (doubtful.length > 0) {
    const one = doubtful.length === 1;
    notSigned.push({
      text: `Git can't verify the signature of ${one ? doubtful[0].slice(0, 7) : `${doubtful.length} commits`}`,
      hint: `See why. For an SSH key, Git needs gpg.ssh.allowedSignersFile:\ngit verify-commit ${doubtful[0].slice(0, 7)}`,
      stops: unverified === 'stop',
    });
  }

  const found = log
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      const [id, parents, subject] = line.split('\0');

      if (parents.includes(' ')) {
        return merges
          ? [
              {
                text: `${id} merges a branch: "${subject}"`,
                hint: 'Keep the history in one line: "git pull --rebase" in place of a merge, or "git rebase" onto the branch.',
                stops: merges === 'stop',
              },
            ]
          : [];
      }

      return unfinished && subject.search(pattern) !== -1
        ? [
            {
              text: `${id} isn't finished: "${subject}"`,
              hint: `Join it with the commit it belongs to, or give it a message:\ngit rebase -i ${askGit('rev-parse', '--verify', '--quiet', `${id}^`) ? `${id}~1` : '--root'}`,
              stops: unfinished === 'stop',
            },
          ]
        : [];
    });

  return [...found, ...notSigned];
}

/**
 * Branches here with commits that a push of the main branch leaves out: work that may be forgotten.
 *
 * @param {ReturnType<typeof historySettings>} settings @param {import('./push.js').Pushed[]} pushed
 * @returns {Found[]}
 */
export function openBranches({ branches, main, ignore }, pushed) {
  const ignored = picomatch(ignore);

  return pushed
    .filter(({ id, ref }) => branches && id !== '' && main.some((name) => ref === `refs/heads/${name}`))
    .flatMap(({ id, ref }) => {
      const name = ref.slice('refs/heads/'.length);
      const open = askGit('for-each-ref', 'refs/heads', `--no-merged=${id}`, '--format=%(refname:short)')
        .split('\n')
        .filter((other) => other !== '' && other !== name && !ignored(other));

      return open.map((other) => ({
        text: `the branch ${other} has ${count(Number(askGit('rev-list', '--count', `${id}..refs/heads/${other}`)), 'commit')} that ${name} doesn't`,
        hint: '',
        stops: branches === 'stop',
      }));
    });
}

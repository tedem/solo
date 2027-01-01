// Whether the commits of a push leave a clean history: in one line, finished, and nothing forgotten.
import picomatch from 'picomatch';
import { ADD_AGAIN, askGit, git, parentsOf, rebaseFrom } from './git.js';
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
 * The commits that branches and tags are on. One that isn't here is left out, and so is a tag on a file.
 *
 * @param {string[]} ids
 */
const commitsAt = (ids) =>
  ids.length === 0
    ? []
    : git(['cat-file', '--batch-check=%(objectname)'], ids.map((id) => `${id}^{commit}\n`).join(''))
        .split('\n')
        .filter((line) => /^[0-9a-f]+$/.test(line));

/** @param {string[]} heads @param {string[]} known Commits that are there, with all before them. Oldest first. */
const commitsSince = (heads, known) =>
  heads.length === 0
    ? []
    : // By standard input, for there may be thousands of tags.
      git(
        ['rev-list', '--reverse', '--topo-order', '--stdin', '--not', '--remotes'],
        `${[...heads, ...known.map((id) => `^${id}`)].join('\n')}\n`,
      )
        .split('\n')
        .filter(Boolean);

/**
 * The commits a push brings, oldest first: those the remote doesn't have, whether a branch, a tag, or another ref takes
 * them there. What is there already stays as it is.
 *
 * @param {import('./push.js').Pushed[]} pushed @param {string} [remote] Its name or address.
 */
export function newCommits(pushed, remote) {
  // Notes are commits of Git's own.
  const refs = pushed.filter(({ id, ref }) => id !== '' && !ref.startsWith('refs/notes/'));
  const heads = commitsAt(refs.map(({ id }) => id));
  const known = commitsAt(refs.map(({ before }) => before).filter(Boolean));
  const commits = commitsSince(heads, known);

  if (commits.length === 0) {
    return [];
  }

  // A tag may be there whose branch is gone.
  const there = new Set(commits);
  const names = refs.map(({ ref }) => ref);
  const tagged = (/** @type {string[]} */ ...args) =>
    git(['for-each-ref', 'refs/tags', '--format=%(refname) %(objectname) %(*objectname)', ...args])
      .split('\n')
      .map((line) => line.split(' '))
      .filter(([name]) => name && !names.includes(name))
      .map(([, id, commit]) => commit || id);
  const inside = tagged().filter((commit) => there.has(commit));

  return inside.length === 0 && tagged(`--contains=${commits[0]}`).length === 0
    ? commits
    : commitsSince(heads, [...known, ...(tagsOf(remote) ?? inside.filter((commit) => !heads.includes(commit)))]);
}

/**
 * The commits of the tags a remote has, or nothing when it doesn't answer. Asked only when it makes a difference, since
 * a tag here may never have been pushed.
 *
 * @param {string} [remote]
 */
function tagsOf(remote) {
  try {
    return remote
      ? commitsAt(
          git(['ls-remote', '--tags', '--refs', '--', remote])
            .split('\n')
            .filter(Boolean)
            .map((line) => line.split('\t')[0]),
        )
      : undefined;
  } catch {
    return undefined;
  }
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
  const tip = commits[commits.length - 1];
  const signing = unsigned && bare.length > 0 ? rebaseFrom(bare[0].slice(0, 7), tip, '--branches') : undefined;
  // A merge that isn't signed is made again itself.
  const remakes = signing && (signing.merges || parentsOf(bare[0]).length > 1);
  /** @type {Found[]} */
  const notSigned = !signing
    ? []
    : [
        {
          text: `${bare.length === 1 ? `${bare[0].slice(0, 7)} isn't` : `${bare.length} commits aren't`} signed`,
          hint: `Sign ${bare.length === 1 ? 'it' : 'them'}${remakes ? `. ${ADD_AGAIN}` : ''}:\ngit rebase ${signing.keep}--exec "git commit --amend --no-edit -S" ${signing.base}`,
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

      if (!unfinished || subject.search(pattern) === -1) {
        return [];
      }

      const { keep, base, merges: above } = rebaseFrom(id, tip, '--branches');

      return [
        {
          text: `${id} isn't finished: "${subject}"`,
          hint: `Join it with the commit it belongs to, or give it a message${above ? `. ${ADD_AGAIN}` : ''}:\ngit rebase -i ${keep}${base}`,
          stops: unfinished === 'stop',
        },
      ];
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

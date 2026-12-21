// `solo release`: the version, the tag message and the notes of the next release, from the
// commits since the last one. It only reads: the release itself stays with whoever makes it.
import { existsSync, readFileSync } from 'node:fs';
import { askGit, git } from './git.js';
import { count, plain, print, row, suggest } from './output.js';

/** @typedef {{ type: string, subject: string, breaks: string | null }} Change */

/** @type {Record<string, string | false>} */
const NOTES = { feat: 'Added', perf: 'Changed', revert: 'Changed', refactor: false, fix: 'Fixed' };

/** The kinds of change that call for a release, and the types of commits in each. */
const KINDS = { features: ['feat'], changes: ['perf', 'revert'], fixes: ['fix'] };

/** @param {string} range Or one commit, for all up to it. @returns {Change[]} */
function changes(range) {
  const log = git(['log', '--no-merges', '--reverse', '--format=%B%x00', range]);

  return log.split('\0').flatMap((message) => {
    const [, type, mark, subject] = /^(\w+)(?:\([^)]*\))?(!)?: (.+)/.exec(message.trim()) ?? [];
    const breaks = /^BREAKING[ -]CHANGE: ([\s\S]+?)(?=\n\n|\n[\w-]+: |$(?![\s\S]))/m
      .exec(message)?.[1]
      .replace(/\s+/g, ' ')
      .trim();

    return type ? [{ type: type.toLowerCase(), subject, breaks: breaks ?? (mark ? '' : null) }] : [];
  });
}

/** @param {string} text */
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** The page of the repository on GitHub, from `origin`. */
const page = () => /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(askGit('remote', 'get-url', 'origin'))?.[1];

/**
 * What the commits up to `at` since the version before it bring. `calls` is false when they
 * leave everything as it works, so that no release is due.
 *
 * @param {import('../types/index.js').ReleaseConfig} setting @param {string} [at] @param {string} [tag] The tag on `at`, when it is made already.
 */
function since({ prefix = 'v', kinds: own = KINDS }, at = 'HEAD', tag = '') {
  const last = askGit(
    'describe',
    '--tags',
    '--abbrev=0',
    `--match=${prefix}[0-9]*`,
    ...(tag ? [`--exclude=${tag}`] : []),
    at,
  );
  const all = changes(last ? `${last}..${at}` : at);
  const kinds = Object.keys(own).filter((kind) => all.some(({ type }) => own[kind].includes(type)));
  const breaking = all.filter(({ breaks }) => breaks !== null);

  return { last, all, kinds, breaking, calls: last === '' || kinds.length > 0 || breaking.length > 0 };
}

/**
 * The tag message: the project's own, or Solo's.
 *
 * @param {import('../types/index.js').ReleaseConfig} setting @param {string} version @param {ReturnType<typeof since>} found
 */
function messageOf({ message: own }, version, { last, all, kinds, breaking }) {
  if (own === undefined) {
    return `Release ${version}`;
  }

  const text = own({
    version,
    first: last === '',
    kinds,
    types: [...new Set(all.map(({ type }) => type))],
    breaking: breaking.length > 0,
  });

  if (typeof text !== 'string' || text.trim() === '') {
    throw new Error(`release.message gives no text for ${version}`);
  }

  return text.trim();
}

/** The versions the project's own files give at a commit. @param {string} at @returns {[string, string][]} */
function versionsAt(at) {
  /** @type {[string, string | undefined][]} */
  const found = ['package.json', 'composer.json'].map((file) => {
    try {
      return [file, JSON.parse(askGit('show', `${at}^{commit}:${file}`) || '{}').version];
    } catch {
      return [file, undefined];
    }
  });

  // The section of the package or the workspace, up to the next one.
  const cargo = /^\[(?:workspace\.)?package\]\n(?:(?!\[).*\n)*?version\s*=\s*"([^"]+)"/m.exec(
    askGit('show', `${at}^{commit}:Cargo.toml`),
  )?.[1];

  return /** @type {[string, string][]} */ (
    [...found, ['Cargo.toml', cargo]].filter(([, version]) => typeof version === 'string')
  );
}

/**
 * Checks the version tags of a push: that they are signed, and that their message is the one
 * of the release.
 *
 * @param {import('../types/index.js').SoloConfig} config
 * @param {import('./push.js').Pushed[]} pushed
 * @returns {{ tags: string[], found: { text: string, hint: string }[] }}
 */
export function checkTags({ tags: setting, release: releasing = {} }, pushed) {
  const { prefix = 'v' } = releasing;
  const { message: wanted = true, signed = true, version: same = true } = typeof setting === 'object' ? setting : {};
  const tags = (setting ? pushed : []).flatMap(({ id, ref }) => {
    const name = ref.startsWith('refs/tags/') ? ref.slice('refs/tags/'.length) : '';

    // Without an id the tag is being deleted.
    return name.startsWith(prefix) && /^\d/.test(name.slice(prefix.length)) && id !== '' ? [{ name, id }] : [];
  });

  const found = tags.flatMap(({ name, id }) => {
    const annotated = askGit('cat-file', '-t', id) === 'tag';
    const raw = annotated ? git(['cat-file', 'tag', id]) : '';
    const [text] = raw.slice(raw.indexOf('\n\n') + 2).split(/^-----BEGIN (?:PGP|SSH) SIGNATURE-----$/m);
    const message = text.trim();
    const isSigned = /^-----BEGIN (?:PGP|SSH) SIGNATURE-----$/m.test(raw);
    const fits =
      wanted === true ? messageOf(releasing, name.slice(prefix.length), since(releasing, `${id}^{commit}`, name)) : '';
    const right =
      !wanted || (wanted instanceof RegExp ? message.search(wanted) !== -1 : fits === '' || message === fits);
    const problems = [];

    if (!annotated && (wanted || signed)) {
      problems.push(`the tag ${name} has no message`);
    } else {
      if (!right) {
        problems.push(
          wanted instanceof RegExp
            ? `the message of ${name}, "${message}", does not fit ${wanted}`
            : `the message of ${name} is "${message}", but it must be "${fits}"`,
        );
      }

      if (signed && !isSigned) {
        problems.push(`the tag ${name} is not signed`);
      }
    }

    const suggested =
      wanted instanceof RegExp || fits === ''
        ? (right && message) || '<message>'
        : wanted
          ? fits
          : message || '<message>';
    const hint = `Make it again:\ngit tag -f ${signed ? '-s' : '-a'} ${name} -m "${suggested}" "${name}^{}"`;

    const version = same ? versionsAt(id).find(([, version]) => version !== name.slice(prefix.length)) : undefined;

    return [
      ...problems.map((text, index) => ({ text, hint: index === problems.length - 1 ? hint : '' })),
      ...(version
        ? [
            {
              text: `the tag is ${name}, but ${version[0]} says ${version[1]}`,
              hint: 'Commit the new version first, then tag that commit.',
            },
          ]
        : []),
    ];
  });

  return { tags: tags.map(({ name }) => name), found };
}

/**
 * @param {import('../types/index.js').SoloConfig} config @param {string[]} args
 */
export function release({ release: setting = {} }, [only, ...rest]) {
  const { prefix = 'v', notes: titles = {} } = setting;

  if (rest.length > 0 || (only !== undefined && !['--next', '--message', '--notes'].includes(only))) {
    throw new Error('solo release takes one of --next, --message and --notes, or nothing');
  }

  if (askGit('rev-parse', '--verify', '--quiet', 'HEAD') === '') {
    throw new Error('there is no commit to release yet');
  }

  const found = since(setting);
  const { last, all, kinds, breaking } = found;
  const version = /^(\d+)\.(\d+)\.(\d+)/.exec(last.slice(prefix.length));
  let next;

  if (last !== '' && !version) {
    throw new Error(`the last tag is ${last}, not a version such as ${prefix}1.2.3`);
  }

  if (!found.calls) {
    if (only) {
      throw new Error(`nothing to release: ${last} works the same as now`);
    }

    print(`${row('good', 'Nothing to release', `${last} works the same as now`)}\n`);
    return 0;
  }

  if (version) {
    const [major, minor, patch] = version.slice(1).map(Number);

    // Before 1.0.0 a breaking change raises the minor version.
    next =
      breaking.length > 0 && major > 0
        ? `${major + 1}.0.0`
        : breaking.length > 0 || kinds.includes('features')
          ? `${major}.${minor + 1}.0`
          : `${major}.${minor}.${patch + 1}`;
  } else {
    const own = existsSync('package.json') && JSON.parse(readFileSync('package.json', 'utf8')).version;
    // 0.0.0 stands for no version yet.
    next = own && own !== '0.0.0' ? own : '0.1.0';
  }

  const tag = `${prefix}${next}`;
  const message = messageOf(setting, next, found);
  /** @type {[string, string[]][]} */
  const parts = [['Breaking changes', breaking.map(({ subject, breaks }) => breaks || subject)]];

  for (const [type, title] of Object.entries({ ...NOTES, ...titles })) {
    if (title) {
      const lines = all
        .filter((change) => change.type === type && change.breaks === null)
        .map(({ subject }) => subject);
      const same = parts.find(([name]) => name === title);

      if (same) {
        same[1].push(...lines);
      } else {
        parts.push([title, lines]);
      }
    }
  }

  const sections = parts
    .filter(([, lines]) => lines.length > 0)
    .map(([title, lines]) => `### ${title}\n\n${lines.map((line) => `- ${capital(line)}`).join('\n')}`);
  const repository = page();

  if (repository) {
    sections.push(
      `**Full Changelog**: https://github.com/${repository}/${last ? `compare/${last}...${tag}` : `commits/${tag}`}`,
    );
  }

  const text = sections.join('\n\n');

  if (only) {
    // For a script or a file: only what was asked for.
    console.log({ '--next': next, '--message': message, '--notes': text }[only]);
    return 0;
  }

  print(row('good', tag, `${last ? `after ${last}` : 'the first release'}, ${count(all.length, 'commit')}`));
  print(`\n${plain(text)}\n`);
  print(`${suggest('To tag it:', `git tag -s ${tag} -m "${message}"`)}\n`);

  return 0;
}

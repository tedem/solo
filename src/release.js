// `solo release`: the version, the tag message, and the notes of the next release, from the
// commits since the last one. It only reads: The release itself stays with whoever makes it.
import { existsSync, readFileSync } from 'node:fs';
import { isStrict } from './config.js';
import { askGit, git } from './git.js';
import { count, plain, print, row, suggest } from './output.js';

/** @typedef {{ type: string, subject: string, breaks: string | null }} Change */

/** @type {Record<string, string | false>} */
const NOTES = { feat: 'Added', perf: 'Changed', revert: 'Changed', refactor: false, fix: 'Fixed' };

/** The headings of Keep a Changelog, in its order. */
const HEADINGS = ['Breaking changes', 'Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'];

/** The heading a feature belongs under when its verb says that it isn't new. @type {Record<string, string | false>} */
const VERBS = {
  ...Object.fromEntries(
    'adjust change extend improve increase limit lower move raise reduce rename reorder replace shorten simplify switch update'
      .split(' ')
      .map((verb) => [verb, 'Changed']),
  ),
  deprecate: 'Deprecated',
  delete: 'Removed',
  drop: 'Removed',
  remove: 'Removed',
};

/** The kinds of change that call for a release, and the types of commits in each. */
const KINDS = { features: ['feat'], changes: ['perf', 'revert'], fixes: ['fix'] };

/**
 * The commits a message takes back, by their hashes: in the footer `Refs:`, or in the words Git writes by itself.
 *
 * @param {string} message
 */
const takenBack = (message) =>
  /^revert(?:\([^)]*\))?!?: |^revert "/i.test(message)
    ? [...message.matchAll(/^(?:Refs: |This reverts commit )(.+)/gm)].flatMap(
        ([, hashes]) => hashes.match(/(?<![#\w])[0-9a-f]{7,64}\b/g) ?? [],
      )
    : [];

/**
 * The messages of the commits, oldest first. One that a later commit takes back was never released, so neither
 * of the two counts.
 *
 * @param {string} range
 */
function messages(range) {
  const commits = git(['log', '--no-merges', '--reverse', '--format=%H%n%B%x00', range])
    .split('\0')
    .map((text) => /^(\w+)\n([\s\S]*)$/.exec(text.trim()) ?? [])
    .map(([, id = '', message = '']) => ({ id, message: message.trim() }));
  /** @type {Set<string>} */
  const undone = new Set();

  // From the last one back: A revert that is itself taken back takes nothing back.
  for (const { id, message } of [...commits].reverse()) {
    const hashes = undone.has(id) ? [] : takenBack(message);
    const here = commits.filter((commit) => hashes.some((hash) => commit.id.startsWith(hash)));
    here.forEach((commit) => undone.add(commit.id));

    // One that also takes back something released still counts.
    if (hashes.length > 0 && here.length === hashes.length) {
      undone.add(id);
    }
  }

  return commits.filter(({ id }) => !undone.has(id)).map(({ message }) => message);
}

/** @param {string} range Or one commit, for all up to it. @returns {Change[]} */
function changes(range) {
  return messages(range).flatMap((message) => {
    const [, type, mark, subject] = /^(\w+)(?:\([^)]*\))?(!)?: (.+)/.exec(message) ?? [];
    const breaks = /^BREAKING[ -]CHANGE:\s+([\s\S]+?)(?=\n\n|\n[\w-]+: |$(?![\s\S]))/m
      .exec(message)?.[1]
      .replace(/\s+/g, ' ')
      .trim();

    return type ? [{ type: type.toLowerCase(), subject, breaks: breaks ?? (mark ? '' : null) }] : [];
  });
}

/** @param {string} text */
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** Whether a tag is on a commit that comes after this one. @param {string} tag */
const isBefore = (tag) => askGit('merge-base', 'HEAD', tag) === askGit('rev-parse', 'HEAD');

/** The page of the repository on GitHub, from `origin`. */
const page = () => /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(askGit('remote', 'get-url', 'origin'))?.[1];

/**
 * What the commits up to `at` since the full version before it bring; pre-releases in between don't count. `calls` is false when they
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
    `--exclude=${prefix}[0-9]*.[0-9]*.[0-9]*-*`,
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

/** A version as Semantic Versioning writes it. */
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;

/**
 * Why a tag has no name for a release, or an empty string. One without a version in it is a tag of another kind.
 *
 * @param {string} name @param {true | RegExp} wanted @param {string} prefix
 */
function nameProblem(name, wanted, prefix) {
  const [, major, minor, patch = '0', rest = ''] = /(?:^|\D)(\d+)\.(\d+)(?:\.(\d+))?(-[\w.-]+)?/.exec(name) ?? [];

  if (major === undefined) {
    return '';
  }

  if (wanted instanceof RegExp) {
    return name.search(wanted) === -1 ? `the name of the tag ${name} doesn't fit ${wanted}` : '';
  }

  return name.startsWith(prefix) && VERSION.test(name.slice(prefix.length))
    ? ''
    : `the tag is named "${name}", not "${prefix}${major}.${minor}.${patch}${rest}"`;
}

/**
 * What is wrong with the tags as such, before what is in them: their names, and that a pushed one stays.
 *
 * @param {import('../types/index.js').TagsConfig} setting @param {string} prefix
 * @param {import('./push.js').Pushed[]} pushed
 */
function checkNames({ name: wanted = false, keep = false }, prefix, pushed) {
  return pushed.flatMap(({ id, ref, before }) => {
    const name = ref.replace(/^refs\/tags\//, '');

    if (name === ref) {
      return [];
    }

    if (keep && before !== '' && before !== id && name.startsWith(prefix) && /^\d/.test(name.slice(prefix.length))) {
      return [
        {
          ref,
          text: `this push ${id === '' ? 'deletes' : 'moves'} the tag ${name}`,
          hint: 'Others may have it already. The next version puts right what is wrong in it.',
        },
      ];
    }

    const text = wanted && id !== '' ? nameProblem(name, wanted, prefix) : '';

    return text
      ? [{ ref, text, hint: `Tag the commit again under the right name, and take this one away:\ngit tag -d ${name}` }]
      : [];
  });
}

/** Whether Git knows the key of a signed tag, and the signature is good. @param {string} id */
const isVerified = (id) => askGit('verify-tag', '--format=%(objectname)', id) !== '';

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
  const own = typeof setting === 'object' ? setting : {};
  const { message: wanted = true, signed = true, version: same = true, verify = false, commit = false } = own;
  const named = setting ? checkNames(own, prefix, pushed) : [];
  // One with another name is made again, so what is in it doesn't matter yet.
  const rest = (setting ? pushed : []).filter(({ ref }) => !named.some((one) => one.ref === ref));
  const tags = rest.flatMap(({ id, ref }) => {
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
            ? `the message of ${name}, "${message}", doesn't fit ${wanted}`
            : `the message of ${name} is "${message}", but it must be "${fits}"`,
        );
      }

      if (signed && !isSigned) {
        problems.push(`the tag ${name} isn't signed`);
      }
    }

    const release = `chore: release ${name.slice(prefix.length)}`;
    const subject = commit ? askGit('show', '-s', '--format=%s', `${id}^{commit}`) : '';
    // A scope names the package, and a squash merge adds its number.
    const isRelease = subject.replace(/^chore\([^)]+\):/, 'chore:').replace(/ \(#\d+\)$/, '') === release;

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
      ...(verify && isSigned && !isVerified(id)
        ? [
            {
              text: `Git can't verify the signature of ${name}`,
              hint: `See why. For an SSH key, Git needs gpg.ssh.allowedSignersFile:\ngit verify-tag ${name}`,
            },
          ]
        : []),
      ...(commit && !isRelease
        ? [{ text: `the tag ${name} is on "${subject}"`, hint: `Tag the commit of the release, "${release}".` }]
        : []),
    ];
  });

  return { tags: tags.map(({ name }) => name), found: [...named.map(({ text, hint }) => ({ text, hint })), ...found] };
}

/**
 * What to do for the release. The strict style has a commit of its own for the version.
 *
 * @param {string} next @param {string} tag @param {string} message @param {boolean} strict
 */
function steps(next, tag, message, strict) {
  const tagIt = `git tag -s ${tag} -m "${message}"`;

  if (!strict) {
    return suggest('To tag it:', tagIt);
  }

  const files = versionsAt('HEAD').filter(([, version]) => version !== next);
  const branch = askGit('symbolic-ref', '--quiet', '--short', 'HEAD') || 'main';

  return [
    ...(files.length > 0
      ? [
          suggest(
            `Write ${next} in ${files.map(([file]) => file).join(' and ')}, add what changed, and commit it:`,
            `git commit -S -m "chore: release ${next}"`,
          ),
        ]
      : []),
    suggest('Tag that commit, and push both together:', `${tagIt}\n      git push --atomic origin ${branch} ${tag}`),
  ].join('\n');
}

/**
 * @param {import('../types/index.js').SoloConfig} config @param {string[]} args
 */
export function release(config, [only, ...rest]) {
  const { release: setting = {} } = config;
  const { prefix = 'v', notes: titles = {}, verbs: own = false } = setting;
  const verbs = own ? { ...VERBS, ...(own === true ? {} : own) } : {};

  if (rest.length > 0 || (only !== undefined && !['--next', '--message', '--notes'].includes(only))) {
    throw new Error('solo release takes one of --next, --message, and --notes, or nothing');
  }

  if (askGit('rev-parse', '--verify', '--quiet', 'HEAD') === '') {
    throw new Error('there is no commit to release yet');
  }

  const found = since(setting);
  const { last, all, kinds, breaking } = found;
  const version = /^(\d+)\.(\d+)\.(\d+)/.exec(last.slice(prefix.length));
  /** @type {string} */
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
    // 0.0.0 stands for no version yet. After a pre-release comes the version it was for.
    next =
      own && own !== '0.0.0' ? (askGit('tag', '--list', `${prefix}${own}`) ? own.replace(/-.*$/, '') : own) : '0.1.0';
  }

  // One that another branch has, such as that of a hotfix, is taken.
  /** @type {string[]} */
  const taken = [];

  while (version && askGit('tag', '--list', `${prefix}${next}`) !== '') {
    if (isBefore(`${prefix}${next}`)) {
      throw new Error(
        `${prefix}${next} is on a later commit than this one. Bring in what is there with "git pull" first`,
      );
    }

    taken.push(`${prefix}${next}`);
    const [major, minor, patch] = next.split('.').map(Number);
    next = patch > 0 ? `${major}.${minor}.${patch + 1}` : minor > 0 ? `${major}.${minor + 1}.0` : `${major + 1}.0.0`;
  }

  const tag = `${prefix}${next}`;
  const message = messageOf(setting, next, found);
  /** @type {[string, string[]][]} */
  const parts = [['Breaking changes', breaking.map(({ subject, breaks }) => breaks || subject)]];

  const put = (/** @type {string} */ title, /** @type {string[]} */ lines) => {
    const same = parts.find(([name]) => name === title);

    if (same) {
      same[1].push(...lines);
    } else {
      parts.push([title, lines]);
    }
  };

  for (const [type, title] of Object.entries({ ...NOTES, ...titles })) {
    if (title) {
      // Also without lines: A heading keeps its place for the types that share it.
      put(title, []);

      for (const { subject } of all.filter((change) => change.type === type && change.breaks === null)) {
        const verb = subject.split(' ', 1)[0].toLowerCase();
        put((title === 'Added' && Object.hasOwn(verbs, verb) && verbs[verb]) || title, [subject]);
      }
    }
  }

  if (own) {
    // Headings of the project's own come last, in their order.
    const place = (/** @type {string} */ title) =>
      HEADINGS.includes(title) ? HEADINGS.indexOf(title) : HEADINGS.length;
    parts.sort(([one], [other]) => place(one) - place(other));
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

  print(
    row(
      'good',
      tag,
      `${last ? `after ${last}` : 'the first release'}, ${count(all.length, 'commit')}${taken.length > 0 ? `, since another branch has ${taken.join(' and ')}` : ''}`,
    ),
  );
  print(`\n${plain(text)}\n`);
  print(`${steps(next, tag, message, isStrict(config))}\n`);

  return 0;
}

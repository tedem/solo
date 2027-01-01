// What `solo init` finds out about a project, to write a config that fits it. It only reads.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import picomatch from 'picomatch';
import { git } from './git.js';
import { foundTextlintrc } from './text.js';

/** @typedef {{ scripts?: Record<string, unknown>, bin?: unknown }} Manifest */

/** Files that are code by their ending, styles and markup of an app included. */
const CODE =
  /\.([cm]?[jt]sx?|vue|svelte|astro|css|s[ac]ss|less|html|php|twig|rs|go|py|rb|erb|swift|kts?|java|cs|fs|dart|exs?|c|cc|cpp|h|hpp|m|mm|lua|sh|sql|zig|scala|clj|hs|ml)$/i;

/** The instructions of a skill, which are what it does, not a text about it. */
const SKILL = /(^|\/)SKILL\.md$/;

/** What a skill keeps beside its instructions. */
const OF_SKILL = new Set(['agents', 'assets', 'references', 'scripts']);

/** Folders that hold no code of the app, whatever is in them: Those with a dot in front are left out too. */
const NOT_APP = new Set(
  `test tests __tests__ spec specs e2e cypress playwright fixtures __mocks__ doc docs example examples demo demos
  bench benches benchmark benchmarks script scripts tool tools tooling dev deploy docker ci art build dist out output
  coverage target node_modules vendor bower_components patches stubs`.split(/\s+/),
);

/** Folders that go out with an app as they are, pictures and fonts too. */
const ASSETS = new Set(['public', 'static']);

/** At the top of a project these are settings, not code. */
const SETTINGS =
  /(^\.|[.-](config|conf|setup|workspace|test|spec)\.|^(gulpfile|gruntfile|jakefile|rakefile|setup|conftest|noxfile|rector|ecs)\.|\.sh$|^_ide_helper)/i;

/** Files of one language at the top, where a new one is code as well. */
const ALIKE = /\.(go|py|rs|rb|swift|c|cc|cpp|h|lua|zig)$/i;

/** Tests the rules of radar don't know by themselves. */
const TESTS = [
  'test/**',
  'spec/**',
  'e2e/**',
  'cypress/**',
  '__tests__/**',
  '*/**/{test,tests,__tests__}/**',
  '**/*.spec.{js,jsx,ts,tsx,mjs,cjs}',
  '**/*_test.go',
  '**/{test_*,*_test,conftest}.py',
  '*Tests/**',
];

/** Build files the rules of radar don't know by themselves. */
const BUILD = [
  '**/Cargo.toml',
  'Cargo.lock',
  '**/go.{mod,sum}',
  '**/pyproject.toml',
  '{requirements*.txt,poetry.lock,uv.lock,setup.py,setup.cfg}',
  'Gemfile{,.lock}',
  '**/Package.{swift,resolved}',
  '**/*.{gradle,gradle.kts}',
  '**/pubspec.{yaml,lock}',
  '*/**/package.json',
  '*/**/composer.json',
  '*/**/tsconfig{,.*}.json',
  '{pnpm-workspace.yaml,turbo.json,nx.json,lerna.json}',
  '{webpack,rollup,esbuild,tsup,tsdown,next,nuxt,astro,svelte}.config.{js,ts,mjs,mts,cjs}',
];

/** A name in a glob, so that its own characters aren't read as one. @param {string} name */
const literal = (name) => name.replace(/[\\*?[\]{}()!+]/g, '\\$&');

/** @param {string} cwd @param {string} name @returns {any} */
function json(cwd, name) {
  try {
    return JSON.parse(readFileSync(join(cwd, name), 'utf8')) ?? {};
  } catch {
    return {};
  }
}

/** The project's files that Git doesn't ignore. @param {string} cwd */
const filesIn = (cwd) =>
  git(['-C', cwd, 'ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean);

/** Whether a command of the package is in `bin/`; elsewhere that folder is for the people working on it. @param {Manifest} manifest */
const hasCommands = ({ bin }) => /(^|["/])bin\//.test(JSON.stringify(bin ?? ''));

/**
 * Globs for the app's own code, skills included.
 *
 * @param {string[]} files
 * @param {boolean} commands Whether `bin/` is code.
 */
function appOf(files, commands) {
  /** @type {Set<string>} */
  const globs = new Set();
  // A repository that is one skill.
  const isSkill = files.some((file) => file === 'SKILL.md');

  for (const file of files) {
    const [top, ...rest] = file.split('/');

    if (rest.length === 0) {
      if (SKILL.test(file) || (CODE.test(file) && !SETTINGS.test(file))) {
        globs.add(ALIKE.test(file) ? `*${file.slice(file.lastIndexOf('.'))}` : literal(file));
      }
    } else if (isSkill && OF_SKILL.has(top)) {
      globs.add(`${top}/**`);
    } else if (top === 'bin') {
      if (commands) {
        globs.add('bin/**');
      }
    } else if (
      !top.startsWith('.') &&
      !NOT_APP.has(top.toLowerCase()) &&
      !top.endsWith('Tests') &&
      (ASSETS.has(top) || CODE.test(file) || SKILL.test(file))
    ) {
      globs.add(`${literal(top)}/**`);
    }
  }

  // Assets alone are no app yet.
  return [...globs].every((glob) => ASSETS.has(glob.slice(0, -3))) ? [] : [...globs].sort();
}

/** Those of the globs that match a file. @param {string[]} globs @param {string[]} files */
const matching = (globs, files) => {
  return globs.filter((glob) => {
    const match = picomatch(glob, { dot: true });

    return files.some((file) => match(file));
  });
};

/**
 * Commands the project has tools for, to propose: Nothing here is turned on by itself.
 *
 * @param {string} cwd
 * @param {string[]} files
 */
function commandsOf(cwd, files) {
  const npm = json(cwd, 'package.json');
  const composer = json(cwd, 'composer.json');
  const tools = { ...npm.dependencies, ...npm.devDependencies };
  const php = { ...composer.require, ...composer['require-dev'] };
  const has = (/** @type {string[]} */ ...names) => names.some((name) => files.includes(name));
  const manager = has('pnpm-lock.yaml')
    ? 'pnpm'
    : has('yarn.lock')
      ? 'yarn'
      : has('bun.lock', 'bun.lockb')
        ? 'bun'
        : 'npm';
  /** @type {[string, string][]} */
  const staged = [];
  /** @type {string[]} */
  const prePush = [];

  if (tools['vite-plus']) {
    staged.push(['**/*', 'vp check --fix']);
  } else if (tools['@biomejs/biome']) {
    staged.push(['*', 'biome check --write --no-errors-on-unmatched']);
  } else {
    if (tools.eslint) {
      staged.push([tools.typescript ? '*.{js,jsx,ts,tsx}' : '*.{js,jsx}', 'eslint --fix']);
    }

    if (tools.prettier) {
      staged.push(['*.{css,json,md}', 'prettier --write']);
    }
  }

  if (php['laravel/pint']) {
    staged.push(['*.php', 'vendor/bin/pint']);
  } else if (php['friendsofphp/php-cs-fixer']) {
    staged.push(['*.php', 'vendor/bin/php-cs-fixer fix']);
  }

  if (has('Cargo.toml')) {
    staged.push(['*.rs', `rustfmt --edition ${editionOf(cwd)}`]);
  }

  if (has('go.mod')) {
    staged.push(['*.go', 'gofmt -w']);
  }

  for (const name of ['check', 'lint', 'types:check', 'type-check', 'typecheck', 'test']) {
    const script = npm.scripts?.[name];

    // What `npm init` writes is no test.
    if (typeof script === 'string' && !script.includes('no test specified')) {
      prePush.push(manager === 'npm' && name === 'test' ? 'npm test' : `${manager} run ${name}`);
    }
  }

  if (composer.scripts?.test) {
    prePush.push('composer test');
  } else if (has('artisan')) {
    prePush.push('php artisan test');
  }

  if (has('Cargo.toml')) {
    prePush.push('cargo test');
  }

  if (has('go.mod')) {
    prePush.push('go test ./...');
  }

  return { staged, prePush };
}

/** The edition of Rust, which rustfmt doesn't read by itself. @param {string} cwd */
const editionOf = (cwd) => /^edition\s*=\s*"(\d+)"/m.exec(readFileSync(join(cwd, 'Cargo.toml'), 'utf8'))?.[1] ?? '2021';

/** A string as the config writes it. @param {string} text */
const quoted = (text) => `'${text.replace(/[\\']/g, '\\$&')}'`;

/** A list on one line, or one item a line when it is long. @param {string[]} items @param {string} indent */
function listed(items, indent) {
  const line = `[${items.map(quoted).join(', ')}]`;

  return line.length < 90 ? line : `[\n${items.map((item) => `${indent}  ${quoted(item)},\n`).join('')}${indent}]`;
}

/** Puts `by` in the place of `part`. @param {string} text @param {RegExp} part @param {string} by */
function swap(text, part, by) {
  if (!part.test(text)) {
    throw new Error(`the config to start with has no ${part}`);
  }

  return text.replace(part, () => by);
}

/**
 * Fits the config to start with to the project.
 *
 * @param {string} template
 * @param {string} [cwd]
 * @returns {{ text: string, note: string }} The note says what was found.
 */
export function fitted(template, cwd = process.cwd()) {
  const files = filesIn(cwd);
  const { staged, prePush } = commandsOf(cwd, files);
  let text = template;
  let note = 'for Laravel';

  if (staged.length > 0) {
    const lines = staged.map(([files, command]) => `  //   ${quoted(files)}: ${quoted(command)},\n`).join('');
    text = swap(text, /  \/\/ staged: \{\n(?:  \/\/   .*\n)+  \/\/ \},\n/, `  // staged: {\n${lines}  // },\n`);
  }

  if (prePush.length > 0) {
    text = swap(text, /  \/\/ prePush: .*\n/, `  // prePush: [${prePush.map(quoted).join(', ')}],\n`);
  }

  const textlintrc = foundTextlintrc(cwd);

  if (textlintrc) {
    text = swap(
      text,
      /  \/\/ text: .*\n/,
      `  // text: true, // Markdown and text files follow the rules in ${textlintrc}\n`,
    );
  }

  // The rules of radar know the folders of a Laravel app.
  if (existsSync(join(cwd, 'artisan'))) {
    const lines = `      // The folders of a Laravel app are known. If you have code in others, name them: \`feat\` and \`fix\` need a change there.
      // 'type-fits-files': [2, 'always', { add: { app: ['packages/**'] } }],
`;

    return { text: swap(text, TYPES, lines), note };
  }

  const app = appOf(files, hasCommands(json(cwd, 'package.json')) || hasCommands(json(cwd, 'composer.json')));

  if (app.length === 0) {
    const lines = `      // Whether the type fits the changed files. Off, since there was no code yet: Name where yours is to turn it on.
      'type-fits-files': [0],
      // 'type-fits-files': [2, 'always', { app: ['src/**'] }],
`;

    return { text: swap(text, TYPES, lines), note: 'no code found yet' };
  }

  const add = Object.entries({ tests: matching(TESTS, files), build: matching(BUILD, files) })
    .filter(([, globs]) => globs.length > 0)
    .map(([kind, globs]) => `            ${kind}: ${listed(globs, '            ')},\n`)
    .join('');
  const lines = `      // Where your code is: \`feat\` and \`fix\` need a change there. Found by \`solo init\`; keep it as the project grows.
      'type-fits-files': [
        2,
        'always',
        {
          app: ${listed(app, '          ')},
${add && `          add: {\n${add}          },\n`}        },
      ],
`;
  const names = app.map((glob) => glob.replace(/\*\*$/, ''));
  note = `code in ${names.slice(0, 3).join(', ')}${names.length > 3 ? `, and ${names.length - 3} more` : ''}`;

  return { text: swap(text, TYPES, lines), note };
}

/** The part of the config to start with that says where the code is. */
const TYPES = /      \/\/ Where your code is.*\n      \/\/ 'type-fits-files'.*\n/;

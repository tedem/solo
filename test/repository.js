// The throwaway repository that each runs in, and what the tests do there.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';

export const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
export const BIN = join(PACKAGE, 'bin/solo.js');

/** @type {string} */
export let dir;

// Nothing of the developer's own Git and Solo setup, nor of a hook running these tests.
export const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT|SOLO)(_|$)/.test(key)));
Object.assign(env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', NO_COLOR: '1' });
delete env.CI;
delete env.FORCE_COLOR;

/** @param {string} command @param {string[]} args @param {string} [input] */
export function run(command, args, input) {
  const { status, stdout, stderr } = spawnSync(command, args, { cwd: dir, env, input, encoding: 'utf8' });
  return { status, output: stdout + stderr };
}

/** @param {string[]} args */
export const solo = (...args) => run(process.execPath, [BIN, ...args]);
/** @param {string[]} args */
export const git = (...args) => run('git', args);
/** @param {string} path @param {string} content */
export const write = (path, content) => writeFileSync(join(dir, path), content);
/** @param {string} path */
export const read = (path) => readFileSync(join(dir, path), 'utf8');
/** @param {string} body */
export const config = (body) => write('solo.config.js', `export default ${body};\n`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'solo-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env });
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  write('package.json', '{\n  "name": "x",\n  "type": "module"\n}\n');
  write('.gitignore', 'node_modules\n');
  // As npm would install it.
  mkdirSync(join(dir, 'node_modules/@tedem'), { recursive: true });
  mkdirSync(join(dir, 'node_modules/.bin'));
  symlinkSync(PACKAGE, join(dir, 'node_modules/@tedem/solo'));
  symlinkSync(BIN, join(dir, 'node_modules/.bin/solo'));
});

/** The first commit, which has a message of its own. The files of the test are no change after it. */
export const begin = () => {
  write('.git/info/exclude', '*\n');
  git('commit', '-q', '--allow-empty', '-m', 'chore: init');
};

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Makes files with their folders. @param {Record<string, string>} files */
export function files(files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    write(path, content);
  }
}

// Put together here, so that this file holds no secret itself.
export const TOKEN = `ghp_${'a1B2'.repeat(9)}`;

/** A command that makes a repository of its own, as a test of a project may, and a commit in it. */
export const MAKES_REPOSITORY = `import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cwd = mkdtempSync(join(tmpdir(), 'solo-own-'));
const git = (...args) => execFileSync('git', args, { cwd });
git('init', '-q');
git('-c', 'user.name=Own', '-c', 'user.email=own@example.com', 'commit', '-q', '--allow-empty', '-m', 'own');
rmSync(cwd, { recursive: true, force: true });
`;

/** Makes a remote, and pushes `main` to it. */
export function withRemote() {
  const remote = join(dir, 'node_modules/remote.git');
  run('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  git('remote', 'add', 'origin', remote);
  git('add', '-A');
  git('commit', '-q', '--no-verify', '-m', 'chore: init');
}

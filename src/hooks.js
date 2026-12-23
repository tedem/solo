import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askGit } from './git.js';

/** Where a project may keep hooks of its own. */
export const HOOKS_DIR = '.solo';

/** Where Git looks: a folder Solo writes and Git leaves out, so that nothing goes to the repository. */
const RUNNERS_DIR = `${HOOKS_DIR}/_`;

const HOOKS = [
  'applypatch-msg',
  'commit-msg',
  'post-applypatch',
  'post-checkout',
  'post-commit',
  'post-merge',
  'post-rewrite',
  'pre-applypatch',
  'pre-auto-gc',
  'pre-commit',
  'pre-merge-commit',
  'pre-push',
  'pre-rebase',
  'prepare-commit-msg',
];

/** The hooks Solo has a command for, which run without a file of the project's own. */
const OWN = ['commit-msg', 'pre-commit', 'pre-push'];

/**
 * Git runs a hook at the top of the worktree it is for, so the paths in it are that worktree's own.
 *
 * @param {string} name @param {string} solo The command that runs Solo.
 * @param {string} missing The test in `sh` for a worktree whose packages are not installed.
 */
const runner = (name, solo, missing) => `#!/usr/bin/env sh
# Written by "solo install". Runs ${HOOKS_DIR}/${name} when there is one${OWN.includes(name) ? `, and "solo ${name}" when not` : ''}.
hook="${HOOKS_DIR}/${name}"
${OWN.includes(name) ? '' : '[ -f "$hook" ] || exit 0\n'}[ "\${SOLO-}" = "0" ] && exit 0

# Setup of your own for every project, such as a PATH for Git clients.
init="\${XDG_CONFIG_HOME:-$HOME/.config}/solo/init.sh"
[ -f "$init" ] && . "$init"

export PATH="node_modules/.bin:$PATH"
${
  OWN.includes(name)
    ? `
if [ -f "$hook" ]; then
  sh -e "$hook" "$@"
elif ${missing}; then
  # A branch from before Solo has nothing to check.
  grep -Eq '"@tedem/solo"|solo install' package.json 2>/dev/null || exit 0
  printf '\\n  ✕ Solo isn'\\''t installed in this folder\\n    Run "npm install", then try again.\\n\\n' >&2
  exit 1
else
  ${solo} ${name} "$@"
fi
`
    : 'sh -e "$hook" "$@"\n'
}code=$?

if [ $code = 127 ]; then
  echo "solo: a command in the hook ${name} wasn't found. Run \\"npm install\\", or add its folder to PATH in $init." >&2
fi

exit $code
`;

/** Solo's own repository has no installed copy to run. */
function soloCommand() {
  try {
    return JSON.parse(readFileSync('package.json', 'utf8')).name === '@tedem/solo' ? 'node bin/solo.js' : 'solo';
  } catch {
    return 'solo';
  }
}

/**
 * The folder for the hooks, which every worktree shares as it shares the config of Git: the one of the main
 * worktree, since another may be removed. Its full path, for a path alone would be looked for in each of them.
 */
function runnersDir() {
  const [first = ''] = askGit('worktree', 'list', '--porcelain').split('\n\n');
  const [, main] = /^worktree (.+)$/m.exec(first) ?? [];

  // A bare repository has no files of its own, and a submodule is listed by its folder in `.git`.
  return main && existsSync(join(main, '.git')) ? `${main}/${RUNNERS_DIR}` : RUNNERS_DIR;
}

/**
 * Points Git at the project's hooks.
 *
 * @returns {string} Why it could not, or an empty string.
 */
export function installHooks() {
  if (process.env.SOLO === '0') {
    return 'SOLO=0 is set';
  }

  if (!existsSync('.git')) {
    return "this isn't the top of a Git repository";
  }

  const dir = runnersDir();
  const { error, status, stderr } = spawnSync('git', ['config', 'core.hooksPath', dir], { encoding: 'utf8' });

  if (error || status !== 0) {
    return error ? "Git wasn't found" : stderr.trim();
  }

  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.gitignore'), '*\n');

  const solo = soloCommand();
  // The project's own copy, not whatever else is called `solo` on this computer.
  const missing = solo === 'solo' ? '[ ! -e node_modules/.bin/solo ]' : '[ ! -d node_modules ]';

  for (const hook of HOOKS) {
    writeFileSync(join(dir, hook), runner(hook, solo, missing), { mode: 0o755 });
  }

  return '';
}

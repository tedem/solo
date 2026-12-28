// Solo checks its own commits; CONTRIBUTING.md explains the rules. This file is for this repository only:
// what other projects get is `templates/solo.config.js`. The hooks run Solo from bin/, not from node_modules/.
import { defineConfig } from '@tedem/solo';

export default defineConfig({
  commitMessage: {
    style: 'strict',
    rules: {
      // What each kind of file is here. The app is what the package brings to a project.
      'type-fits-files': [
        2,
        'always',
        {
          app: ['bin/**', 'src/**', 'templates/**', 'types/**'],
          tests: ['test/**'],
          docs: ['**/*.md', '.github/assets/**'],
          build: ['package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.js'],
          ci: ['.github/workflows/**'],
          server: false,
        },
      ],
      'names-spelled-by-makers': [2, 'always', { add: ['Solo'] }],
    },
  },
  secrets: true,
  conflicts: true,
  // Printing is what these do.
  debug: { ignore: ['bin/solo.js', 'src/**', 'test/**'] },
  todos: true,
  whitespace: true,
  fileNames: true,
  fileSize: '5 MB',
  lockfile: true,
  author: true,
  // The writing style of the shared rules.
  text: { style: 'strict' },
  branch: { words: 5 },
  // Straight to main is fine; its history stays.
  protect: { direct: true },
  history: true,
  tags: { name: true, keep: true, commit: true, verify: true },
  release: { verbs: true },
  // `npx solo` would look for an installed copy; here the code itself runs.
  agents: { use: ['claude'], command: 'node bin/solo.js', limits: true },
  // Before each commit, for the staged files.
  staged: {
    // Formats them, and fixes or reports what the linter finds.
    '**/*': ['vp check --fix'],
  },
  // Before each push.
  prePush: ['npm run check', 'npm run types:check', 'npm test'],
  // What passed for a commit doesn't run again for it.
  remember: true,
});

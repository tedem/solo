// Formatting and linting with `vp check`, in the style of our other projects. Nothing is built here.
import { defineConfig } from 'vite-plus';

export default defineConfig({
  lint: {
    options: {
      denyWarnings: true,
      typeAware: true,
    },
    overrides: [
      {
        // `test()` of Node.js gives a promise that the runner itself waits for.
        files: ['test/**'],
        rules: { 'typescript/no-floating-promises': 'off' },
      },
    ],
  },
  fmt: {
    semi: true,
    singleQuote: true,
    trailingComma: 'all',
    bracketSpacing: true,
    arrowParens: 'always',
    printWidth: 120,
    tabWidth: 2,
    endOfLine: 'lf',
    // Drawn as they are; the page that makes the images is laid out by hand.
    ignorePatterns: ['.github/assets/**'],
    overrides: [
      {
        files: ['**/*.md'],
        options: {
          proseWrap: 'preserve',
        },
      },
    ],
  },
});

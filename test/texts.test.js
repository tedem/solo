// The checks of Markdown and text files.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BIN, begin, config, dir, git, read, run, solo, write } from './repository.js';

test('texts: What is always a mistake stops a commit, without a setting', () => {
  begin();
  write('.git/info/exclude', 'node_modules\n');
  write('a.md', 'All is well.\n');
  git('add', '.');
  assert.match(solo('pre-commit').output, /✓ Texts +1 file\n/);
  git('commit', '-q', '-m', 'docs: add page');

  // Only what the commit adds counts, as it is staged.
  write('a.md', 'All is well.\n\nOpen the\nthe page.\n');
  git('add', '.');
  write('a.md', 'All is well.\n');
  write('b.md', 'Not staged: the the.\n');
  const stopped = solo('pre-commit');
  assert.equal(stopped.status, 1);
  assert.match(
    stopped.output,
    /✕ Texts +1 problem\n\n {4}✕ write "the", not "the the" in a\.md:3 text: repeatedWords\n/,
  );
  git('commit', '-q', '--no-verify', '-m', 'docs: add more');

  write('a.md', 'All is well.\n\nOpen the\nthe page.\n\nMore.\n');
  git('add', 'a.md');
  assert.equal(solo('pre-commit').status, 0, 'what was there is left alone');

  config('{ text: false }');
  write('a.md', 'the the\n');
  git('add', 'a.md');
  const off = solo('pre-commit');
  assert.equal(off.status, 0);
  assert.doesNotMatch(off.output, /Texts/);
  assert.match(solo('text').output, /! Texts +off in solo\.config\.js/);

  git('rm', '-q', '--cached', 'a.md');
  rmSync(join(dir, 'solo.config.js'));
  write('a.js', '// the the\n');
  git('add', 'a.js');
  assert.doesNotMatch(solo('pre-commit').output, /Texts/, 'nothing is said without a text');
});

test('texts: an invisible character is named by its own code, and any name is read', () => {
  write('a.md', 'Take\uFEFF this.\n');
  assert.match(solo('text', 'a.md').output, /U\+FEFF/);
  write('2: a.md', 'Take the the pen.\n');
  git('add', '2: a.md');
  assert.match(solo('pre-commit').output, /repeatedWords/, 'a name that looks like a stage');
  git('rm', '-q', '-f', '2: a.md');
  write('a.md', 'Take the\uFEFF the pen.\n');
  solo('text', '--fix', 'a.md');
  assert.equal(read('a.md'), 'Take the pen.\n', 'a repeated word goes with it');
});

test('texts: The basic checks find mistakes, and leave alone what may be right', () => {
  const wrong = {
    'Go to the the page.': 'repeatedWords',
    'This is a a page.': 'repeatedWords',
    'Take\u200B this.': 'invisible',
    'Take\uFEFF this.': 'invisible',
    'Red\u001B[31m text.': 'control',
    'A caf\uFFFD opens.': 'broken',
  };

  for (const [text, name] of Object.entries(wrong)) {
    write('a.md', `${text}\n`);
    const found = solo('text', 'a.md');
    assert.equal(found.status, 1, text);
    assert.match(found.output, new RegExp(`1 problem\\n[^]*a\\.md:1\\s+text: ${name}\\n`), text);
  }

  const right = [
    'He had had enough, and that that is so is what it is. Bye bye.',
    'A family: 👨‍👩‍👧. A flag: 🏳️‍🌈. Persian: می‌خواهم.',
    'ภาษา\u200Bไทย',
    '東京\u200B都',
    'The The is a band. Plan A a day later. Say "the the" and `the the`.',
    '```\nthe the\u200B\n```',
    '> the the',
    'A form feed\fand a tab\tare fine.',
    'Twice, on purpose: the the <!-- solo-allow -->',
    '<!-- textlint-disable -->\n\nthe the\n\n<!-- textlint-enable -->',
  ];

  for (const text of right) {
    write('a.md', `${text}\n`);
    const found = solo('text', 'a.md');
    assert.equal(found.status, 0, `${text}\n${found.output}`);
  }

  write('a.md', '\uFEFFAll is well.\n');
  assert.equal(solo('text', 'a.md').status, 0, 'the mark at the start of a file');

  // Words are doubled correctly in other languages.
  write('README.tr.md', 'Yavaş yavaş, tek tek. the the\n');
  write('page.md', 'Der Zug fährt an an der Tür, und das ist nicht gut.\n');
  write('LICENSE.txt', 'the the\n');
  assert.equal(solo('text').status, 0);
  config('{ text: { english: true } }');
  assert.match(solo('text').output, /3 problems|2 problems/);
});

test('texts: Checks can be turned off, changed, and added, and files chosen', () => {
  write('a.md', 'Go to the the acme page.\n');
  write('b.mdx', 'Go to the the page.\n');
  const [, ...paths] = ['', 'a.md', 'b.mdx'];
  config(`{ text: { checks: { repeatedWords: false } } }`);
  assert.equal(solo('text', ...paths).status, 0);

  config(`{ text: { checks: { repeatedWords: 'warn' } } }`);
  const warned = solo('text', ...paths);
  assert.equal(warned.status, 0);
  assert.match(warned.output, /! Texts +1 warning\n/);

  config(`{ text: { files: ['*.mdx'] } }`);
  assert.match(solo('text', ...paths).output, /in b\.mdx:1/);
  assert.doesNotMatch(solo('text', ...paths).output, /a\.md:/);

  config(`{ text: { ignore: ['a.*'] } }`);
  assert.equal(solo('text', ...paths).status, 0);

  config(`{ text: { checks: {
    repeatedWords: { ignore: ['the the acme'] },
    acme: { pattern: /\\bacme\\b/, message: 'the company is "ACME",', replace: 'ACME' },
    page: { pattern: /page/, message: 'say "screen"', level: 'warn' },
  } } }`);
  const own = solo('text', 'a.md');
  assert.match(own.output, /write "ACME", not "acme" in a\.md:1 text: acme/);
  assert.match(own.output, /! say "screen" in a\.md:1 text: page/);
  assert.equal(solo('text', '--fix', 'a.md').status, 0);
  assert.equal(read('a.md'), 'Go to the ACME page.\n');
  assert.match(solo('text', '--all').output, /takes --fix and names of files/);

  config(`{ text: { checks: { repeated: false } } }`);
  assert.match(solo('text').output, /text\.checks has nothing named repeated \(known: repeatedWords, /);
  config(`{ text: { style: 'house' } }`);
  assert.match(solo('text').output, /text\.style is "house", not "basic" or "strict"/);
});

test('texts: `--fix` keeps the line ends and the first mark of a file, and works in `staged`', () => {
  write('a.md', '\uFEFFOpen the\r\nthe page,\r\nand and go.\r\n');
  assert.equal(solo('text', '--fix').status, 0);
  assert.equal(read('a.md'), '\uFEFFOpen the page,\r\nand go.\r\n');

  begin();
  write('.git/info/exclude', 'node_modules\n');
  config(`{ staged: { '*.md': 'node ${JSON.stringify(BIN).slice(1, -1)} text --fix' } }`);
  write('a.md', 'Open the the page.\n');
  git('add', '.');
  const passed = solo('pre-commit');
  assert.equal(passed.status, 0, passed.output);
  assert.equal(git('show', ':a.md').output, 'Open the page.\n');
});

test('texts: A project with its own config for textlint has its choice', () => {
  begin();
  write('.git/info/exclude', 'node_modules\n');
  write('a.md', 'Open the the foo page.\n');
  write('.textlintrc.json', '{ "rules": { "no-foo": true } }\n');
  git('add', '.');
  const off = solo('pre-commit');
  assert.equal(off.status, 0);
  assert.doesNotMatch(off.output, /Texts/, 'it runs textlint by itself');

  config('{ text: true }');
  const missing = solo('pre-commit');
  assert.equal(missing.status, 1);
  assert.match(
    missing.output,
    /names rules that aren't installed\. Install them:\n +npm install --save-dev textlint-rule-no-foo\n/,
  );

  mkdirSync(join(dir, 'node_modules/textlint-rule-no-foo'));
  write(
    'node_modules/textlint-rule-no-foo/index.js',
    `module.exports = ({ Syntax, RuleError, report, getSource }) => ({
      [Syntax.Str](node) {
        if (getSource(node).includes('foo')) report(node, new RuleError('no foo here'));
      },
    });\n`,
  );
  const ruled = solo('pre-commit');
  assert.equal(ruled.status, 1);
  assert.match(ruled.output, /1 problem\n\n {4}✕ no foo here in a\.md:1 text: no-foo\n/, 'and only that');

  config(`{ text: { style: 'basic' } }`);
  assert.match(solo('pre-commit').output, /2 problems/, 'both, when asked for');
  config('{ text: { textlintrc: false } }');
  assert.match(solo('pre-commit').output, /1 problem\n[^]*repeatedWords/);

  config('{ text: true }');
  write('.textlintignore', '# not this\na.md\n');
  assert.equal(solo('pre-commit').status, 0);
});

test('texts: The house style is there when it is chosen', () => {
  const wrong = {
    'We do not know.': "don't",
    'It opens at 3 p.m. today.': '3:00 PM',
    'It opens 10-11 AM today.': '10:00 AM to 11:00 AM',
    'It starts at 12:00 PM today.': 'noon',
    'On 23 Dec 2026 it opened.': 'December 23, 2026',
    'On Dec 23 it opened.': 'December',
    'In Sept 2026 it opened.': 'September',
    'On December 23, 2026 it opened.': 'December 23, 2026,',
    "The 1990's are over.": '1990s',
    'The 3rd one.': 'third',
    'It has 3,000,000 users.': '3 million',
    'It takes 25 percent.': '25%',
    'The U.S. market.': 'US',
    'A file, e.g. this.': 'for example',
    'The branch, i.e. this.': 'that is,',
    'That is okay.': 'OK',
    "You should've gone.": 'should have',
    'One—two.': 'One — two.',
    'Pages 10–20.': '10-20',
    'Loading…': '...',
    'The colour is red.': 'color',
  };
  config(`{ text: { style: 'strict' } }`);

  for (const [text, right] of Object.entries(wrong)) {
    write('a.md', `${text}\n`);
    const found = solo('text', 'a.md');
    assert.equal(found.status, 1, text);
    assert.ok(found.output.replace(/\s+/g, ' ').includes(`"${right}"`), `${text}\n${found.output}`);
  }

  // The examples of the guide, and what is exact.
  write(
    'a.md',
    `Note: The server restarts. It needs two things: a key and a name. It has code, tables, and pictures.
The page loads fast, and the menu works on phones. He called it "done." He said, "Click 'Send' first."
The page says "No results". The site — and its admin — is live. 10-20. Loading... James's.

Zero errors, nine pages, 12 pages, five minutes, 30 days, 5 ms, 3 of 12 files. Twelve files changed.
First, ninth, 10th, 21st. 25%, 5 MB, 5 years old, $5, 1.4.0, step 3, 3 million, 3.14, 1,000.
December 23, 2026. On December 23, 2026, we released it. 3:00 PM, 3:30 PM, 10:00 AM to 2:00 PM.
The job runs at midnight. 21st century, 1990s, '90s. US, APIs. You MUST NOT push. The check is OK.

"We do not", \`e.g.\`, *okay*, [2.7](https://example.com/colour), https://example.com/colour

> We do not know.
`,
  );
  const right = solo('text', 'a.md');
  assert.equal(right.status, 0, right.output);
  assert.match(right.output, /✓ Texts +1 file\n/);

  write('a.md', 'It has code, tables and pictures.\nIt has 3 errors.\n');
  const guessed = solo('text', 'a.md');
  assert.equal(guessed.status, 0);
  assert.match(guessed.output, /! Texts +2 warnings\n/);

  write('README.tr.md', 'Bu 3 dosya, okay ve e.g. budur.\n');
  assert.equal(solo('text', 'README.tr.md').status, 0, 'not for Turkish');
  config(`{ text: { style: 'strict', checks: { ok: false, contractions: 'warn' } } }`);
  write('a.md', 'That is okay. We do not know.\n');
  assert.match(solo('text', 'a.md').output, /1 warning\n/);
});

test('texts: The house style has the rules of the preset, by names of their own', () => {
  config(`{ text: { style: 'strict' } }`);
  /** @type {[string, string, 'stops' | 'warns'][]} */
  const wrong = [
    ['It doesn’t work.', 'quotes', 'stops'],
    ['It runs on Github.', 'namesSpelledByMakers', 'stops'],
    ['It has 12000 users.', 'thousands', 'stops'],
    ['It takes 3,14 MB.', 'decimals', 'stops'],
    ["The API's are ready.", 'plurals', 'stops'],
    ['Note: the server restarts.', 'capitalAfterColon', 'warns'],
    ['The page loads fast and the menu works on phones.', 'joinedSentences', 'warns'],
    ["Click 'Send' now.", 'quotationMarks', 'warns'],
    ["It is James' file.", 'possessives', 'warns'],
    ['- The server restarts', 'listItemPeriods', 'warns'],
    ['# Getting Started', 'headingCapitals', 'warns'],
    ['12 files are changed.', 'figureAtStart', 'warns'],
  ];

  for (const [text, name, level] of wrong) {
    write('a.md', `${text}\n`);
    const { status, output } = solo('text', 'a.md');
    assert.equal(status, level === 'stops' ? 1 : 0, `${text}\n${output}`);
    assert.match(output, new RegExp(`a\\.md:1\\s+text: ${name}\\n`), text);
  }

  write('a.md', 'It runs on Github, and it doesn’t stop.\n');
  const { output } = solo('text', 'a.md');
  assert.match(output, /write "GitHub", not "Github" in a\.md:1 text: namesSpelledByMakers\n +Names keep their/);
  assert.match(output, /write ' \(U\+0027\), not ’ in a\.md:1 text: quotes\n +doesn’t\n/);
  assert.equal(solo('text', '--fix', 'a.md').status, 0);
  assert.equal(read('a.md'), "It runs on GitHub, and it doesn't stop.\n");

  // One problem, and not one for each part that knows of it.
  write('a.md', 'It opens 10-11 AM today.\n');
  assert.match(solo('text', 'a.md').output, /1 problem\n/);
  config(`{ text: { style: 'strict', checks: { minutes: false } } }`);
  write('a.md', 'It opens at 3 PM today.\n');
  assert.equal(solo('text', 'a.md').status, 0, 'the other parts know that one is off');

  config(`{ text: { checks: { quotes: 'warn', ok: { ignore: ['Okay Studio'] } } } }`);
  write('a.md', 'It’s Okay Studio. It does not work.\n');
  assert.match(solo('text', 'a.md').output, /! Texts +1 warning\n/, 'added to the basic checks');
  write('a.md', 'It is okay.\n');
  assert.equal(solo('text', 'a.md').status, 1);
});

test('texts: The house style reads other languages too', () => {
  config(`{ text: { style: 'strict' } }`);
  write('README.tr.md', 'Adları, sayıları, ve tarihleri okur.\nSunucu İstanbul’da.\n');
  const turkish = solo('text', 'README.tr.md');
  assert.equal(turkish.status, 1);
  assert.match(turkish.output, /2 problems[^]*:1\s+text: turkishComma[^]*:2\s+text: quotes/);

  write('README.de.md', 'Der „Server“ ist nicht da, okay, e.g. 3 p.m.\n');
  const german = solo('text', 'README.de.md');
  assert.match(german.output, /2 problems/);
  assert.doesNotMatch(german.output, /text: (?!quotes)/);

  // What the config says of a language counts.
  write('a.md', 'It does not work.\n');
  config(`{ text: { style: 'strict', english: false } }`);
  assert.equal(solo('text', 'a.md').status, 0);
  config(`{ text: { style: 'strict', english: ['*.de.md'] } }`);
  assert.equal(solo('text', 'a.md').status, 0);
  assert.match(solo('text', 'README.de.md').output, /text: ok/);
});

test('texts: Azerbaijani is not taken for Turkish, whose letters it shares', () => {
  const text = 'Oyunun özündə problem yoxdur: qopan şey Steam klienti ilə serverlər arasındakı əlaqədir.\n';

  for (const english of ['', ', english: false', ", english: ['en/**']"]) {
    config(`{ text: { style: 'strict'${english} } }`);
    write('page.az.md', text);
    const azerbaijani = solo('text', 'page.az.md');
    assert.equal(azerbaijani.status, 0);
    assert.doesNotMatch(azerbaijani.output, /warning/, `not with "${english}"`);

    // The marks are the same in every language.
    write('page.az.md', text.replace('Steam', '“Steam”'));
    assert.match(solo('text', 'page.az.md').output, /2 problems[^]*text: quotes/);

    // A name from there doesn't make a Turkish text another one.
    write('a.md', 'Sunucu Azərbaycan için de açık, hızlı ve ucuz.\nOyunda sorun yok: kopan şey bağlantıdır.\n');
    assert.match(solo('text', 'a.md').output, /1 warning[^]*:2\s+text: capitalAfterColon/);
  }
});

test('check looks at the texts of the commits, as they are in the end', () => {
  begin();
  write('.git/info/exclude', 'node_modules\n');
  const first = git('rev-parse', 'HEAD').output.trim();
  config('{ commitMessage: false }');
  write('a.md', 'the the\n');
  git('add', '.');
  git('commit', '-q', '--no-verify', '-m', 'x');
  const found = solo('check', '--from', first);
  assert.equal(found.status, 1);
  assert.match(found.output, /✕ Texts[^]*a\.md:1/);
  assert.equal(solo('check').status, 1, 'the first push too');
  write('a.md', 'the\n');
  git('commit', '-q', '-a', '--no-verify', '-m', 'y');
  assert.equal(solo('check', '--from', first).status, 0);
});

test('texts: A commit may have more files than fit in one command', () => {
  config('{}');
  // Long paths, so that few of them are more than macOS and Windows take.
  const folder = Array.from({ length: 4 }, () => 'x'.repeat(220)).join('/');
  const blob = run('git', ['hash-object', '-w', '--stdin'], 'A text.\n').output.trim();
  const index = Array.from({ length: 1250 }, (_, number) => `100644 ${blob}\t${folder}/${number}.md\n`).join('');
  run('git', ['update-index', '--index-info'], index);
  const { status, output } = solo('pre-commit');
  assert.equal(status, 0, output.slice(0, 500));
  assert.match(output, /1250 files/);
});

test("texts: one that Solo can't read is said", () => {
  config('{}');
  writeFileSync(join(dir, 'a.md'), Buffer.from('Un caf\xe9 the the.\n', 'latin1'));
  write('b.md', 'Fine.\n');
  git('add', 'a.md', 'b.md');
  const { status, output } = solo('pre-commit');
  assert.equal(status, 0);
  assert.match(output, /! Texts +1 warning\n\n    ! a\.md isn't in UTF-8, so nothing in it was checked/);
  const missing = solo('text', 'none.md');
  assert.equal(missing.status, 1);
  assert.match(missing.output, /there is no file none\.md/);
  mkdirSync(join(dir, 'docs'));
  write('docs/p.md', 'It is the the page.\n');
  assert.match(solo('text', 'docs').output, /docs\/p\.md:1/);
  assert.match(solo('text', '.').output, /docs\/p\.md:1/);
});

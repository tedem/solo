// The quick checks before a commit: what shouldn't get into the repository.
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import picomatch from 'picomatch';
import { changedFiles, staged } from './diff.js';
import { askGit, git } from './git.js';
import { checkLocks } from './lockfile.js';
import { codePoint, ZERO_WIDTH_SPACE } from './text-checks.js';

/**
 * @typedef {import('../types/index.js').SoloConfig} SoloConfig
 * @typedef {{ text: string, hint?: string }} Found
 * @typedef {import('./diff.js').AddedLine} AddedLine
 * @typedef {import('./diff.js').Source} Source
 */

/** A test of whether a path matches one of the globs; one without a slash fits a name in any folder. @param {string[]} [globs] */
export const matcher = (globs = []) => {
  const tests = globs.map((glob) => picomatch(glob, { dot: true, basename: !glob.includes('/') }));

  return (/** @type {string} */ path) => tests.some((test) => test(path));
};

/** The settings of a check that may be only `true`. @template T @param {true | T} setting @returns {Partial<T>} */
const settings = (setting) => (setting === true ? {} : setting);

/** Files that hold secrets, whatever is in them. */
const SECRET_FILES = [
  '.env',
  '.env.*',
  '*.p12',
  '*.pfx',
  '*.jks',
  '*.keystore',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
];
const SECRET_FILES_FINE = ['.env.example', '.env.*.example', '.env.sample', '.env.dist', '.env.template'];

/** What stands where a password goes, and is none: filled in later, made up for an example, or a rule for one. */
const NO_SECRET =
  /^\$|\$[{(]|\{\{|#\{|%[({]|[<>]|\*{3}|\.{3}|x{4}|:\/\/|your|example|change|placeholder|dummy|fake|sample|redacted|test|\(\?[=!]|\[a-z/i;

/** Passwords that stand for one in an address. */
const PLAIN = /^(?:pass(?:word|wd)?|pwd|pw|secret|token|root|admin|user(?:name)?|postgres|guest|x+|%s)$/i;

const ADDRESS =
  /\b[a-z][a-z0-9+.-]{1,20}:\/\/([^\s:@/'"`]{0,100}):([^\s@/'"`]{1,200})@(\[[^\]\s]*\]|[^\s:/?#'"`,)]+)/gi;
const THIS_COMPUTER = /^(?:localhost|.+\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|host\.docker\.internal)$/i;

/** Names that RFC 2606 keeps for examples, so nobody has a server there. */
const NO_HOST = /^(?:.+\.)?example\.(?:com|net|org)$|\.(?:example|test|invalid)$/i;

/** Where a key is, in place of the key: `/etc/ssl/app.pem`, `C:\\keys\\app.pem`, or `certs/app.pem`. */
const KEY_FILE =
  /^(?:(?:~|\.{1,2}|[a-z]:)?[\\/][\w.\\/-]+\.[a-z]{2,10}|[\w.-]+[\\/][\w.\\/-]+\.(?:pem|key|crt|cer|p8|p12|pfx|json|ya?ml|txt))$/i;

/** What is made to be seen, or can't be read: keys for a browser, an encrypted value, the place of a key, and a time. */
const PUBLIC =
  /^(?:pk_(?:live|test)_|sb_publishable_|phc_|ENC[[(]|\{[A-Za-z0-9+/=]+\}$|arn:|sha\d+:|\d{4}-\d\d-\d\dT\d)/;

/** A part of a name: a word, a version, a number, or something as short as `k8s`. */
const NAME_PART = /^(?:[a-z]+\d{0,2}|\d{1,4}|[a-z\d]{1,3})$/i;

/**
 * The name of a variable, or of something in a cluster, such as `NPM_E2E_TOKEN` and `my-app-tls-v2`. Kustomize puts a
 * hash behind it, made of these signs alone.
 *
 * @param {string} value
 */
function isName(value) {
  const parts = (/^[A-Z][A-Z\d_]+$/.test(value) ? value : value.replace(/-[bcdfghkmt2456789]{10}$/, '')).split(
    /^[A-Z]/.test(value) ? '_' : '-',
  );

  return (
    (/^[A-Z][A-Z\d_]+$/.test(value) || /^[a-z][a-z\d-]+$/.test(value)) &&
    parts.every((part) => NAME_PART.test(part)) &&
    parts.filter((part) => /^[a-z]{3,}$/i.test(part)).length > 1
  );
}

/** Whether an address such as `postgres://name:password@host` has a password in it. @param {string} text */
const hasAddress = (text) =>
  [...text.matchAll(ADDRESS)].some(
    ({ index, 0: { length }, 1: user, 2: password, 3: host }) =>
      password !== user &&
      !THIS_COMPUTER.test(host) &&
      // Of several hosts, only the first is read here.
      !(NO_HOST.test(host) && !/^(?::\d+)?,\S/.test(text.slice(index + length))) &&
      !PLAIN.test(password) &&
      !NO_SECRET.test(password),
  );

/** A name that says its value is secret. The token of the next page is none, nor that of a public key in .NET. */
const NAME =
  '(?:passwords?|passwd|(?<=[_-])pass|pwd|passphrase|secret|(?<!(?:(?:next|prev|previous)[_-]?page|public[_-]?key)[_-]?)token|credentials?|(?:api|access|secret|private|auth|encryption)[_-]?key(?:[_-]base)?)';
const QUOTED = '(?<quote>["\'`])(?<value>[^\\s"\'`]{12,500})\\k<quote>';
/** A type between a name and its value: `string | undefined`, `Optional[str]`. */
const TYPE =
  '[ \\t]*:[ \\t]*&?[\\w.]+(?:[<[][\\w<>[\\], .|]{0,40}[>\\]])?\\??(?:[ \\t]*\\|[ \\t]*[\\w.]+){0,4}[ \\t]*=(?![=>])';

/** Where a value stands that a name says is secret. */
const NAMED = [
  // In quotes, or alone to the end of the line or a comment, as in YAML.
  `${NAME}["'\`]?\\]?(?:(?:[ \\t]*:[ \\t]*\\w+)?[ \\t]*(?:=>|:=|={1,3}|:)|${TYPE})[ \\t]*(?:${QUOTED}|(?<bare>[^\\s"'\`,;()[\\]{}]{12,500})(?=[ \\t\\r]*$|[ \\t]+#))`,
  // In place of one that isn't set.
  `${NAME}["'\`]?[\\])]?[ \\t]*(?:\\|\\||\\?\\?)[ \\t]*${QUOTED}`,
  `\\b(?:define|getenv|env)\\([ \\t]*["']\\w*${NAME}["'][ \\t]*,[ \\t]*${QUOTED}`,
  `<(?:[\\w.-]*[_.-])?${NAME}>(?<value>[^<\\s]{12,500})</`,
  // Among other parts, as .NET and Azure connect.
  `(?:^|["'\`;])(?=[^"'\`]{0,300}\\b(?:server|data source|host|endpoint|accountname|user id|uid|database|initial catalog)=)(?:[^"'\`]{0,300};)?[ ]*(?:password|pwd|accountkey|sharedaccesskey)=(?<value>[^\\s;"'\`(),%]{12,500})(?=[;"'\`]|$)`,
].map((pattern) => new RegExp(pattern, 'gi'));

/**
 * Whether a text looks made by chance: letters and digits mixed, not words with a number after them, such as
 * `refreshTokenV2`. Signs between letters do it too, when they are of more than one kind.
 *
 * @param {string} value @param {boolean} quoted Without quotation marks, it may be code.
 */
function looksRandom(value, quoted) {
  // `%20` and `%s` are no signs of a password.
  const signs = value.replace(/%(?:[0-9a-f]{2}|[a-z])/gi, '').match(/(?<=\w)[!@#$%^&*](?=\w)/g) ?? [];

  if (quoted && /[a-z]/.test(value) && /[A-Z]/.test(value) && new Set(signs).size > 1) {
    return true;
  }

  if (!/\d/.test(value) || !/[a-z]/i.test(value)) {
    return false;
  }

  const parts = value.match(/[A-Z]?[a-z]+\d*|[A-Z]+\d*|\d+/g) ?? [];
  const mixed = value.match(/\d(?=[a-z])|[A-Z]\d+(?=[A-Z])/g) ?? [];

  return mixed.length >= 2 || parts.join('').length / parts.length < 3;
}

/** What is in each of those names, to pass over the other lines at once. */
const ANY_NAME = /pass|pwd|secret|token|credential|key/i;

/** @param {string} text */
const hasNamed = (text) =>
  ANY_NAME.test(text) &&
  NAMED.some((pattern) =>
    [...text.matchAll(pattern)].some(({ groups = {} }) => {
      const value = groups.value ?? groups.bare;

      return (
        ![NO_SECRET, KEY_FILE, PUBLIC].some((none) => none.test(value)) &&
        !isName(value) &&
        looksRandom(value, groups.bare === undefined)
      );
    }),
  );

/** @type {Record<string, RegExp | ((text: string) => boolean)>} */
export const SECRETS = {
  'private key': /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/,
  // "untrusted comment: ... secret key" in base64, as Tauri and minisign write them.
  'signing key':
    /dW50cnVzdGVkIGNvbW1lbnQ6IHJzaWdu[I]GVuY3J5cHRlZCBzZWNyZXQga2V5|untrusted[ ]comment: (?:minisign|rsign) encrypted secret key/,
  // Not the one in the documentation of AWS.
  'AWS key': /\b(?:AKIA|ASIA)(?![0-9A-Z]{9}EXAMPLE\b)[0-9A-Z]{16}\b/,
  'GitHub token':
    /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|ghs_\d+_[\w-]{1,2000}\.[\w-]{1,2000}\.[\w-]{20,}|github_pat_[A-Za-z0-9_]{60,})/,
  'GitLab token':
    /\bglpat-[\w-]{20,}|\bgl(?:dt|rt|rtr|cbt|jsrt|ptt|ft|imt|agent|wt|soat|oas)-(?=[\w.-]{0,300}[A-Z\d])[\w.-]{20,}/,
  'npm token': /\bnpm_[A-Za-z0-9]{36}\b/,
  'PyPI token': /\bpypi-AgE[\w-]{80,}/,
  'RubyGems key': /\brubygems_[0-9a-f]{48}\b/,
  'Anthropic key': /\bsk-ant-[\w-]{20,}/,
  'OpenAI key': /\bsk-(?:proj|svcacct|admin)-[\w-]{20,}|\bsk-[A-Za-z0-9]{48}\b/,
  'OpenRouter key': /\bsk-or-v1-[0-9a-f]{64}\b/,
  'Hugging Face token': /\bhf_(?=[a-z]*[A-Z\d])[A-Za-z0-9]{34}\b/,
  'Google key': /\bAIza[\w-]{35}/,
  // The address of a webhook is all it takes to write to a channel.
  'Slack token': /\bxox[abeprs]-[\w-]{10,}|\bxapp-\d-[\w-]{10,}|\bhooks\.slack\.com\/services\/T\w+\/B\w+\/\w{20,}/,
  'Stripe key': /\b(?:[rs]k|sk_org)_live_[A-Za-z0-9]{20,}|\bwhsec_[A-Za-z0-9+/]{24,}/,
  'SendGrid key': /\bSG\.[\w-]{22}\.[\w-]{43}/,
  'Cloudflare token': /\bcf(?:ut|at|k|ast)_[A-Za-z0-9]{40,}/,
  'Azure DevOps token': /\b[A-Za-z0-9]{76}AZDO[A-Za-z0-9]{4}\b/,
  'DigitalOcean token': /\bdo[opr]_v1_[0-9a-f]{40,}/,
  'Heroku key': /\bHRKU-[\w-]{36,}/,
  'Vercel token': /\bvc[piark]_(?=[A-Za-z]*\d)[A-Za-z0-9]{24,}/,
  'Supabase key': /\bsb_secret_[\w-]{20,}/,
  'Shopify token': /\bshp(?:at|pa)_[0-9a-fA-F]{32}/,
  'Notion token': /\bntn_[A-Za-z0-9]{40,}/,
  'Grafana token': /\bglsa_[A-Za-z0-9]{32}_[0-9a-f]{8}\b/,
  'Doppler token': /\bdp\.st\.(?:[\w-]+\.)?[A-Za-z0-9]{40,}/,
  'Vault token': /\bhv[sbr]\.(?=[\w-]*\d)[\w-]{24,}/,
  'Terraform token': /\b[A-Za-z0-9]{14}\.atlasv1\.[\w-]{60,}/,
  'age key': /\bAGE-SECRET-KEY-(?:PQ-)?1[02-9AC-HJ-NP-Z]{58,}/,
  'Laravel app key': /\bAPP_KEY\s*=\s*["']?base64:[A-Za-z0-9+/]{43}=/,
  // Those above say more, so they come first.
  'address with password': hasAddress,
  'password or key': hasNamed,
};

/** What stands for a token in an example: one letter or digit over and over, or "your-token". */
const NO_TOKEN = /([A-Za-z\d])\1{5}|(?<![A-Za-z\d])(?:your|Your|YOUR)/;

/** How a name in code may begin too, such as `hvs.calculateTotal()`. */
const LIKE_A_NAME = /^(?:gl(?!pat)[a-z]+-|hv[sbr]\.|whsec_)/;

/** A word that can be spoken, or a short one, with a number behind it or not. */
const WORD = /^(?:\d{1,4}|[a-z]{1,3}\d{0,2}|(?=[a-z]*[aeiouy])(?![a-z]*[b-df-hj-np-tv-xz]{5})[a-z]+\d{0,2})$/i;

/** Whether a text is made of words, such as `localWebhookSigningSecret`. Of a thousand tokens, at most about one is. @param {string} value */
function isOfWords(value) {
  const parts = value.match(/[A-Z]?[a-z]+\d*|[A-Z]+\d*|\d+/g) ?? [];

  return (
    !/\d[a-z]|[A-Z]\d+[A-Z]/.test(value) &&
    parts.join('').length / parts.length >= 4 &&
    parts.every((part) => WORD.test(part))
  );
}

/**
 * Whether what has the form of a token is one, and no example or name. A line of hyphens or underscores beside it makes
 * it no example.
 *
 * @param {RegExp} kind @param {string} token
 */
function isReal(kind, token) {
  const bare = token.replace(/([^A-Za-z\d])\1{5,}/g, '$1');
  // In those of Azure, only the signs at the start are made by chance: It keeps room with "A" behind them.
  const part = bare.replace(/^(\w{52})\w{24}AZDO\w{4}$/, '$1');
  const isName = LIKE_A_NAME.test(bare) && isOfWords(bare.replace(LIKE_A_NAME, ''));

  return bare.search(kind) !== -1 && !NO_TOKEN.test(part) && !isName;
}

/** Solo's own forms, each to look for more than once in a line. @type {Map<unknown, RegExp>} */
const EVERY = new Map(
  Object.values(SECRETS).flatMap((kind) => (kind instanceof RegExp ? [[kind, new RegExp(kind, 'g')]] : [])),
);

/** Whether a line has a secret of a kind. @param {RegExp | ((text: string) => boolean)} kind @param {string} text */
function holds(kind, text) {
  if (typeof kind === 'function') {
    return kind(text);
  }

  const every = EVERY.get(kind);

  return every
    ? [...text.matchAll(every)].some(([token]) => isReal(/** @type {RegExp} */ (kind), token))
    : text.search(kind) !== -1;
}

/** What follows the head of a real key. A program that reads keys has the head alone in it. */
const KEY_ON_LINE = /PRIVATE KEY(?: BLOCK)?-----(?:\\[nr]|\s)*[A-Za-z0-9+/=]{40}/;
const KEY_BELOW = /^(?:Proc-Type: |Version: |Comment: |[A-Za-z0-9+/=]{40,}\r?$)/;

/** Written on a line whose secret is none. */
export const ALLOW = 'solo-allow';

/** Lines of files that Git shows as binary. @param {Source} source */
const hiddenOf = (source) => source.hidden().map((one) => ({ ...one, seen: false }));

/** @param {true | import('../types/index.js').SecretsConfig} setting @param {Source} source @returns {Found[]} */
function secrets(setting, source) {
  const { ignore, files = [], patterns = {} } = settings(setting);
  const ignored = matcher(ignore);
  const secretFile = matcher([...SECRET_FILES, ...files]);
  const fine = matcher(SECRET_FILES_FINE);
  const paths = source.paths().filter((path) => secretFile(path) && !fine(path) && !ignored(path));
  const kinds = Object.entries({ ...SECRETS, ...patterns });
  /** @type {Found[]} */
  const found = paths.map((path) => ({
    text: `${path} is a file for secrets`,
    hint: `Take it out with "git rm --cached ${path}" and add it to .gitignore.`,
  }));

  // Among the bytes of a program or a picture, only the forms that nothing else has count.
  const certain = kinds.filter(([name, pattern]) => pattern instanceof RegExp && pattern === SECRETS[name]);

  // The secret itself is never shown: Terminals are shared and logged.
  const lines = [...source.lines().map((one) => ({ ...one, plain: true, seen: true })), ...hiddenOf(source)];

  for (const [index, { path, line, text, plain, seen }] of lines.entries()) {
    const kind =
      !paths.includes(path) &&
      !ignored(path) &&
      !text.includes(ALLOW) &&
      (plain ? kinds : certain).find(([, pattern]) => pattern && holds(pattern, text));

    const below = lines[index + 1];

    if (
      !kind ||
      (!plain &&
        kind[0] === 'private key' &&
        !KEY_ON_LINE.test(text) &&
        !(below?.path === path && KEY_BELOW.test(below.text)))
    ) {
      continue;
    }

    found.push({
      text: `${kind[0]} in ${path}:${line}`,
      hint: `Take it out of the file. If it is no secret, ${seen ? `write "${ALLOW}" on the line` : 'add the file to secrets.ignore'}.`,
    });
  }

  return found;
}

const SCRIPT = /\.(?:[cm]?[jt]sx?|vue|svelte|go|snap)$/;

/**
 * What opens a comment or a text of several lines, and what closes it. Some do so only in the files named.
 *
 * @type {Record<string, { closes: string, files?: RegExp }>}
 */
const BLOCKS = {
  '/*': { closes: '*/' },
  '"""': { closes: '"""' },
  "'''": { closes: "'''" },
  '`': { closes: '`', files: SCRIPT },
  '<!--': { closes: '-->' },
  '=begin': { closes: '\n=end' },
  '--[[': { closes: ']]', files: /\.lua$/ },
  '#[[': { closes: ']]', files: /(?:\.cmake|CMakeLists\.txt)$/ },
  '{-': { closes: '-}', files: /\.(?:hs|elm|purs)$/ },
  '<#': { closes: '#>', files: /\.psm?1$/ },
  '(*': { closes: '*)', files: /\.(?:mli?|fsi?|fsx|pas)$/ },
};
/** A glob, such as `src/**`, opens none. Texts like the one after `<<EOF` end with their own word. */
const OPENS =
  /(?<![^\s;{}(),])\/\*|"{3}|'{3}|`|<!--|^=begin\b|--\[\[|#\[\[|\{-|<#|\(\*|<<[-~<]?[ \t]*(?:(?<mark>["'])(?<quoted>\w+)\k<mark>|\\(?<escaped>\w+)|(?<word>[A-Za-z_]\w*))/gm;
/** What opens nothing, whatever is in it: a comment to the end of the line, a text on one line, and a sign in a pattern. */
const PASSED = /\/\/.*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[\\/]`/;
const OPENS_IN_SCRIPT = new RegExp(`${PASSED.source}|${OPENS.source}`, 'gm');
const SHELL = /\.(?:sh|bash|zsh|ksh)$|(?:^|\/)[^.]+$/;

/** A program for the shell by its ending. Without one, it may be any other, such as a `Jenkinsfile`. */
const SHELL_SCRIPT = /\.(?:sh|bash|zsh|ksh)$/;

/**
 * Where a text in quotation marks may go on over several lines: what opens one, and what opens nothing there, such as a
 * comment, a text on one line, or a sign behind a backslash. From the first `doubt` on, Solo can't tell what a sign does.
 *
 * @type {{ files: RegExp, pattern: RegExp, doubt?: RegExp }[]}
 */
const QUOTES = [
  {
    files: SHELL_SCRIPT,
    opens: /["']/,
    passed: /(?<![^\s;&|()])#.*|\\[^]|"(?:[^"\\\n]|\\.)*"|'[^'\n]*'/,
    // A "#" in a pattern, and a word of several parts behind "<<".
    doubt: /[(|]#|<<-?[ \t]*(?:["'][^"'\n]*[^\w"'\n]|\\?\w+[^\w\s;|&)<>]|[^\w\s"'\\<-])/,
  },
  {
    files: /\.(?:rb|rake)$/,
    opens: /["']/,
    passed: /(?<![^\s;&|()])#.*|\\[^]|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/,
    // A text or a pattern in signs of its own, which may go on over several lines.
    doubt: /%[qQwWiIrxs]?[^\w\s"'%=.,;)\]}-]|(?:^|[\s(,=~])\/(?:[^/\\\n]|\\.)*$|<<[-~]?["'][^"'\n]*[^\w"'\n]/m,
  },
  {
    files: /(?<!\.blade)\.php$/,
    opens: /["']/,
    passed: /\/\/.*|(?<![^\s;&|()])#.*|\\[^]|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/,
    // An attribute is no comment, and a comment may stand where a glob could.
    doubt: /#\[|[^\s;{}(),*/]\/\*/,
  },
  {
    files: /\.rs$/,
    opens: /(?<!\w)b?r#*"|"/,
    passed: /\/\/.*|\\[^]|'(?:[^'\\\n]|\\.)'|"(?:[^"\\\n]|\\.)*"/,
    // A comment there, or one in another.
    doubt: /[^\s;{}(),*/]\/\*|\/\*(?:(?!\*\/)[^])*?\/\*/,
  },
  {
    files: /\.cs$/,
    opens: /\$?@\$?"/,
    passed: /\/\/.*|(?:(?<!@)\$|(?<!["@$]))"(?!"")(?:[^"\\\n]|\\.)*(?:"(?!")|\\?$)|'(?:[^'\\\n]|\\.)*'/,
  },
  {
    files: /\.(?:c|cc|cpp|cxx|h|hh|hpp)$/,
    opens: /(?<!\w)(?:u8|[uUL])?R"[^\s()\\"]{0,16}\(/,
    passed: /\/\/.*|(?<!R)"(?:[^"\\\n]|\\.)*(?:"|\\?$)|(?<!\w)'(?:[^'\\\n]|\\.)*'/,
  },
].map(({ files, opens, passed, doubt }) => ({
  files,
  doubt,
  pattern: new RegExp(`${passed.source}|(?<text>${opens.source})|${OPENS.source}`, 'gm'),
}));

/** What may stand on a line before one sign that opens a text. Behind other signs, it may be in a pattern. */
const BEFORE_TEXT = /^(?:[^\\/~%?`]*[\s=(,])?$/;
/** What may stand behind one that closes it. */
const BEHIND_TEXT = /^(?:[ \t]*(?:\r?\n|$|[;,.:)\]}|&>])|[ \t]+["'$-])/;

/**
 * What closes a text in quotation marks, and where, or -1 when nothing does.
 *
 * @param {string} path @param {string} text @param {string} opener @param {number} start Behind the opener.
 * @returns {[string, number]}
 */
function endOfText(path, text, opener, start) {
  const [, hashes] = /r(#*)"$/.exec(opener) ?? [];
  const [, word] = /R"(.*)\($/.exec(opener) ?? [];
  const closes = word === undefined ? opener.slice(-1) + (hashes ?? '') : `)${word}"`;
  let end = text.indexOf(closes, start);

  // In C#, two of them stand for one in such a text.
  while (opener.includes('@') && end > 0 && text[end + 1] === '"') {
    end = text.indexOf(closes, end + 2);
  }

  // In the others, a backslash takes away what the sign behind it means, but not here in the shell.
  const escapes = opener.length === 1 && !(opener === "'" && SHELL_SCRIPT.test(path));

  while (escapes && end > 0 && /(?<!\\)(?:\\\\)*\\$/.test(text.slice(Math.max(start, end - 20), end))) {
    end = text.indexOf(closes, end + 1);
  }

  return [closes, end];
}

/**
 * Whether one sign opens a text and another closes it, as far as what stands beside them tells. Code in a text has signs
 * of its own.
 *
 * @param {string} text @param {number} start Behind the opener. @param {number} end
 */
function isSure(text, start, end) {
  const before = text.slice(text.lastIndexOf('\n', start - 2) + 1, start - 1);

  return (
    end >= 0 &&
    BEFORE_TEXT.test(before) &&
    BEHIND_TEXT.test(text.slice(end + 1, end + 80)) &&
    !/\$\(|`|#\{|\{\$|\$\{/.test(text.slice(start, end))
  );
}

/** The comments and texts of several lines in a file, each from where it begins to where it ends. @param {string} path @param {string} text */
function blocksOf(path, text) {
  /** @type {[number, number][]} */
  const blocks = [];
  const quotes = SCRIPT.test(path) ? undefined : QUOTES.find(({ files }) => files.test(path));
  const open = new RegExp(SCRIPT.test(path) ? OPENS_IN_SCRIPT : (quotes?.pattern ?? OPENS));
  /** What is closed nowhere below, so as not to look for it again. */
  const never = new Set();
  /** Once one sign can't be told, neither can those after it: Each may open a text or close one. */
  let isLost = false;
  // Outside of PHP, a template has the apostrophes of a text.
  const template = path.endsWith('.php') ? (/^(?:#!.*\n)?<\?/.test(text) ? text.indexOf('?>') : 0) : -1;
  const doubt = quotes?.doubt ? text.search(quotes.doubt) : -1;
  const isIn = (/** @type {number} */ end) => [template, doubt].every((place) => place < 0 || end < place);

  for (let found = open.exec(text); found; found = open.exec(text)) {
    const { escaped, quoted = escaped, word = quoted, text: opener } = found.groups ?? {};

    if (opener?.length === 1) {
      /** @type {[string, number]} */
      const [closes, end] = isLost ? ['', -1] : endOfText(path, text, opener, open.lastIndex);
      isLost ||= !isSure(text, open.lastIndex, end) || !isIn(end);

      if (!isLost) {
        blocks.push([open.lastIndex, end]);
        open.lastIndex = end + closes.length;
      }

      continue;
    }

    if (opener !== undefined) {
      const [closes, end] = never.has(opener) ? ['', -1] : endOfText(path, text, opener, open.lastIndex);

      if (end < 0) {
        never.add(opener);
      } else {
        blocks.push([open.lastIndex, end]);
        open.lastIndex = end + closes.length;
      }

      continue;
    }

    const block = BLOCKS[found[0]];
    const closes = word ?? block?.closes;

    // A word in lowercase is one only in the shell: Elsewhere, `1<<n` moves bits.
    if (
      !closes ||
      never.has(closes) ||
      (block?.files && !block.files.test(path)) ||
      // Only PHP has a text behind three of them. In the shell, it is a word.
      (word && found[0].startsWith('<<<') && !path.endsWith('.php')) ||
      (!quoted && word && !/^[A-Z_]/.test(word) && !SHELL.test(path))
    ) {
      // It may open a text all the same, unless it is a word in the shell.
      isLost ||=
        word !== undefined &&
        /^<<[-~<]?\S/.test(found[0]) &&
        !(found[0].startsWith('<<<') && quotes?.files === SHELL_SCRIPT);
      continue;
    }

    const start = open.lastIndex;
    // A text in the shell or in PHP ends with the word it began with, on a line of its own.
    // In PHP, more may follow.
    const ends = path.endsWith('.php') ? '\\b' : '[ \\t]*[;),]*\\r?(?:\\n|$)';
    const last = word && new RegExp(`\\n[ \\t]*${word}${ends}`, 'g');
    const end = last ? ((last.lastIndex = start), last.exec(text)?.index ?? -1) : text.indexOf(closes, start);

    if (end < 0) {
      never.add(closes);
      isLost ||= word !== undefined;
    } else {
      blocks.push([start, end]);
      open.lastIndex = end + closes.length;
    }
  }

  return blocks;
}

/** A heading as long as a line of seven signs at most. */
const TITLE = /^(?=.*\p{L})[^\s*]\P{M}{0,6}$/u;

/**
 * The lines of seven signs that belong to a heading in the comment of a program, below or above it, by their numbers.
 *
 * @param {string} path @param {string} text
 */
function underlinesOf(path, text) {
  const lines = text.split('\n');
  const isTitle = (/** @type {string | undefined} */ line) => TITLE.test((line ?? '').trim().replace(/\p{M}/gu, ''));
  const found = new Set();
  const blocks = blocksOf(path, text);
  let at = 0;
  let next = 0;

  for (const [index, row] of lines.entries()) {
    while (next < blocks.length && blocks[next][1] < at) {
      next += 1;
    }

    const start = blocks[next]?.[0] ?? Infinity;

    if (/^={7}\r?$/.test(row) && start <= at) {
      // The title may stand beside what opens the comment, such as `/** Example`.
      const line = at - (lines[index - 1]?.length ?? 0) - 1;
      const above = start > line ? text.slice(start, at).replace(/^\*+/, '') : text.slice(line, at);

      if (isTitle(above) || (/^={7}\r?$/.test(lines[index + 2] ?? '') && isTitle(lines[index + 1]))) {
        found.add(index + 1);
      }
    }

    at += row.length + 1;
  }

  return found;
}

/** Texts, in which a row of signs may underline a heading, or be a table. */
const isText = (/** @type {string} */ path) =>
  /\.(?:md|mdx|mdc|markdown|mdown|mkdn?|qmd|rmd|livemd|rst|txt|text|adoc|asciidoc|org|tex|textile)$|(?:^|\/)(?:readme|licen[cs]e|copying|notice|changelog|changes|history|news|authors|contributors|contributing|credits|maintainers|install|todo)$/i.test(
    path,
  );

/** What a file holds. Nothing for a name that isn't UTF-8, which can't be given to Git. @param {string} name */
function contentOf(name) {
  try {
    return git(['show', name]);
  } catch {
    return '';
  }
}

/** @param {true | import('../types/index.js').IgnoreConfig} setting @param {Source} source @returns {Found[]} */
function conflicts(setting, source) {
  const ignored = matcher(settings(setting).ignore);
  const marked = (/** @type {AddedLine} */ { path, text }) => /^(?:<{7}|>{7})(?: |\r?$)/.test(text) && !ignored(path);
  const hidden = source.hidden().filter(marked);
  // Among bytes, one sign may stand seven times by chance; a conflict has both.
  const both = (/** @type {string} */ path) =>
    ['<', '>'].every((sign) => hidden.some((one) => one.path === path && one.text.startsWith(sign)));
  const lines = source.lines();
  /** @type {Map<string, Set<number>>} */
  const underlines = new Map();
  const isUnderline = (/** @type {AddedLine} */ { path, line }) => {
    const known = underlines.get(path) ?? underlinesOf(path, contentOf(source.after + path));
    underlines.set(path, known);
    return known.has(line);
  };
  // What is left when only a part was taken out.
  const halfSolved = (/** @type {AddedLine} */ one) =>
    /^(?:\|{7}(?: |\r?$)|={7}\r?$)/.test(one.text) &&
    !isText(one.path) &&
    !ignored(one.path) &&
    !(one.text.startsWith('=') && isUnderline(one));
  const left = [...lines.filter((one) => marked(one)), ...hidden.filter(({ path, plain }) => plain || both(path))];
  // In a whole conflict, the two ends say it all.
  const whole = new Set(left.map(({ path }) => path));
  const rest = lines.filter((one) => !whole.has(one.path) && halfSolved(one));

  return [...left, ...rest].map(({ path, line, text }) => ({
    text: `conflict marker "${text.slice(0, 7)}" left in ${path}:${line}`,
  }));
}

/** Scripts that are written from right to left, which may need signs that turn the direction. */
const BESIDE = String.raw`[\p{scx=Arab}\p{scx=Hebr}\p{scx=Syrc}\p{scx=Thaa}\p{scx=Nkoo}\p{scx=Adlm}\p{scx=Rohg}]`;
/** U+061C belongs to Arabic, and can't be seen either. */
const RIGHT_TO_LEFT = new RegExp(String.raw`(?!\u061C)${BESIDE}`, 'u');
const LETTER = new RegExp(String.raw`(?=\p{L})${BESIDE}`, 'u');

/** Turns the direction of what follows, so that code is shown in another order than it runs (CVE-2021-42574). */
const TURNS = /[\u202A-\u202E\u2066-\u2069]/u;

/** One that is closed again, with none inside. */
const CLOSED =
  /([\u2066-\u2068])([^\u202A-\u202E\u2066-\u2069]*)\u2069|([\u202A\u202B])([^\u202A-\u202E\u2066-\u2069]*)\u202C/gu;

/**
 * Finds out whether what is between two places leaves the text or the comment it begins in, when it is asked from the
 * left to the right.
 *
 * @param {string} text
 */
function leaves(text) {
  let at = 0;
  let quote = '';
  const read = (/** @type {number} */ to) => {
    for (; at < to; at += 1) {
      const sign = text[at];

      if (sign === '\\') {
        at += 1;
      } else if (quote ? sign === quote : /["'`]/.test(sign)) {
        quote = quote ? '' : sign;
        at += 1;
        return true;
      }
    }

    return false;
  };

  return (/** @type {number} */ from, /** @type {string} */ inside) => {
    while (read(from));

    // Without one that closes it, it is an apostrophe.
    const isQuoted = quote !== '' && text.lastIndexOf(quote) >= from;

    return isQuoted ? read(from + inside.length) || inside.includes('*/') : /\*\/|-->/.test(inside);
  };
}

/** A name whose value is filled in, such as `{name}`, `%{name}`, and `%s`. */
const FILLED_IN = /^\s*(?:[$%#]?\{{1,2}[\w\s.$,'-]*\}{1,2}|%[\d$]*[@sd])\s*$/;

/** The first sign that turns the direction and isn't meant so, or nothing. @param {string} text @param {boolean} runs */
function turnIn(text, runs) {
  const beside = RIGHT_TO_LEFT.test(text);
  let rest = text;

  // From the inside out. No text needs more of them inside one another.
  for (let depth = 0; depth < 10; depth += 1) {
    const isOut = leaves(rest);
    rest = rest.replace(CLOSED, (whole, isolate, isolated, embed, embedded, index) => {
      const inside = isolated ?? embedded;
      // Around letters from left to right, the first changes nothing, nor does the one that goes by what is inside.
      const isPlain = isolate === '\u2066' || (isolate === '\u2068' && !LETTER.test(inside));

      if (isPlain) {
        return inside;
      }

      const isMeant = LETTER.test(inside) || (beside && (embed === '\u202A' || !runs || FILLED_IN.test(inside)));

      return isMeant && !(runs && isOut(index + 1, inside)) ? inside : whole;
    });
  }

  return TURNS.exec(rest)?.[0];
}

/** What can carry a text that nobody sees: signs of their own for each letter, or several that choose a form. */
const HIDDEN_TEXT = String.raw`[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]{2,}|(?<![\u{1F3F4}\u{E0020}-\u{E007E}])[\u{E0000}-\u{E007F}]`;
const CARRIES = new RegExp(HIDDEN_TEXT, 'u');

/** What can't be seen, and has no use in code. The joiners stay where emoji and other scripts need them. */
const UNSEEN = new RegExp(
  [
    HIDDEN_TEXT,
    ZERO_WIDTH_SPACE,
    String.raw`[\u2060-\u2064\u206A-\u206F\uFEFF\u3164\uFFA0]`,
    // Korean and Mongolian are written with these.
    String.raw`(?<![\u1100-\u115F])\u1160|\u115F(?![\u1160-\u11A7])|(?<!\p{scx=Mong})\u180E`,
    String.raw`(?<=[\w$])[\u200C\u200D]+(?![^\0-\x7F])|(?<=["'\x60])[\u200C\u200D]+(?=[\w$])`,
  ].join('|'),
  'u',
);

/** Say where a text goes, and have no use without one from right to left. */
const MARKS = /[\u061C\u200E\u200F]/;

/** End a line for JavaScript, but not for everyone who reads it, so that what seems to be in a comment runs. */
const LINE_ENDS = /[\u2028\u2029]/;

/** Languages that are written from right to left. */
const LANGUAGE = '(?:ar|arc|ckb|dv|fa|he|iw|nqo|ps|sd|syr|ug|ur|yi)';
/** One of them with its region in capitals, which hardly anything else is named by: `messages.he-IL.ts`. */
const LANGUAGE_IN_REGION = new RegExp(String.raw`(?:^|[/._-])${LANGUAGE}[-_](?:[A-Z][a-z]{3}[-_])?[A-Z]{2}(?:[./]|$)`);
/** One of them alone, which may stand for something else too, such as `ps` and `ar`. */
const LANGUAGE_ALONE = new RegExp(
  String.raw`(?:^|[/._-])(?:${LANGUAGE}(?:[-_][a-z]{2,4}){0,2}|arabic|farsi|hebrew|persian|urdu)(?:[./]|$)`,
  'i',
);
/** Where a project keeps its translations: `locales/`, `lib/l10n/`, `messages_ar.js`. */
const TRANSLATIONS = /(?:^|[/._-])(?:locales?|lang(?:uage)?s?|i18n|l10n|translations?|messages|nls|intl)(?:[/._-]|$)/i;

/** A comment that a sign for the end of a line ends for some who read YAML or JSON5, so that what follows counts. */
const ENDS_COMMENT = /(?:^|\s)#.*[\u2028\u2029]|(?<!:)\/\/.*[\u2028\u2029]/;

/** @param {true | import('../types/index.js').IgnoreConfig} setting @param {Source} source @returns {Found[]} */
function invisible(setting, source) {
  const ignored = matcher(settings(setting).ignore);
  // Translations, in which nothing runs.
  const isData = matcher(['*.{xml,xlf,xliff,resx,arb,po,pot,strings,stringsdict,properties,ftl,csv}']);
  // Where translations may be too.
  const mayBeData = matcher(['*.{json,json5,yml,yaml}']);
  const hasComments = matcher(['*.{json5,yml,yaml}']);
  // The others are a matter of the check of texts there.
  const isChecked = matcher(['*.md', '*.markdown', '*.txt']);

  return source.lines().flatMap(({ path, line, text }) => {
    // A mark at the start of a file says how it is encoded.
    const shown = line === 1 ? text.replace(/^\uFEFF/, '') : text;
    const turn = TURNS.test(shown) ? turnIn(shown, !isText(path) && !isData(path)) : undefined;
    const holdsData = isData(path) || mayBeData(path);
    const needsMarks =
      RIGHT_TO_LEFT.test(shown) ||
      isData(path) ||
      LANGUAGE_IN_REGION.test(path) ||
      (mayBeData(path)
        ? TRANSLATIONS.test(path) || LANGUAGE_ALONE.test(path)
        : TRANSLATIONS.test(path) && LANGUAGE_ALONE.test(path));
    const endsLine = holdsData ? hasComments(path) && ENDS_COMMENT.test(shown) : true;
    const sign =
      turn ??
      (isChecked(path)
        ? CARRIES.exec(shown)?.[0]
        : (UNSEEN.exec(shown)?.[0] ??
          (endsLine ? LINE_ENDS.exec(shown)?.[0] : undefined) ??
          (needsMarks ? undefined : MARKS.exec(shown)?.[0])));

    return sign && !ignored(path) && !text.includes(ALLOW)
      ? [
          {
            text: `invisible character ${codePoint(sign)} in ${path}:${line}`,
            hint: `${sign === turn ? 'It can show the line in another order than it runs' : "It can't be seen"}. Delete it, or write its code if it is meant.`,
          },
        ]
      : [];
  });
}

const UNITS = { B: 1, KB: 1000, MB: 1000 ** 2, GB: 1000 ** 3 };

/** How a size is written: "5 MB", or a number of bytes. */
export const SIZE = /^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)?$/i;

/** @param {string | number} size */
function bytes(size) {
  const [, number, unit = 'B'] = SIZE.exec(`${size}`) ?? [];

  return Number(number) * UNITS[/** @type {keyof typeof UNITS} */ (unit.toUpperCase())];
}

/** @param {true | string | number | import('../types/index.js').FileSizeConfig} setting @param {Source} source @returns {Found[]} */
function fileSize(setting, source) {
  const { max = '5 MB', ignore } =
    typeof setting === 'object' ? setting : { max: setting === true ? undefined : setting };
  const limit = bytes(max);
  const ignored = matcher(ignore);
  return changedFiles(source.diff).flatMap(({ path, size }) =>
    size > limit && !ignored(path)
      ? [
          {
            text: `${path} is ${(size / UNITS.MB).toFixed(1)} MB, over ${max}`,
            hint: 'It would stay in the history for good. Make it smaller, or add it to fileSize.ignore.',
          },
        ]
      : [],
  );
}

/** @param {true | import('../types/index.js').IgnoreConfig} setting @param {Source} source @returns {Found[]} */
const lockfile = (setting, source) => checkLocks(source, matcher(settings(setting).ignore));

/** The types of a commit, then words in lowercase: `feat/dark-theme`. */
const WORK = /^(?:feat|fix|perf|refactor|docs|test|style|build|ci|chore|revert)\/([a-z0-9._-]+)$/;

/** The branch of a release or a hotfix, with the version alone: `release/1.4.0`. */
const VERSIONED = /^(?:release|hotfix)\/\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?$/;

/** Branches that tools name by themselves: Dependabot, Renovate, release tools, and "Revert" and the merge queue on GitHub. */
const TOOLS = /^(?:(?:dependabot|renovate|changeset-release|gh-readonly-queue)\/|release-please--|revert-\d+-)/;

/** @type {(string | RegExp)[]} */
const BRANCHES = ['main', 'master', WORK, VERSIONED, TOOLS];

/** Says nothing about the work when it is the whole name. */
const VAGUE = /^(?:changes?|fix|misc|new|stuff|temp|test|tmp|updates?|wip|work)$/;

/** A day or a month in a name: `2026-12-23`. */
const DATE = /(?:^|-)20\d{2}-?(?:0[1-9]|1[0-2])(?:-?(?:0[1-9]|[12]\d|3[01]))?(?:-|$)/;

/**
 * What is wrong with the short name of a branch, the part after the type, or an empty string.
 *
 * @param {string} name @param {number} words The most it may have. The number of an issue in front is none.
 */
function shortName(name, words) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    return 'Use lowercase letters and digits, with one hyphen between words.';
  }

  if (DATE.test(name)) {
    return 'Leave out the date.';
  }

  const rest = name.replace(/^\d+(?:-|$)/, '');

  if (rest === '' || VAGUE.test(rest)) {
    return 'Say what the work is, such as "feat/dark-theme".';
  }

  return rest.split('-').length > words ? `Say it in at most ${words} words.` : '';
}

/** Whether this is what GitHub checked out, not a repository that a test makes somewhere else. */
function inWorkspace() {
  const { GITHUB_WORKSPACE: folder } = process.env;

  if (!folder) {
    return true;
  }

  try {
    const path = relative(realpathSync(folder), realpathSync('.'));
    return !path.startsWith('..') && !isAbsolute(path);
  } catch {
    return true;
  }
}

/** Whether GitHub or GitLab runs this for a pull request from a fork, whose branch goes away on merging. */
function isFromFork() {
  const { CI_MERGE_REQUEST_SOURCE_PROJECT_ID: source, CI_MERGE_REQUEST_PROJECT_ID: target } = process.env;

  if (source && target) {
    return source !== target;
  }

  const { GITHUB_EVENT_PATH: path } = process.env;
  const { pull_request: found } = path ? JSON.parse(readFileSync(path, 'utf8')) : {};

  return Boolean(found?.base?.repo) && found.head?.repo?.full_name !== found.base.repo.full_name;
}

/** The branch that the commits here are for, or an empty string. */
function currentBranch() {
  // On a pull request GitHub checks out a commit of its own, on no branch, and GitLab does so every time.
  const {
    GITHUB_HEAD_REF: onGitHub = '',
    CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: ofMergeRequest,
    CI_COMMIT_BRANCH: onGitLab,
  } = process.env;

  return (
    (inWorkspace() ? onGitHub : '') ||
    askGit('symbolic-ref', '--quiet', '--short', 'HEAD') ||
    onGitHub ||
    ofMergeRequest ||
    onGitLab ||
    ''
  );
}

/** @param {true | import('../types/index.js').BranchConfig} setting @returns {Found[]} */
const branch = (setting) => branchName(setting, currentBranch());

/**
 * @param {true | import('../types/index.js').BranchConfig} setting @param {string} name
 * @param {string} [rename] The command for another name.
 * @returns {Found[]}
 */
export function branchName(setting, name, rename = 'git branch -m <name>') {
  const { allow = BRANCHES, add = [], words, forks = true } = settings(setting);

  const isOne = (/** @type {(string | RegExp)[]} */ patterns) =>
    patterns.some((pattern) =>
      pattern instanceof RegExp ? name.search(pattern) !== -1 : picomatch.isMatch(name, pattern),
    );
  const fits = isOne([...allow, ...add]);
  // Solo's own form for work is the one with words to count.
  const [, short] = WORK.exec(name) ?? [];
  const wrong = words && short && allow === BRANCHES && !isOne(add) ? shortName(short, words) : '';

  // Without a name nothing is on a branch, as in a rebase.
  if (name === '' || (fits && !wrong) || (!forks && isFromFork())) {
    return [];
  }

  const hint =
    wrong ||
    (allow !== BRANCHES
      ? `It may be: ${[...allow, ...add].join(', ')}. ${rename.startsWith('git push') ? 'Push it under another name' : 'Rename it'}:`
      : /^(?:release|hotfix)\//.test(name)
        ? 'Name it by the version alone, such as "release/1.4.0":'
        : 'Name it by what it brings, such as "feat/dark-theme":');

  return [{ text: `the branch is named "${name}"`, hint: `${hint}\n${rename}` }];
}

const SCRIPTS = '**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts,vue,svelte}';
const PHP = '**/*.php';
const TESTS = [
  '**/*{.,-,_}{test,spec,cy}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}',
  '**/{__tests__,test,tests}/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}',
];

/**
 * What is written to look into a running program, and left behind.
 *
 * Scripts print with `console.log`, so it is no leftover there.
 *
 * @type {Record<string, { files: string | string[], except?: string[], pattern: RegExp }>}
 */
export const LEFTOVERS = {
  'console.log': {
    files: SCRIPTS,
    except: ['*.{mjs,cjs,mts,cts}', '**/{bin,scripts}/**'],
    pattern: /\bconsole\.(?:log|debug|dir|table|trace)\(/,
  },
  debugger: {
    files: SCRIPTS,
    pattern:
      /(?:^|[;{)\s])debugger\s*;|(?:^|[;{)]|\belse\b|(?:^|[;{}])\s*(?:do|case\b.{0,200}:|default\s*:))\s*debugger\s*(?:$|\}|\/[/*])/,
  },
  '.only': {
    files: TESTS,
    pattern:
      /\b(?:it|test|describe|context|suite|specify|bench)(?:\.\w+(?:\([^()]{0,200}\))?){0,5}\.only(?:\.\w+)?(?:<[^()]{0,200}>)?[(`]/,
  },
  // A project may have a function named `fit`, so the test itself has to follow, or the end of the line after a name.
  'focused test': {
    files: TESTS,
    pattern: new RegExp(
      [
        String.raw`^\s*(?:(?:fdescribe|fcontext)\(|(?:fit|fdescribe|fcontext)\.each[(\x60]`,
        String.raw`fit\(\s*(["'\x60]).*?\1\s*,?\s*(?:$|(?:\{[^}]*\}\s*,\s*)?(?:async\b|function\b|\w+\s*=>|\([^()]*(?:$|\)\s*(?::[^=]*)?=>)|(?:fakeAsync|waitForAsync|inject)\())`,
        String.raw`fit\(\s*[\w.$]+\s*,\s*(?:async\b|function\b|\(\)\s*=>\s*\{\s*$))`,
      ].join('|'),
    ),
  },
  'pause()': { files: TESTS, pattern: /\b(?:page|cy)\.pause\(\)/ },
  dd: { files: PHP, pattern: /(?<!function\s+|::|->|[\w$\\])(?:dd|ddd)\(|->dd\(|@dd\(/ },
  dump: { files: PHP, pattern: /(?<!function\s+|::|->|[\w$\\])(?:dump|var_dump)\(|->dump\(\)|@dump\(/ },
  ray: { files: PHP, pattern: /(?<!function\s+|::|->|[\w$\\])ray\(/ },
  'dbg!': { files: '**/*.rs', pattern: /\bdbg!\s*[([{]/ },
  breakpoint: {
    files: '**/*.py',
    pattern:
      /(?<![\w.]|def\s+)(?:breakpoint|set_trace)\(|\b(?:i?pdb|pudb|wdb|rpdb|web_pdb|rdb|pytest)\.set_trace\(|\bpu\.db\b|\bdebugpy\.breakpoint\(/,
  },
  'binding.pry': {
    files: '**/{*.{rb,erb,rake,haml,slim},Rakefile}',
    pattern: /\bbinding\.(?:pry|remote_pry|irb|break|b)\b(?!\s*=)|(?:<%-?|^\s*-)\s*(?:byebug|debugger)\s*(?:-?%>|$)/,
  },
  byebug: {
    files: '**/{*.{rb,rake},Rakefile}',
    pattern: /(?:^|[;{]|&&|\bthen\b)\s*(?:byebug|debugger)\s*(?:$|[;#(}]|(?:if|unless)\b)/,
  },
  'focused spec': {
    files: '**/*_spec.rb',
    pattern: /^\s*(?:(?:RSpec\.)?(?:fdescribe|fcontext)[ (]|fit\s*(?:\(?["']|\{|do\b))/,
  },
  'runtime.Breakpoint': { files: '**/*.go', pattern: /\bruntime\.Breakpoint\(\)/ },
  'Debugger.Break': { files: '**/*.cs', pattern: /\bDebugger\.(?:Break|Launch)\(\)/ },
  'debugger()': { files: '**/*.dart', pattern: /(?<![\w.$]|void\s+|bool\s+)(?:dev(?:eloper)?\.)?debugger\(/ },
  _printChanges: { files: '**/*.swift', pattern: /\bSelf\._(?:print|log)Changes\(\)/ },
};

/** Comments at the start of a line that end there, with code behind them or not. One may have begun above. */
const CLOSED_COMMENTS = /^(?:\s*\*(?=[\s*/]).*?\*\/|\s*\*\/)?(?:\s*(?:\{?\/\*.*?\*\/\}?|<!--.*?-->|\{\{--.*?--\}\}))*/;

/** A line that is a comment as a whole: What is in it doesn't run. */
const COMMENT = /^\s*(?:\/\/|\*(?:[\s*/]|$)|\{?\/\*|\{\{--|<!--|<%#|-#)/;
/** In these, such a line has a private name, or an attribute. */
const NO_HASH = matcher(['*.{js,jsx,ts,tsx,mjs,cjs,mts,cts,vue,svelte,rs,go,cs,dart,swift,java,kt,c,h,cpp}']);

/** @param {string} path @param {string} text */
const isComment = (path, text) =>
  COMMENT.test(text) ||
  (/^\s*#(?!\[)/.test(text) && !NO_HASH(path)) ||
  (/^\s*\/(?:\s|!)/.test(text) && path.endsWith('.slim'));

/** @param {true | import('../types/index.js').DebugConfig} setting @param {Source} source @returns {Found[]} */
function debug(setting, source) {
  const { ignore, patterns = {} } = settings(setting);
  const ignored = matcher(ignore);
  const kinds = Object.entries({ ...LEFTOVERS, ...patterns }).flatMap(([name, kind]) => {
    if (!kind) {
      return [];
    }

    const { files, except, pattern } =
      kind instanceof RegExp ? { files: undefined, except: undefined, pattern: kind } : { except: undefined, ...kind };
    const inside = files ? matcher([files].flat()) : () => true;
    const outside = matcher(except);

    return [{ name, pattern, fits: (/** @type {string} */ path) => inside(path) && !outside(path) }];
  });

  return source.lines().flatMap(({ path, line, text }) => {
    const code = text.replace(CLOSED_COMMENTS, '');
    const kind =
      !ignored(path) &&
      !text.includes(ALLOW) &&
      !isComment(path, code) &&
      kinds.find(({ pattern, fits }) => fits(path) && code.search(pattern) !== -1);

    return kind
      ? [
          {
            text: `${kind.name} left in ${path}:${line}`,
            hint: `Take it out. If it belongs there, write "${ALLOW}" on the line, or add the file to debug.ignore.`,
          },
        ]
      : [];
  });
}

/** @param {true | import('../types/index.js').WhitespaceConfig} setting @param {Source} source @returns {Found[]} */
function whitespace(setting, source) {
  const { ignore, trailing = true, finalNewline = true, eol = 'lf' } = settings(setting);

  const ignored = matcher(ignore);
  // Two spaces at the end of a line break it in Markdown; a patch keeps the spaces of its lines.
  const meant = matcher(['*.md', '*.mdx', '*.patch', '*.diff']);
  // Written by drawing programs, which leave it out.
  const drawn = matcher(['*.svg']);
  /** One finding for each file and kind: A file saved with other line ends has thousands. @type {Map<string, { text: string, lines: number[] }>} */
  const found = new Map();
  const add = (/** @type {string} */ text, /** @type {AddedLine} */ { path, line }) => {
    const key = `${path}\0${text}`;
    found.set(key, { text: `${text} in ${path}`, lines: [...(found.get(key)?.lines ?? []), line] });
  };

  for (const added of source.lines()) {
    // The path a link points to is no text of a person.
    if (added.link || ignored(added.path)) {
      continue;
    }

    const crlf = added.text.endsWith('\r');

    if (trailing && !meant(added.path) && /[ \t]$/.test(crlf ? added.text.slice(0, -1) : added.text)) {
      add('spaces at the end of a line', added);
    }

    if (!added.open && ((eol === 'lf' && crlf) || (eol === 'crlf' && !crlf))) {
      add(eol === 'lf' ? 'Windows line ends (CRLF)' : 'Unix line ends (LF)', added);
    }

    if (finalNewline && added.open && !drawn(added.path)) {
      add('no newline at the end', added);
    }
  }

  return [...found.values()].map(({ text, lines }) => ({
    text: `${text}:${lines[0]}${lines.length > 1 ? ` and ${lines.length - 1} more` : ''}`,
  }));
}

/** What Windows keeps for devices, whatever ending follows. */
const DEVICE = /^(?:con|prn|aux|nul|com[1-9\u00B9\u00B2\u00B3]|lpt[1-9\u00B9\u00B2\u00B3])(?:\.|$)/i;

/** The most bytes a name may have on Linux. macOS and Windows count letters. */
const LONGEST = 255;

/** Why a file or folder can't have a name everywhere, or an empty string. @param {string} name @param {boolean} windows */
function wrongName(name, windows) {
  if (Buffer.byteLength(name) > LONGEST) {
    return `has a name over ${LONGEST} bytes, which Linux can't store`;
  }

  if (!windows) {
    return '';
  }

  // eslint-disable-next-line no-control-regex -- Windows refuses them.
  const [sign] = /[<>:"|?*\\\u0001-\u001F]/.exec(name) ?? [];

  return sign
    ? `has ${sign < ' ' ? codePoint(sign) : `"${sign}"`} in its name, which Windows can't store`
    : DEVICE.test(name)
      ? 'has a name that Windows keeps for a device'
      : /[. ]$/.test(name)
        ? `ends in a ${name.endsWith('.') ? 'period' : 'space'}, which Windows leaves out`
        : '';
}

/** A path in one line. @param {string} path */
// eslint-disable-next-line no-control-regex -- They would break the line.
const shown = (path) => path.replace(/[\u0001-\u001F]/g, (sign) => `<${codePoint(sign)}>`);

/** @param {true | import('../types/index.js').FileNamesConfig} setting @param {Source} source @returns {Found[]} */
function fileNames(setting, source) {
  const { ignore, windows = true } = settings(setting);
  const ignored = matcher(ignore);
  const changed = source.paths().filter((path) => !ignored(path));

  if (changed.length === 0) {
    return [];
  }

  const all = git(source.commit ? ['ls-tree', '-r', '--name-only', '-z', source.commit] : ['ls-files', '-z'])
    .split('\0')
    .filter(Boolean);
  /** Each folder and file by its name as macOS and Windows see it. @type {Map<string, Set<string>>} */
  const seen = new Map();
  const keyOf = (/** @type {string} */ part) => part.normalize('NFC').toLowerCase();
  const parts = (/** @type {string} */ path) =>
    path.split('/').map((_, index, names) => names.slice(0, index + 1).join('/'));

  for (const part of new Set(all.flatMap(parts))) {
    const key = keyOf(part);
    seen.set(key, (seen.get(key) ?? new Set()).add(part));
  }

  const clashes = new Set(
    changed.flatMap((path) => {
      // The first part that clashes says it all: What is in two such folders clashes as well.
      const part = parts(path).find((one) => (seen.get(keyOf(one))?.size ?? 0) > 1);
      return part ? [keyOf(part)] : [];
    }),
  );
  // Once for a folder, whatever is in it.
  const wrong = new Map(
    changed.flatMap((path) => {
      const names = path.split('/');
      const index = names.findIndex((name) => wrongName(name, windows));
      return index < 0 ? [] : [[names.slice(0, index + 1).join('/'), wrongName(names[index], windows)]];
    }),
  );

  return [
    ...[...wrong].map(([path, why]) => ({
      text: `${shown(path)} ${why}`,
      hint: 'Git can\'t check it out there. Rename it with "git mv".',
    })),
    ...[...clashes].map((key) => {
      const names = [...(seen.get(key) ?? [])].sort();
      const inCapitals = new Set(names.map((name) => name.normalize('NFC'))).size > 1;
      const inForm =
        new Set(names.map((name) => name.toLowerCase())).size > 1 ||
        new Set(names.map((name) => name.normalize('NFC'))).size < names.length;
      const how = [...(inCapitals ? ['in capitals'] : []), ...(inForm ? ['in how their letters are stored'] : [])];

      return {
        text: `${names.map(shown).join(' and ')} differ only ${how.join(' and ')}`,
        hint: `macOS ${inForm ? 'takes' : 'and Windows take'} them for one, Linux for two. Rename one with "git mv".`,
      };
    }),
  ];
}

/**
 * A task in a comment, and what makes it one that can be found again: an issue, a ticket, or a link. What an opening
 * quotation mark stands before is a text, such as `"#TODO"`, `page#TODO` is an address, and `TODO.md` is a file.
 */
const TASK =
  /(?<!(?:^|[\s([{=,:])(?:`["']|["'`])[/*#<!-]{0,8})(?:\/\/|\/?\*|(?<!\w)#|#(?=\s)|<!--|(?<!\w)--|--(?=\s)|;)\s*@?(TODO|FIXME|HACK)\b(?!\.(?:md|markdown|mdx|txt|rst|org)\b)/;
const ISSUE = /#\d+|\b[A-Z][A-Z0-9]+-\d+\b|https?:\/\//;

/** @param {true | import('../types/index.js').TodosConfig} setting @param {Source} source @returns {Found[]} */
function todos(setting, source) {
  const { ignore = ['*.md', '*.markdown', '*.mdx'], pattern = TASK, issue = ISSUE } = settings(setting);
  const ignored = matcher(ignore);

  return source.lines().flatMap(({ path, line, text }) => {
    const match = text.match(pattern);
    const word = match?.[1] ?? match?.[0];

    return word && text.search(issue) === -1 && !text.includes(ALLOW) && !ignored(path)
      ? [
          {
            text: `${word} without an issue in ${path}:${line}`,
            hint: `Do it now, or name the issue: "TODO: #12 ...". If it is no task, write "${ALLOW}" on the line.`,
          },
        ]
      : [];
  });
}

/** Addresses Git makes up from the name of the computer when none is set. */
const MADE_UP = /^$|@(?:localhost|[^@.]*|.*\.(?:local|localdomain|lan|home|internal|\(none\)))$/i;

/** @param {true | import('../types/index.js').AuthorConfig} setting @param {Source} source @returns {Found[]} */
function author(setting, source) {
  const { emails } = settings(setting);
  const email = source.email();
  const fits = emails
    ? emails.some((allowed) =>
        allowed instanceof RegExp ? email.search(allowed) !== -1 : picomatch.isMatch(email, allowed, { nocase: true }),
      )
    : !MADE_UP.test(email);

  // A bot writes under an address of its own.
  if (fits || email.endsWith('[bot]@users.noreply.github.com')) {
    return [];
  }

  return [
    {
      text: `the author's address is "${email}"`,
      hint: `${emails ? `It may be: ${emails.join(', ')}.` : 'It is made up from the name of the computer.'} Set it for this project:\ngit config user.email <address>`,
    },
  ];
}

/** @type {Record<string, (setting: any, source: Source) => Found[]>} */
const CHECKS = {
  secrets,
  conflicts,
  invisible,
  debug,
  todos,
  whitespace,
  fileNames,
  fileSize,
  lockfile,
  author,
  branch,
};

/** Those for a merge, whose files were checked where they come from: Only what is new in it counts. */
const OF_MERGE = ['secrets', 'conflicts'];

/** Those for commits that are pushed, which may have got past the hook, or were made by a tool that runs none. */
export const OF_PUSH = ['secrets', 'conflicts', 'author'];

/**
 * Runs the checks the config turns on, for what is staged or for a commit.
 *
 * @param {SoloConfig} config @param {Source} [source] @param {string[]} [names] The checks to choose from.
 * @returns {{ ran: number, found: (Found & { name: string })[] }}
 */
export function quickChecks(config, source = staged(), names = Object.keys(CHECKS)) {
  const on = Object.entries(CHECKS).filter(
    ([name]) =>
      config[/** @type {keyof SoloConfig} */ (name)] &&
      names.includes(name) &&
      (!source.merges || OF_MERGE.includes(name)),
  );

  return {
    ran: on.length,
    found: on.flatMap(([name, check]) =>
      check(config[/** @type {keyof SoloConfig} */ (name)], source).map((found) => ({ ...found, name })),
    ),
  };
}

/**
 * The same for commits already made, each with its name behind what is found in it.
 *
 * @param {SoloConfig} config @param {Source[]} sources @param {string[]} [names]
 */
export function checksOfCommits(config, sources, names) {
  const all = sources.map((source) => ({ ...quickChecks(config, source, names), commit: source.commit?.slice(0, 7) }));

  return {
    ran: Math.max(0, ...all.map(({ ran }) => ran)),
    found: all.flatMap(({ found, commit }) =>
      found.map((one) => ({ ...one, text: `${one.text}, in commit ${commit}` })),
    ),
  };
}

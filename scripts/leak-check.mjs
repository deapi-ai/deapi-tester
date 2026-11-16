#!/usr/bin/env node
// Scans files for secrets and private/internal data before they are committed or published.
//
//   node scripts/leak-check.mjs              staged files (git index content) — used by the pre-commit hook
//   node scripts/leak-check.mjs --all        every tracked + untracked (non-ignored) file
//   node scripts/leak-check.mjs --pack       every file `npm pack` would publish, incl. source-map sourcesContent
//   node scripts/leak-check.mjs --msg FILE   a commit message (commit-msg hook)
//
// A false positive can be silenced on its line with `leak-check: allow <rule-name>` (or a bare
// `leak-check: allow` for every rule); allowed lines are counted in the summary.
import { execFileSync, execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const mode = args.includes('--pack') ? 'pack' : args.includes('--all') ? 'all' : args.includes('--msg') ? 'msg' : 'staged';
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const gitOr = (fallback, ...a) => {
  try {
    return git(...a).trim();
  } catch {
    return fallback;
  }
};

const SKIP = [/(^|\/)scripts\/leak-check\.mjs$/, /\.(png|jpe?g|gif|webp|mp3|mp4|wav|ico|woff2?|ttf|eot)$/i];
const LOCKFILE = /(^|\/)package-lock\.json$/;
/** File names that must never be committed or published (`.env.example` / `.env.<name>.example` templates are allowed). */
const FORBIDDEN_FILES =
  /(^|\/)(\.env(?!(?:\.[\w-]+)?\.example$)(\..*)?|\.envrc|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*\.(pem|key|p12|pfx|keystore)|credentials[^/]*\.json|\.claude\/settings\.local\.json)$/i;

const RULES = [
  // DeAPI keys (placeholders such as sk-dp-<id>-<secret> are allowed)
  { name: 'deapi-api-key', re: /sk-dp-(?!<id>-<secret>)\d+-(?!\.\.\.)[A-Za-z0-9_\-]{12,}/ },
  { name: 'legacy-deapi-key', re: /\b\d{1,10}(?:\||%7C)[A-Za-z0-9]{30,}/i },
  { name: 'bearer-token', re: /\bBearer\s+(?!\$\{|<|\*\*\*)[A-Za-z0-9._~+/=\-|]{16,}/i },
  {
    name: 'secret-assignment',
    re: /(?:api[_-]?key|api[_-]?token|secret|passw(?:or)?d|token|client[_-]?secret)["']?\s*[:=]\s*["'`]?(?!<|\$\{|your[-_]|process\.env)(?=[A-Za-z0-9+/_\-.|~]*\d)(?=[A-Za-z0-9+/_\-.|~]*[A-Za-z])[A-Za-z0-9+/_\-.|~]{16,}/i,
  },
  { name: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\./ },
  { name: 'aws-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/ },
  { name: 'npm-token', re: /\bnpm_[A-Za-z0-9]{30,}\b/ },
  {
    name: 'vendor-key',
    re: /\b(?:AIza[0-9A-Za-z_-]{35}|sk_live_[0-9A-Za-z]{16,}|whsec_[A-Za-z0-9+/]{24,}|sk-ant-[A-Za-z0-9_-]{20,}|xox[abprse]-[A-Za-z0-9-]{10,})|hooks\.slack\.com\/services\/|discord(?:app)?\.com\/api\/webhooks\//,
  },
  { name: 'url-credentials', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@\/'"`]+:[^\s@\/'"`]+@/i },
  { name: 'signed-url', re: /[?&](?:X-Amz-Signature|X-Goog-Signature|Signature|sig|token)=[A-Za-z0-9%._-]{16,}/i },
  // Local machine / internal data
  {
    name: 'local-path',
    re: /\b[A-Za-z]:(?:\\{1,2}|\/)(?:Users|W|Projects|dev|src|work|Documents|repos)(?:\\{1,2}|\/)|file:\/\/\/[A-Za-z]:|\/(?:home|Users|mnt\/[a-z])\/[a-z][\w.-]+\//i,
  },
  { name: 'local-file-dependency', re: /["']file:\.{1,2}\// },
  { name: 'ticket-id', re: /\b(?:DEV|TEC|OPS|INFRA|SUP|BUG|DEPIN)-\d{2,6}\b/ },
  {
    name: 'non-production-host',
    re: /\b[a-z0-9.-]*(?:dev|develop|stag(?:e|ing)|sandbox|qa|uat|preprod|internal)[a-z0-9.-]*\.(?:deapi|depin)[a-z0-9-]*\.[a-z]{2,}\b|\.deapi\.dev\b|\bghash\.dev\b|\.(?:internal|corp|lan|svc\.cluster\.local)\b|\.(?:ngrok(?:-free)?\.app|ngrok\.io|trycloudflare\.com)\b/i,
  },
  {
    name: 'ipv4',
    re: /\b(?!(?:127|0)\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b(?![.\d])/,
  },
  {
    name: 'email',
    re: /[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b|anthropic\.com\b|users\.noreply\.github\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  },
];

// The committer's own identity must not appear in file content (commit metadata is fine).
for (const [key, label] of [
  ['user.name', 'git-user-name'],
  ['user.email', 'git-user-email'],
]) {
  const value = gitOr('', 'config', key);
  if (value.length >= 4) {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    RULES.push({ name: label, re: new RegExp(escaped, 'i') });
  }
}

const mask = (line) =>
  line
    .trim()
    .replace(/[A-Za-z0-9_|+/=.%-]{16,}/g, (s) => `${s.slice(0, 4)}…`)
    .slice(0, 160);

let problems = 0;
let allowed = 0;

function scanText(label, text) {
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    // Also test a normalised copy (JSON-escaped backslashes, URL-encoded pipes).
    const variants = [raw, raw.replace(/\\\\/g, '\\').replace(/%7C/gi, '|')];
    const allowMatch = raw.match(/leak-check: allow(?: ([\w-]+))?/);
    for (const rule of RULES) {
      if (!variants.some((v) => rule.re.test(v))) continue;
      if (allowMatch && (!allowMatch[1] || allowMatch[1] === rule.name)) {
        allowed++;
        continue;
      }
      console.error(`LEAK  ${label}:${i + 1}  [${rule.name}]  ${mask(raw)}`);
      problems++;
    }
  });
}

function scanLockfile(label, text) {
  let lock;
  try {
    lock = JSON.parse(text);
  } catch {
    return;
  }
  for (const [name, pkg] of Object.entries(lock.packages ?? {})) {
    if (!name) continue;
    if (pkg.link || (typeof pkg.resolved === 'string' && !pkg.resolved.startsWith('https://registry.npmjs.org/'))) {
      console.error(`LEAK  ${label}: [lockfile] ${name} resolves outside the public npm registry`);
      problems++;
    }
  }
}

function scanFile(label, text) {
  if (FORBIDDEN_FILES.test(label)) {
    console.error(`LEAK  ${label}: file of this kind must never be committed or published`);
    problems++;
    return;
  }
  if (LOCKFILE.test(label)) {
    scanLockfile(label, text);
    return;
  }
  scanText(label, text);
  if (label.endsWith('.map')) {
    try {
      const map = JSON.parse(text);
      (map.sources ?? []).forEach((s, i) => scanText(`${label}#sources[${i}]`, String(s)));
      (map.sourcesContent ?? []).forEach((s, i) => s && scanText(`${label}#${map.sources?.[i] ?? i}`, s));
    } catch {
      /* not JSON */
    }
  }
}

let count = 0;
if (mode === 'msg') {
  const file = args[args.indexOf('--msg') + 1];
  // Ignore comment lines git adds to the message template.
  const text = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((l) => !l.startsWith('#'))
    .join('\n');
  scanText('commit message', text);
  count = 1;
} else if (mode === 'pack') {
  const out = execSync('npm pack --dry-run --json --ignore-scripts', { encoding: 'utf8' });
  const files = JSON.parse(out)[0].files.map((f) => f.path);
  for (const file of files) {
    if (SKIP.some((re) => re.test(file)) || !existsSync(file)) continue;
    scanFile(file, readFileSync(file, 'utf8'));
    count++;
  }
} else {
  const list =
    mode === 'all'
      ? git('ls-files', '--cached', '--others', '--exclude-standard')
      : git('diff', '--cached', '--name-only', '--diff-filter=ACMR');
  for (const file of list.split('\n').map((f) => f.trim()).filter(Boolean)) {
    if (SKIP.some((re) => re.test(file))) continue;
    let text;
    if (mode === 'all') {
      if (!existsSync(file)) continue;
      text = readFileSync(file, 'utf8');
    } else {
      text = git('show', `:${file}`); // what will actually be committed
    }
    scanFile(file, text);
    count++;
  }
  // Branch names end up public too.
  const branch = gitOr('', 'rev-parse', '--abbrev-ref', 'HEAD');
  if (branch) scanText('branch name', branch);
}

if (problems) {
  console.error(
    `\nleak-check: ${problems} possible leak(s). Fix them, or mark a false positive with "leak-check: allow <rule>".`,
  );
  process.exit(1);
}
console.log(`leak-check (${mode}): ${count} file(s) clean${allowed ? `, ${allowed} allowed line(s)` : ''}`);

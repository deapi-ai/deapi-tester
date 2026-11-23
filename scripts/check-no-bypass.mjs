#!/usr/bin/env node
// Self-check: nothing reaches deAPI or its storage except through the SDK.
//
// Frontend (src/components, src/hooks, src/app/page.tsx, src/app/layout.tsx and
// the in-page SDK runtime src/lib/browser-*.ts):
// every request target — fetch(), apiFetch(), EventSource, WebSocket,
// XMLHttpRequest, sendBeacon, window.open, and src= / href= of media and links —
// must be a tester route (`/api/...`), a result routed through `resultMediaUrl()`
// (-> /api/result), an in-page data:/blob: URL, or carry an explicit
// `no-bypass: allow <reason>` comment on its line.
//
// Server (src/app/api, src/lib, src/middleware.ts): no bare fetch() / http(s)
// requests / WebSocket except in the SDK bridge (src/lib/deapi-sdk.ts and
// src/lib/sdk-traffic.ts), where the SDK's injected (recording) fetch lives.
//
// "SDK runs on: browser" — the SDK runs in the page and calls deAPI itself:
//   - a DeapiClient is built only in the in-page runtime (src/lib/browser-*.ts),
//     the only place allowed to pass `dangerouslyAllowBrowser`; the base client
//     cannot send, every request client is `base.withOptions({ fetch:
//     recorder.fetch })` (records through sdk-traffic, shares the caches);
//   - the code the page runs (browser-*.ts and every src/lib module it imports)
//     has no bare fetch() outside sdk-traffic and no server-only import;
//   - media elements and result links use resultMediaUrl() -> /api/result (the
//     SDK's downloadStream on the server) in BOTH modes, never the storage URL;
//   - /api/browser-credentials hands out the token only in browser mode, to a
//     local same-origin request, never cached (lib/credentials-policy.ts, run
//     below against every case).
//
//   node scripts/check-no-bypass.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const ALLOW = /no-bypass:\s*allow\b/;
const posix = (f) => f.split(path.sep).join('/');

function files(target) {
  const abs = path.join(ROOT, target);
  if (!existsSync(abs)) return [];
  if (statSync(abs).isFile()) return [target];
  return readdirSync(abs).flatMap((name) => files(path.join(target, name)));
}
const isCode = (f) => /\.(tsx?|jsx?|mjs)$/.test(f);

const problems = [];
const report = (file, n, line, why) => problems.push(`${file}:${n}: ${why}\n    ${line.trim()}`);

// An argument / attribute expression that is a safe request target.
function safeTarget(expr) {
  const e = expr.trim();
  return (
    /^['"`]\/api\//.test(e) || // tester route
    /^['"`]#/.test(e) || // in-page anchor
    /^['"`](data|blob):/.test(e) ||
    /^`data:/.test(e) ||
    /^resultMediaUrl\(/.test(e) // -> /api/result (SDK downloadStream), in both modes
  );
}

// ── Frontend ──
const isBrowserLib = (f) => /^src\/lib\/browser-[^/]+\.tsx?$/.test(posix(f));
const FRONTEND = [
  ...['src/components', 'src/hooks', 'src/app/page.tsx', 'src/app/layout.tsx'].flatMap(files),
  ...files('src/lib').filter(isBrowserLib),
].filter(isCode);
const CALLS = [
  [/\bfetch\(\s*([^,)]*)/g, 'fetch()'],
  [/(?<![\w`'"])apiFetch\(\s*([^,)]*)/g, 'apiFetch()'],
  [/new\s+EventSource\(\s*([^,)]*)/g, 'EventSource'],
  [/new\s+WebSocket\(\s*([^,)]*)/g, 'WebSocket'],
  [/navigator\.sendBeacon\(\s*([^,)]*)/g, 'sendBeacon'],
  [/window\.open\(\s*([^,)]*)/g, 'window.open'],
  [/\b(?:src|href|poster|action)=\{([^}]*)\}/g, 'src/href'],
  [/\b(?:src|href|poster|action)="(https?:[^"]*)"/g, 'src/href literal'],
];
for (const file of FRONTEND) {
  readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
    if (ALLOW.test(line) || /^\s*(\/\/|\*)/.test(line)) return;
    if (/XMLHttpRequest/.test(line)) report(file, i + 1, line, 'XMLHttpRequest');
    for (const [re, what] of CALLS) {
      for (const m of line.matchAll(re)) {
        if (what === 'apiFetch()' && /function\s+apiFetch/.test(line)) continue; // its definition
        const target = what === 'src/href literal' ? `"${m[1]}"` : m[1];
        if (!safeTarget(target)) report(file, i + 1, line, `${what} target is not /api/... or resultMediaUrl(): ${target.trim()}`);
      }
    }
  });
}

// ── Server ──
const SERVER = ['src/app/api', 'src/lib', 'src/middleware.ts'].flatMap(files).filter(isCode).filter((f) => !isBrowserLib(f));
const SDK_BRIDGE = new Set(['src/lib/deapi-sdk.ts', 'src/lib/sdk-traffic.ts']);
const SERVER_CALLS = [
  [/(^|[^.\w])fetch\(/, 'bare fetch()'],
  [/from\s+['"](node:)?https?['"]|require\(\s*['"](node:)?https?['"]\s*\)/, 'node http(s) module'],
  [/from\s+['"]undici['"]/, 'undici'],
  [/new\s+WebSocket\(/, 'WebSocket'],
];
for (const file of SERVER) {
  if (SDK_BRIDGE.has(posix(file))) continue;
  readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
    if (ALLOW.test(line) || /^\s*(\/\/|\*)/.test(line)) return;
    for (const [re, what] of SERVER_CALLS) {
      if (re.test(line)) report(file, i + 1, line, `${what} outside the SDK bridge (src/lib/deapi-sdk.ts, sdk-traffic.ts)`);
    }
  });
}

// ── Browser mode: who builds SDK clients ──
const ALL_SRC = files('src').filter(isCode);
for (const file of ALL_SRC) {
  const text = readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;
    if (/dangerouslyAllowBrowser\s*:/.test(line) && !isBrowserLib(file)) {
      report(file, i + 1, line, 'dangerouslyAllowBrowser outside the in-page SDK runtime (src/lib/browser-*.ts)');
    }
    if (/new\s+DeapiClient\(/.test(line) && FRONTEND.includes(file) && !isBrowserLib(file)) {
      report(file, i + 1, line, 'a component builds its own DeapiClient (use apiFetch() / lib/browser-sdk)');
    }
  });
}
{
  // The in-page request clients record every exchange (inspector, history,
  // masking): the base client (shared caches) has a fetch that refuses, and
  // every request uses `base.withOptions({ fetch: recorder.fetch })`.
  const file = 'src/lib/browser-sdk.ts';
  const text = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => !/^\s*(\/\/|\*)/.test(line))
    .join('\n');
  const clients = [...text.matchAll(/new\s+DeapiClient\(\{([\s\S]*?)\}\)/g)];
  for (const m of clients) {
    if (!/\bfetch:\s*unrecordedFetch\b/.test(m[1])) {
      problems.push(`${file}: an in-page base DeapiClient without \`fetch: unrecordedFetch\` (it could send unrecorded traffic)`);
    }
  }
  if (!/const unrecordedFetch = \(\): Promise<Response> =>\s*Promise\.reject\(/.test(text)) {
    problems.push(`${file}: unrecordedFetch must refuse every request`);
  }
  const derived = [...text.matchAll(/\.withOptions\(\{([^}]*)\}\)/g)];
  if (derived.length === 0 || derived.some((m) => !/\bfetch:\s*recorder\.fetch\b/.test(m[1]))) {
    problems.push(`${file}: every per-request client must be \`withOptions({ fetch: recorder.fetch })\``);
  }
  if (clients.length === 0) problems.push(`${file}: no in-page DeapiClient found (check is stale)`);
}

// ── Browser mode: what the page runs ──
// Every src/lib module the in-page runtime imports (transitively) runs in the
// browser: no Node-only imports, no server-only modules.
const SERVER_ONLY = [
  /^node:/,
  /^(fs|path|crypto|os|child_process|async_hooks|http|https|net|tls|stream)$/,
  /^next\/server$/,
  /(^|\/)(deapi-sdk|storage|config|upload-storage|webhook-storage|realtime-hub)$/,
];
const resolveLib = (from, spec) => {
  let target;
  if (spec.startsWith('@/')) target = path.join('src', spec.slice(2));
  else if (spec.startsWith('.')) target = path.join(path.dirname(from), spec);
  else return undefined;
  for (const ext of ['.ts', '.tsx', '/index.ts']) if (existsSync(target + ext)) return target + ext;
  return existsSync(target) ? target : undefined;
};
const seen = new Set();
const queue = files('src/lib').filter(isBrowserLib);
while (queue.length > 0) {
  const file = queue.shift();
  if (seen.has(posix(file))) continue;
  seen.add(posix(file));
  const text = readFileSync(file, 'utf8');
  const specs = [
    // static imports / re-exports (multi-line ones included); `import type` is erased
    ...[...text.matchAll(/^\s*(import|export)\s+(type\s+)?([^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)]
      .filter((m) => !m[2])
      .map((m) => m[4]),
    ...[...text.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]),
  ];
  for (const spec of specs) {
    if (SERVER_ONLY.some((re) => re.test(spec))) {
      problems.push(`${posix(file)}: imports server-only '${spec}', but the page runs it (reached from src/lib/browser-*.ts)`);
      continue;
    }
    const next = resolveLib(file, spec);
    if (next && isCode(next)) queue.push(next);
  }
}
for (const file of seen) {
  if (SDK_BRIDGE.has(file) || isBrowserLib(file)) continue;
  readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
    if (ALLOW.test(line) || /^\s*(\/\/|\*)/.test(line)) return;
    if (/(^|[^.\w])fetch\(/.test(line)) report(file, i + 1, line, 'bare fetch() in code the page runs (outside sdk-traffic)');
  });
}

// ── Browser mode: runtime rules ──
register(pathToFileURL('scripts/ts-hooks.mjs').href);
const { resultMediaUrl } = await import(pathToFileURL('src/lib/result-url.ts').href);
const { browserCredentialsAnswer } = await import(pathToFileURL('src/lib/credentials-policy.ts').href);
const { isLocalRequest } = await import(pathToFileURL('src/lib/local-request.ts').href);

let runtimeChecks = 0;
const rule = (name, fn) => {
  try {
    fn();
    runtimeChecks += 1;
  } catch (err) {
    problems.push(`${name}: ${err.message}`);
  }
};

const storage = 'https://storage.example.com/results/a.png?sig=x';
// Media always goes through the SDK on the server: one form, whatever the mode.
rule('resultMediaUrl is /api/result in every mode', () => {
  const routed = `/api/result?url=${encodeURIComponent(storage)}`;
  assert.equal(resultMediaUrl.length, 1, 'resultMediaUrl takes the URL only (no per-mode variant)');
  for (const extra of [undefined, 'server', 'browser']) assert.equal(resultMediaUrl(storage, extra), routed);
});

const SECRET = 'not-a-real-token-value';
const CLIENT_ID = 'client-id-placeholder';
const config = (sdkRuntime) => ({
  activeProfileId: 'p1',
  profiles: [{ id: 'p1', name: 'Test', apiUrl: 'https://api.example.com/api/v2', apiToken: SECRET, wsClientId: CLIENT_ID }],
  outputDir: './output',
  pollingIntervalMs: 2000,
  maxPollingAttempts: 120,
  fallbackPollIntervalMs: 10000,
  apiTransport: 'sdk',
  sdkFillModelDefaults: true,
  sdkRuntime,
});
const headers = (h) => new Headers(h);
const leaks = (answer) => JSON.stringify(answer.body).includes(SECRET) || JSON.stringify(answer.body).includes(CLIENT_ID);
const refused = (answer, why) => {
  assert.equal(answer.status, 403, `${why}: status ${answer.status}`);
  assert.ok(!leaks(answer), `${why}: a secret in the answer`);
  assert.match(answer.headers['Cache-Control'] ?? '', /no-store/, `${why}: cacheable`);
};
const LOCAL = { host: 'localhost:3100' };

rule('credentials: server mode refuses (local request)', () => {
  const a = browserCredentialsAnswer(headers(LOCAL), config('server'));
  refused(a, 'server mode');
  assert.equal(a.body.mode, 'server');
});
for (const [why, h] of [
  ['non-local Host', { host: 'tester.example.com' }],
  ['LAN Host', { host: '198.51.100.20:3100' }],
  ['tunnel X-Forwarded-Host', { ...LOCAL, 'x-forwarded-host': 'abc.example.com' }],
  ['Cloudflare tunnel', { ...LOCAL, 'cf-connecting-ip': '203.0.113.7' }],
  ['cross-site fetch', { ...LOCAL, 'sec-fetch-site': 'cross-site' }],
  ['same-site fetch', { ...LOCAL, 'sec-fetch-site': 'same-site' }],
  ['foreign Origin', { ...LOCAL, origin: 'https://evil.example.com' }],
  ['no Host', {}],
]) {
  rule(`credentials: browser mode refuses ${why}`, () => refused(browserCredentialsAnswer(headers(h), config('browser')), why));
  rule(`credentials: server mode refuses ${why}`, () => refused(browserCredentialsAnswer(headers(h), config('server')), why));
}
for (const [why, h] of [
  ['localhost', LOCAL],
  ['127.0.0.1', { host: '127.0.0.1:3100' }],
  ['[::1]', { host: '[::1]:3100' }],
  ['same-origin page fetch', { ...LOCAL, 'sec-fetch-site': 'same-origin', origin: 'http://localhost:3100' }],
]) {
  rule(`credentials: browser mode answers a local ${why} request`, () => {
    const a = browserCredentialsAnswer(headers(h), config('browser'));
    assert.equal(a.status, 200);
    assert.equal(a.body.mode, 'browser');
    assert.equal(a.body.apiToken, SECRET);
    assert.match(a.headers['Cache-Control'] ?? '', /no-store/);
    assert.equal(a.body.webhookSecret, undefined);
  });
}
rule('credentials: only the WebSocket overrides a profile sets reach the page', () => {
  const cfg = config('browser');
  cfg.profiles = [{ ...cfg.profiles[0], wsClientId: '', wsKey: '', wsHost: '', wsAuthUrl: '', wsPort: 443, wsForceTLS: true, wsEnabled: true }];
  const a = browserCredentialsAnswer(headers(LOCAL), cfg);
  assert.equal(a.status, 200);
  for (const key of ['wsClientId', 'wsKey', 'wsHost', 'wsAuthUrl', 'wsPort', 'wsForceTLS']) {
    assert.ok(!(key in a.body), `${key} sent although the profile does not set it (the SDK discovers it)`);
  }
  assert.equal(a.body.wsEnabled, true);
  const withId = browserCredentialsAnswer(headers(LOCAL), config('browser'));
  assert.equal(withId.body.wsClientId, CLIENT_ID); // an explicit override still reaches the in-page session
});
rule('middleware locality', () => {
  assert.equal(isLocalRequest(headers(LOCAL)), true);
  assert.equal(isLocalRequest(headers({ host: 'tester.example.com' })), false);
  assert.equal(isLocalRequest(headers({ ...LOCAL, 'x-forwarded-host': 'abc.example.com' })), false);
});
rule('the route delegates to the policy', () => {
  const route = readFileSync('src/app/api/browser-credentials/route.ts', 'utf8');
  assert.match(route, /browserCredentialsAnswer\(request\.headers/);
  assert.doesNotMatch(route, /apiToken/);
});

if (problems.length > 0) {
  console.error(`check-no-bypass: ${problems.length} problem(s):\n`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(
  `check-no-bypass: ${FRONTEND.length} frontend, ${SERVER.length} server and ${seen.size} in-page modules clean; ` +
    `${runtimeChecks} browser-mode rules hold.`
);

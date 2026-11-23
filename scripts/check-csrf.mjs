#!/usr/bin/env node
// Self-check of the request gate (src/middleware.ts -> src/lib/request-gate.ts):
// what the tester serves to whom. Runs every case against the real function;
// no server, no network.
//
//   - POST /api/webhooks/deapi (the external webhook receiver) is always served.
//   - Non-local requests (tunnel, LAN) are refused.
//   - CSRF: state-changing requests (anything but GET / HEAD / OPTIONS) made by
//     another site's page are refused: Sec-Fetch-Site cross-site / same-site, or
//     an Origin whose host differs from Host. Local tools without those headers
//     (curl, scripts) pass.
//
//   node scripts/check-csrf.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

register(pathToFileURL('scripts/ts-hooks.mjs').href);
const { gateRequest } = await import(pathToFileURL('src/lib/request-gate.ts').href);

const HOST = 'localhost:3100';
const SAME_ORIGIN = { host: HOST, origin: `http://${HOST}`, 'sec-fetch-site': 'same-origin' };
const WRITES = [
  ['POST', '/api/proxy'],
  ['PUT', '/api/history'],
  ['PATCH', '/api/history'],
  ['DELETE', '/api/history'],
  ['POST', '/api/history'],
  ['POST', '/api/uploads'],
  ['POST', '/api/download'],
  ['PUT', '/api/config'],
  ['POST', '/api/test-connection'],
  ['DELETE', '/api/webhooks'],
];

const problems = [];
let checks = 0;
const expect = (served, method, path, headers, why) => {
  const refusal = gateRequest(method, path, new Headers(headers));
  try {
    if (served) assert.equal(refusal, null, 'refused');
    else assert.equal(refusal?.status, 403, 'served');
    checks += 1;
  } catch {
    problems.push(`${method} ${path} (${why}): expected ${served ? 'served' : '403'}, got ${refusal ? refusal.status : 'served'}`);
  }
};

// ── CSRF: another site's page writing to the tester ──
for (const [method, path] of WRITES) {
  expect(false, method, path, { host: HOST, 'sec-fetch-site': 'cross-site', origin: 'https://evil.example.com' }, 'cross-site');
  expect(false, method, path, { host: HOST, 'sec-fetch-site': 'cross-site' }, 'Sec-Fetch-Site cross-site, no Origin');
  expect(false, method, path, { host: HOST, 'sec-fetch-site': 'same-site', origin: 'http://localhost:3999' }, 'another localhost port (same-site)');
  expect(false, method, path, { host: HOST, 'sec-fetch-site': 'same-site' }, 'Sec-Fetch-Site same-site, no Origin');
  expect(false, method, path, { host: HOST, origin: 'https://evil.example.com' }, 'foreign Origin, no Sec-Fetch-Site');
  expect(false, method, path, { host: HOST, origin: 'http://localhost:3999' }, 'Origin of another localhost port');
  expect(false, method, path, { host: HOST, origin: 'http://127.0.0.1:3100' }, 'Origin host differs from Host');
  expect(false, method, path, { host: HOST, origin: 'null' }, 'opaque Origin (sandboxed frame, file://)');
  // The tester's own page and local tools.
  expect(true, method, path, SAME_ORIGIN, 'same-origin page');
  expect(true, method, path, { host: HOST, origin: `http://${HOST.toUpperCase()}` }, 'same origin, other case');
  expect(true, method, path, { host: HOST }, 'curl / script (no Origin, no Sec-Fetch-Site)');
  expect(true, method, path, { host: HOST, 'sec-fetch-site': 'none' }, 'user-initiated');
  expect(true, method, path, { host: '127.0.0.1:3100', origin: 'http://127.0.0.1:3100', 'sec-fetch-site': 'same-origin' }, '127.0.0.1 same-origin');
  expect(true, method, path, { host: '[::1]:3100', origin: 'http://[::1]:3100', 'sec-fetch-site': 'same-origin' }, '[::1] same-origin');
}

// Safe methods are not CSRF targets (cross-site pages cannot read the answers);
// /api/browser-credentials refuses cross-site GETs itself (check-no-bypass).
for (const method of ['GET', 'HEAD', 'OPTIONS']) {
  expect(true, method, '/api/history', { host: HOST, 'sec-fetch-site': 'cross-site', origin: 'https://evil.example.com' }, 'safe method');
}

// ── The external webhook receiver ──
expect(true, 'POST', '/api/webhooks/deapi', { host: 'abc.example.com' }, 'delivery through a tunnel');
expect(true, 'POST', '/api/webhooks/deapi', { host: HOST }, 'local delivery');
expect(true, 'POST', '/api/webhooks/deapi', { host: HOST, 'sec-fetch-site': 'cross-site', origin: 'https://evil.example.com' }, 'exempt: signature-verified');
expect(false, 'GET', '/api/webhooks/deapi', { host: 'abc.example.com' }, 'only POST is public');
expect(false, 'POST', '/api/webhooks', { host: 'abc.example.com' }, 'only the receiver is public');
expect(false, 'POST', '/api/webhooks/deapi/x', { host: 'abc.example.com' }, 'exact path only');

// ── Non-local requests ──
for (const [method, path] of [['GET', '/'], ['GET', '/api/config'], ['POST', '/api/proxy'], ['GET', '/api/browser-credentials']]) {
  expect(false, method, path, { host: 'tester.example.com' }, 'non-local Host');
  expect(false, method, path, { host: '198.51.100.20:3100' }, 'LAN address');
  expect(false, method, path, { host: HOST, 'x-forwarded-host': 'abc.example.com' }, 'tunnel X-Forwarded-Host');
  expect(false, method, path, { host: HOST, 'cf-connecting-ip': '203.0.113.7' }, 'Cloudflare tunnel');
}
expect(true, 'GET', '/', { host: HOST }, 'local page');

// ── Peer addresses (defence in depth behind the 127.0.0.1 bind) ──
// Next sets X-Forwarded-For to the socket's peer when the client sent none, so
// a LAN client forging `Host: localhost` arrives with its own address there.
delete process.env.DEAPI_TESTER_IN_DOCKER;
for (const [method, path] of [['GET', '/'], ['GET', '/api/browser-credentials'], ['POST', '/api/proxy']]) {
  for (const [why, h] of [
    ['LAN peer, forged Host (as Next injects it)', { 'x-forwarded-for': '198.51.100.20' }],
    ['one non-loopback hop in X-Forwarded-For', { 'x-forwarded-for': '127.0.0.1, 198.51.100.20' }],
    ['X-Real-IP', { 'x-real-ip': '198.51.100.20' }],
    ['True-Client-IP', { 'true-client-ip': '203.0.113.7' }],
    ['Forwarded for=', { forwarded: 'for=198.51.100.20;proto=http' }],
    ['Forwarded for= (IPv6)', { forwarded: 'for="[2001:db8::1]:4711"' }],
    ['Forwarded obfuscated', { forwarded: 'for=_hidden' }],
    ['IPv4-mapped non-loopback', { 'x-forwarded-for': '::ffff:198.51.100.20' }],
  ]) {
    expect(false, method, path, { host: HOST, ...h }, why);
  }
  for (const [why, h] of [
    ['127.0.0.1 (as Next injects it)', { 'x-forwarded-for': '127.0.0.1' }],
    ['::1', { 'x-forwarded-for': '::1' }],
    ['IPv4-mapped loopback', { 'x-forwarded-for': '::ffff:127.0.0.1' }],
    ['loopback with port', { 'x-forwarded-for': '127.0.0.1:52344' }],
    ['Forwarded for="[::1]:port"', { forwarded: 'for="[::1]:4711";proto=http' }],
    ['loopback chain', { 'x-forwarded-for': '127.0.0.1, ::1', 'x-real-ip': '127.0.0.1' }],
  ]) {
    expect(true, method, path, { host: HOST, ...h }, why);
  }
}
// The webhook receiver stays public whatever the peer.
expect(true, 'POST', '/api/webhooks/deapi', { host: 'abc.example.com', 'x-forwarded-for': '198.51.100.20' }, 'webhook from anywhere');
// Docker: the image sets DEAPI_TESTER_IN_DOCKER=1 (requests come from the bridge
// gateway, here 192.0.2.1; the host publishes on 127.0.0.1 only). Host checks still apply.
process.env.DEAPI_TESTER_IN_DOCKER = '1';
expect(true, 'GET', '/', { host: 'localhost:1337', 'x-forwarded-for': '192.0.2.1' }, 'Docker bridge peer');
expect(false, 'GET', '/', { host: 'tester.example.com', 'x-forwarded-for': '192.0.2.1' }, 'Docker: non-local Host still refused');
delete process.env.DEAPI_TESTER_IN_DOCKER;
expect(false, 'GET', '/', { host: 'localhost:1337', 'x-forwarded-for': '192.0.2.1' }, 'bridge peer outside Docker');

// ── package.json binds the server to loopback ──
try {
  const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts ?? {};
  for (const name of ['dev', 'start']) assert.match(scripts[name] ?? '', /\s-H\s+127\.0\.0\.1(\s|$)/, `${name} must bind 127.0.0.1`);
  checks += 1;
} catch (err) {
  problems.push(`package.json: ${err.message} (Next listens on every interface by default)`);
}

// ── The middleware is the gate ──
try {
  const middleware = readFileSync('src/middleware.ts', 'utf8');
  assert.match(middleware, /gateRequest\(request\.method, request\.nextUrl\.pathname, request\.headers\)/);
  assert.match(middleware, /matcher:\s*'\/:path\*'/);
  checks += 1;
} catch {
  problems.push('src/middleware.ts must delegate every request to gateRequest() (matcher /:path*)');
}

if (problems.length > 0) {
  console.error(`check-csrf: ${problems.length} problem(s):\n`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`check-csrf: ${checks} checks passed.`);

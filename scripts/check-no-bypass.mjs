#!/usr/bin/env node
// Self-check: nothing reaches deAPI or its storage except through the SDK.
//
// Frontend (src/components, src/hooks, src/app/page.tsx, src/app/layout.tsx):
// every request target — fetch(), EventSource, WebSocket, XMLHttpRequest,
// sendBeacon, window.open, and src= / href= of media and links — must be a
// tester route (`/api/...`), a result routed through `resultMediaUrl()`
// (-> /api/result), an in-page data:/blob: URL, or carry an explicit
// `no-bypass: allow <reason>` comment on its line.
//
// Server (src/app/api, src/lib, src/middleware.ts): no bare fetch() / http(s)
// requests / WebSocket except in the SDK bridge (src/lib/deapi-sdk.ts and
// src/lib/sdk-traffic.ts), where the SDK's injected (recording) fetch lives.
//
//   node scripts/check-no-bypass.mjs
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const ALLOW = /no-bypass:\s*allow\b/;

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
    /^resultMediaUrl\(/.test(e) // -> /api/result (SDK downloadStream)
  );
}

// ── Frontend ──
const FRONTEND = ['src/components', 'src/hooks', 'src/app/page.tsx', 'src/app/layout.tsx'].flatMap(files).filter(isCode);
const CALLS = [
  [/\bfetch\(\s*([^,)]*)/g, 'fetch()'],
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
        const target = what === 'src/href literal' ? `"${m[1]}"` : m[1];
        if (!safeTarget(target)) report(file, i + 1, line, `${what} target is not /api/... or resultMediaUrl(): ${target.trim()}`);
      }
    }
  });
}

// ── Server ──
const SERVER = ['src/app/api', 'src/lib', 'src/middleware.ts'].flatMap(files).filter(isCode);
const SDK_BRIDGE = new Set([path.join('src', 'lib', 'deapi-sdk.ts'), path.join('src', 'lib', 'sdk-traffic.ts')]);
const SERVER_CALLS = [
  [/(^|[^.\w])fetch\(/, 'bare fetch()'],
  [/from\s+['"](node:)?https?['"]|require\(\s*['"](node:)?https?['"]\s*\)/, 'node http(s) module'],
  [/from\s+['"]undici['"]/, 'undici'],
  [/new\s+WebSocket\(/, 'WebSocket'],
];
for (const file of SERVER) {
  if (SDK_BRIDGE.has(path.normalize(file))) continue;
  readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
    if (ALLOW.test(line) || /^\s*(\/\/|\*)/.test(line)) return;
    for (const [re, what] of SERVER_CALLS) {
      if (re.test(line)) report(file, i + 1, line, `${what} outside the SDK bridge (src/lib/deapi-sdk.ts, sdk-traffic.ts)`);
    }
  });
}

if (problems.length > 0) {
  console.error(`check-no-bypass: ${problems.length} problem(s):\n`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`check-no-bypass: ${FRONTEND.length} frontend and ${SERVER.length} server files clean.`);

#!/usr/bin/env node
// Self-check of the sdk transport: every endpoint in src/lib/endpoint-registry.ts
// must be mapped to a typed SDK method in src/lib/sdk-dispatch.ts (with a price
// method when it has a price path) or be listed there as raw, and every mapped
// method must exist on DeapiClient. No network access (the client is never used
// to send anything).
//
//   node scripts/check-sdk-dispatch.mjs
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

register(pathToFileURL('scripts/ts-hooks.mjs').href);

const { ENDPOINTS } = await import(pathToFileURL('src/lib/endpoint-registry.ts').href);
const { SDK_DISPATCH, RAW_ENDPOINTS, checkDispatchCoverage } = await import(
  pathToFileURL('src/lib/sdk-dispatch.ts').href
);
const { DeapiClient } = await import('@deapi/sdk');

const client = new DeapiClient({ apiKey: 'not-a-real-key', baseUrl: 'https://example.com' });
const problems = checkDispatchCoverage(ENDPOINTS, client);

for (const endpoint of ENDPOINTS) {
  const b = SDK_DISPATCH[endpoint.id];
  const line = b
    ? `${b.submit.method}${b.price ? ` | price: ${b.price.method}` : ''}`
    : `raw HTTP: ${RAW_ENDPOINTS[endpoint.id] ?? '(unmapped)'}`;
  console.log(`${endpoint.id.padEnd(20)} ${line}`);
}

if (problems.length > 0) {
  console.error(`\nsdk-dispatch: ${problems.length} problem(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`\nsdk-dispatch: all ${ENDPOINTS.length} registry endpoints covered.`);

#!/usr/bin/env node
// Self-check: DEAPI_API_TOKEN / DEAPI_API_URL override the active profile in
// memory and are never written to data/config.json, whatever is saved (a
// profile switch, an edit, a copy of the active profile). Runs lib/config.ts
// in a temporary directory with placeholder values: no real config is read.
//
//   node scripts/check-config.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

register(pathToFileURL('scripts/ts-hooks.mjs').href);
const configModule = pathToFileURL(path.resolve('src/lib/config.ts')).href;

const ENV_TOKEN = 'env-placeholder-token-0123456789'; // leak-check: allow secret-assignment (placeholder)
const ENV_URL = 'https://env.example.com/api/v2';
const FILE = {
  activeProfileId: 'a',
  profiles: [
    { id: 'a', name: 'A', apiUrl: 'https://a.example.com/api/v2', apiToken: 'file-token-a' },
    { id: 'b', name: 'B', apiUrl: 'https://b.example.com/api/v2', apiToken: 'file-token-b' },
  ],
  outputDir: './output',
  pollingIntervalMs: 2000,
  maxPollingAttempts: 120,
};

const dir = mkdtempSync(path.join(tmpdir(), 'deapi-tester-config-'));
mkdirSync(path.join(dir, 'data'));
const configPath = path.join(dir, 'data', 'config.json');
writeFileSync(configPath, JSON.stringify(FILE, null, 2));

const cwd = process.cwd();
process.env.DEAPI_API_TOKEN = ENV_TOKEN;
process.env.DEAPI_API_URL = ENV_URL;
process.chdir(dir); // lib/config.ts resolves data/config.json from the cwd

let checks = 0;
const check = (name, fn) => {
  fn();
  checks += 1;
  console.log(`ok  ${name}`);
};
const stored = () => JSON.parse(readFileSync(configPath, 'utf-8'));
const storedProfile = (id) => stored().profiles.find((p) => p.id === id);
const assertNoEnvInFile = () => {
  const text = readFileSync(configPath, 'utf-8');
  assert.ok(!text.includes(ENV_TOKEN), 'the environment token was written to the file');
  assert.ok(!text.includes(ENV_URL), 'the environment URL was written to the file');
};

try {
  const config = await import(configModule);

  check('the environment overrides the active profile in memory', () => {
    const active = config.loadConfig();
    assert.equal(active.apiToken, ENV_TOKEN);
    assert.equal(active.apiUrl, ENV_URL);
  });

  check('a profile switch saves the previously active profile as stored', () => {
    config.setActiveProfile('b');
    assertNoEnvInFile();
    assert.equal(storedProfile('a').apiToken, 'file-token-a');
    assert.equal(storedProfile('a').apiUrl, 'https://a.example.com/api/v2');
    assert.equal(stored().activeProfileId, 'b');
  });

  check('an edit of the active profile keeps its stored token', () => {
    config.updateProfile('b', { name: 'B2' });
    assertNoEnvInFile();
    assert.equal(storedProfile('b').name, 'B2');
    assert.equal(storedProfile('b').apiToken, 'file-token-b');
  });

  check('a copy of the active profile is made from the stored profile', () => {
    const copy = config.duplicateProfile('b');
    assertNoEnvInFile();
    assert.equal(copy.apiToken, 'file-token-b');
    assert.equal(storedProfile(copy.id).apiToken, 'file-token-b');
    assert.equal(storedProfile(copy.id).apiUrl, 'https://b.example.com/api/v2');
  });

  check('a token entered in Settings is saved', () => {
    config.updateProfile('a', { apiToken: 'new-file-token-a' });
    assertNoEnvInFile();
    assert.equal(storedProfile('a').apiToken, 'new-file-token-a');
  });

  check('without environment values the config is written unchanged', () => {
    const full = config.loadFullConfig();
    assert.equal(config.withoutEnvOverrides(full, [], {}), full);
  });
} finally {
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\ncheck-config: ${checks} checks passed.`);

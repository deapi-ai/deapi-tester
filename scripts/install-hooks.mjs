#!/usr/bin/env node
// Installs the local git hooks that run the leak check (pre-commit: staged files, commit-msg: message).
import { chmodSync, writeFileSync } from 'node:fs';

const hooks = {
  'pre-commit': '#!/bin/sh\nnode scripts/leak-check.mjs\n',
  'commit-msg': '#!/bin/sh\nnode scripts/leak-check.mjs --msg "$1"\n',
};
for (const [name, body] of Object.entries(hooks)) {
  const path = `.git/hooks/${name}`;
  writeFileSync(path, body);
  chmodSync(path, 0o755);
  console.log(`installed ${path}`);
}

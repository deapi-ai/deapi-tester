// Node module hooks that let a plain `node` script import the app's TypeScript
// sources (used by scripts/check-sdk-dispatch.mjs). Resolves the `@/` alias and
// extensionless imports, and transpiles .ts/.tsx with the project's TypeScript.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const SRC = path.join(ROOT, 'src');
const ts = createRequire(path.join(ROOT, 'package.json'))('typescript');

function withExtension(target) {
  if (existsSync(target) && /\.[cm]?[jt]sx?$/.test(target)) return target;
  for (const ext of ['.ts', '.tsx', '/index.ts']) {
    if (existsSync(target + ext)) return target + ext;
  }
  return undefined;
}

export async function resolve(specifier, context, nextResolve) {
  let target;
  if (specifier.startsWith('@/')) {
    target = path.join(SRC, specifier.slice(2));
  } else if (/^\.{1,2}\//.test(specifier) && context.parentURL?.startsWith('file:')) {
    target = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
  }
  const file = target && withExtension(target);
  return file ? nextResolve(pathToFileURL(file).href, context) : nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (!/\.tsx?$/.test(url)) return nextLoad(url, context);
  const fileName = fileURLToPath(url);
  const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  return { format: 'module', source: outputText, shortCircuit: true };
}

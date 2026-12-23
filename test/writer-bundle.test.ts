// scripts/build-writer.mjs, up to the point where pkg packs its result: what
// the packed writer cannot do must not be in there. A program made by pkg cannot
// run import() of a package. Maskrom Studio, whose writer began as this one, had
// one from 0.2.0 to 0.3.1: a whole kind of job stopped with "Cannot find package
// 'drivelist'" for everybody, while npm start and every test were fine. Node's
// own modules (import('node:fs')) do work. No pkg needed; takes a second.
//   npx vitest run test/writer-bundle.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '..');
let dir = '';
let code = '';

/** Every import() left in a bundle, with the code around it. Comments and text are not looked at. */
export function dynamicImports(js: string): string[] {
  const plain = js.replace(/\/\*[\s\S]*?\*\/|(["'`])(?:\\.|(?!\1)[^\\\n])*\1|(^|[\s;{}])\/\/[^\n]*/g, (m, q, before) => (q ? m : (before ?? '')));
  return [...plain.matchAll(/(?<![\w$.])import\s*\([^\n]{0,60}/g)].map((m) => m[0]).filter((c) => !/^import\s*\(\s*["']node:/.test(c));
}

// The macOS writer is a C program: this script takes another way there.
describe.skipIf(process.platform !== 'linux')('the writer before pkg packs it', () => {
  beforeAll(() => {
    // In a folder of its own: the script empties build-res/writer. A stand-in for npx, so nothing is packed.
    dir = mkdtempSync(join(tmpdir(), 'writer-bundle-'));
    for (const n of ['src', 'node_modules', 'packaging']) symlinkSync(join(root, n), join(dir, n));
    for (const n of ['scripts', 'package.json', 'tsconfig.json']) cpSync(join(root, n), join(dir, n), { recursive: true });
    writeFileSync(join(dir, 'npx'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(dir, 'npx'), 0o755);
    const r = spawnSync(process.execPath, ['scripts/build-writer.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    if (r.status !== 0) throw new Error(`scripts/build-writer.mjs failed: ${r.stderr}`);
    code = readFileSync(join(dir, 'build', 'writer', 'writer.js'), 'utf8');
  }, 60000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('has no import() of a package: pkg cannot run one ("Cannot find package ...")', () => {
    expect(dynamicImports('import("node:fs")')).toEqual([]);
    expect(dynamicImports('a = import("x"); b = "import(y)"; // import(z)')).toEqual(['import("x"); b = "import(y)"; ']);
    expect(dynamicImports(code)).toEqual([]);
  });
});

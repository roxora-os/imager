// The Homebrew casks scripts/bump-cask.mjs writes, checked without Homebrew.
// brew's own "style" and "audit" run in CI on a Mac only, where a runner can
// take an hour to come. This says in milliseconds what has gone wrong before:
// an array brew style does not take, and a packaged cask left behind.
//   npx vitest run test/casks.test.ts
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nightlyCask, taggedCask } from '../scripts/bump-cask.mjs';

const root = join(__dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const sha = { arm: 'a'.repeat(64), intel: 'b'.repeat(64) };
const casks: Record<string, string> = { 'roxora-imager@nightly': nightlyCask(), 'roxora-imager': taggedCask('v1.2.3', sha)!.text };

describe.each(Object.entries(casks))('the cask %s', (name, text) => {
  it('is named as its file, and conflicts with the other', () => {
    expect(text.startsWith(`cask "${name}" do\n`)).toBe(true);
    expect(text).toContain(`  conflicts_with cask: "${Object.keys(casks).find((c) => c !== name)}"\n`);
  });
  it('has no array of several elements on one line, and the others sorted, as brew style asks', () => {
    // sha256 and arch are not arrays; the arguments of xattr are, and brew takes those.
    expect(text.split('\n').filter((l) => /^ *(conflicts_with|zap)\b.*\[.*,.*\]/.test(l))).toEqual([]);
    const zap = /zap trash: \[\n([\s\S]*?)\n *\]/.exec(text)![1].split('\n').map((l) => l.trim());
    expect(zap).toEqual([...zap].sort());
  });
  it('installs and removes the app under the name and ID package.json gives', () => {
    expect(text).toContain(`app "${pkg.build.productName}.app"`);
    expect(text).toContain(`~/Library/Preferences/${pkg.build.appId}.plist`);
  });
  it('takes a file the release has', () => {
    const url = /^ *url "([^"]+)"/m.exec(text)![1].replaceAll('#{version}', '1.2.3').replaceAll('#{arch}', 'arm64');
    expect(url).toBe(`https://github.com/roxora-os/imager/releases/download/${name.endsWith('nightly') ? 'ci/roxora-imager-macos-arm64.dmg' : 'v1.2.3/roxora-imager-1.2.3-macos-arm64.dmg'}`);
  });
});

describe('releases and casks', () => {
  it('a pre-release has no cask', () => expect(taggedCask('v1.2.3-beta.1', sha)).toBeNull());
  it('packaging/homebrew holds what the script writes now (node scripts/bump-cask.mjs ci packaging/homebrew)', () => {
    const dir = join(root, 'packaging', 'homebrew');
    for (const f of readdirSync(dir).filter((n) => n.endsWith('@nightly.rb'))) {
      expect(readFileSync(join(dir, f), 'utf8'), f).toBe(casks[f.replace(/\.rb$/, '')]);
    }
  });
});

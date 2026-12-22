// The way to a board through Rockchip's Rockusb driver is written in
// gahingwoo/maskrom-studio and shared with this app. src/rockusb/shared.json
// names the files, the commit they were taken from and the few import lines
// that differ here. This compares every file with that commit; a change is
// made there first and then taken over.
//   node scripts/check-shared.mjs                   compare
//   node scripts/check-shared.mjs --update COMMIT   take the files from another commit
import { readFileSync, writeFileSync } from 'node:fs';

const MANIFEST = 'src/rockusb/shared.json';
const text = readFileSync(MANIFEST, 'utf8');
const { repository, commit: pinned, files } = JSON.parse(text);
const update = process.argv[2] === '--update' ? process.argv[3] : null;
if (process.argv[2] && !/^[0-9a-f]{40}$/.test(update ?? '')) { console.log('--update takes a whole commit ID'); process.exit(2); }
const commit = update ?? pinned;

async function fetchFile(path) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(`https://raw.githubusercontent.com/${repository}/${commit}/${path}`);
      if (r.ok) return await r.text();
      throw new Error(`HTTP ${r.status}`);
    } catch (e) {
      if (i === 4) throw new Error(`${path} at ${commit}: ${e.message}`);
      await new Promise((r) => setTimeout(r, i * 2000));
    }
  }
}

let wrong = 0;
for (const [path, replaced] of Object.entries(files)) {
  let want = await fetchFile(path);
  for (const [from, to] of replaced) {
    if (want.split(from).length !== 2) { console.log(`FAIL: ${path}: "${from}" is not there exactly once`); wrong++; }
    want = want.replace(from, () => to);
  }
  want = `// Shared with ${repository}, from commit ${commit}, ${path}; compared by scripts/check-shared.mjs.\n${want}`;
  if (update) { writeFileSync(path, want); console.log(`written: ${path}`); continue; }
  const same = readFileSync(path, 'utf8') === want;
  console.log(`${same ? 'PASS' : 'FAIL'}: ${path}`);
  if (!same) wrong++;
}
if (update && !wrong) writeFileSync(MANIFEST, text.replace(pinned, commit));
console.log(wrong ? `${wrong} file(s) differ from ${repository} at ${commit}` : `${Object.keys(files).length} files as in ${repository} at ${commit}`);
process.exit(wrong ? 1 : 0);

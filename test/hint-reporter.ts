// After the results: how to run only the test that failed, and which tests
// were left out because this computer lacks something they need. Without the
// second list a missing mkfs.vfat or WASM build looks like a clean run.
import type { Reporter, TestCase, TestModule } from 'vitest/node';

const quoted = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
/** -t takes a regular expression, matched against the describe names and the test name with spaces between. */
const pattern = (t: TestCase) => t.fullName.replaceAll(' > ', ' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function hints(modules: Array<{ file: string; failed: string[]; skipped: number }>): string[] {
  const out: string[] = [];
  const bad = modules.filter((m) => m.failed.length);
  if (bad.length) {
    out.push('', 'To run only what failed:');
    for (const m of bad) {
      if (m.failed.length > 3) out.push(`  npx vitest run ${m.file}`);
      else for (const p of m.failed) out.push(`  npx vitest run ${m.file} -t ${quoted(p)}`);
    }
  }
  const left = modules.filter((m) => m.skipped);
  if (left.length) {
    out.push('', 'Left out here (each file says at its top or at skipIf what it needs, such as mkfs.vfat, sgdisk, pwsh or vendor/rkdeveloptool-wasm):');
    for (const m of left) out.push(`  ${m.file}: ${m.skipped}`);
  }
  return out;
}

export default class HintReporter implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]): void {
    const list = modules.map((m) => {
      const tests = [...m.children.allTests()];
      return {
        file: m.relativeModuleId,
        failed: tests.filter((t) => t.result().state === 'failed').map(pattern),
        skipped: tests.filter((t) => t.result().state === 'skipped').length,
      };
    });
    const out = hints(list);
    if (out.length) console.log(out.join('\n'));
  }
}

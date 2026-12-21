// Builds the guard as plain JavaScript, the form projects run.
//
// Node can run the TypeScript sources directly, but type-stripping about twenty modules
// on every hook call costs about 70 ms. The build emits the same code as .js with tsc
// (pinned in package.json), so the same tsc version always gives the same bytes; the
// "installed guard equals a fresh build" check relies on that.
//
// Layout of outDir:
//   guard.sh        the fail-closed wrapper (it runs guard/main.js when present)
//   guard/**.js     the compiled guard
//   package.json    { "type": "module" }, so the project's own package.json cannot
//                   turn the .js files into CommonJS
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const HOOKS = join(ROOT, 'core', 'hooks');
const TSC = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

export function buildGuard(outDir: string): void {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  execFileSync(process.execPath, [TSC, '-p', join(HOOKS, 'tsconfig.build.json'), '--outDir', join(outDir, 'guard')], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  copyFileSync(join(HOOKS, 'guard.sh'), join(outDir, 'guard.sh'));
  chmodSync(join(outDir, 'guard.sh'), 0o755);
  writeFileSync(join(outDir, 'package.json'), '{ "type": "module" }\n');
}

if (import.meta.main) {
  const out = process.argv[2];
  if (out === undefined) {
    process.stderr.write('usage: node scripts/guard-build.ts <outDir>\n');
    process.exit(1);
  }
  buildGuard(out);
}

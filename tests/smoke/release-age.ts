// Does pnpm apply minimumReleaseAge to a lockfile that was changed by hand? (plan 0003, step 2b-2.8)
//
// In a temporary folder with its own home and store, pnpm writes a lockfile for a version that is
// old enough. Then only the version and its integrity are changed by hand to one that is too new,
// and a frozen install runs. The old version is installed first, as a control: if that fails, the
// result says nothing. The folder is deleted at the end.
//
//   node tests/smoke/release-age.ts          caniuse-lite from registry.npmjs.org (Manuel, in his own terminal)
//   node tests/smoke/release-age.ts --fake   a made-up package from a registry on this machine, no network
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DAY = 86_400_000;
const AGE_DAYS = 30;
const PINNED = (JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8')) as { packageManager: string }).packageManager;

interface Release { version: string; integrity: string; time: string }
interface Source { name: string; registry: string; old: Release; young: Release; close(): void }

const root = mkdtempSync(join(tmpdir(), 'release-age-'));

async function fake(): Promise<Source> {
  const name = 'agency-smoke-fake';
  const make = (version: string, ageDays: number): Release & { tarball: Buffer } => {
    const dir = join(root, version);
    mkdirSync(join(dir, 'package'), { recursive: true });
    writeFileSync(join(dir, 'package', 'package.json'), JSON.stringify({ name, version }));
    execFileSync('tar', ['-czf', join(dir, 'p.tgz'), '-C', dir, 'package']);
    const tarball = readFileSync(join(dir, 'p.tgz'));
    return { version, tarball, integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`, time: new Date(Date.now() - ageDays * DAY).toISOString() };
  };
  const releases = [make('1.0.0', 400), make('1.0.1', 0.1)] as const;
  const server = createServer((req, res) => {
    const at = `http://${req.headers.host ?? ''}`;
    const hit = releases.find((r) => req.url === `/${name}/-/${name}-${r.version}.tgz`);
    if (hit !== undefined) res.end(hit.tarball);
    else if (req.url === `/${name}`) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        name, 'dist-tags': { latest: '1.0.1' }, modified: releases[1].time,
        versions: Object.fromEntries(releases.map((r) => [r.version, { name, version: r.version, dist: { integrity: r.integrity, tarball: `${at}/${name}/-/${name}-${r.version}.tgz` } }])),
        time: { created: releases[0].time, modified: releases[1].time, ...Object.fromEntries(releases.map((r) => [r.version, r.time])) },
      }));
    } else res.writeHead(404).end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the fake registry has no port');
  return { name, registry: `http://127.0.0.1:${String(address.port)}/`, old: releases[0], young: releases[1], close: () => server.close() };
}

async function real(): Promise<Source> {
  const name = 'caniuse-lite'; // a new version every few days, no dependencies and no scripts
  const registry = 'https://registry.npmjs.org/';
  const doc = (await (await fetch(registry + name)).json()) as { time: Record<string, string>; versions: Record<string, { dist: { integrity: string } } | undefined> };
  const all = Object.entries(doc.time)
    .flatMap(([version, time]) => (doc.versions[version] === undefined ? [] : [{ version, time, integrity: doc.versions[version].dist.integrity }]))
    .sort((a, b) => b.time.localeCompare(a.time));
  const young = all[0];
  const old = all.find((r) => Date.now() - Date.parse(r.time) > 2 * AGE_DAYS * DAY);
  if (young === undefined || old === undefined || Date.now() - Date.parse(young.time) > AGE_DAYS * DAY) throw new Error(`no fitting versions of ${name}`);
  return { name, registry, old, young, close: () => undefined };
}

function pnpm(dir: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  const env = { PATH: process.env.PATH, HOME: join(root, 'home'), XDG_RUNTIME_DIR: join(root, 'run'), LANG: 'C.UTF-8', CI: 'true', HTTPS_PROXY: process.env.HTTPS_PROXY, NO_PROXY: '127.0.0.1' };
  return new Promise((resolve) => {
    execFile('pnpm', args, { cwd: dir, env, timeout: 60_000 }, (e, stdout, stderr) => resolve({ ok: e === null, out: `${stdout}\n${stderr}`.trim() }));
  });
}

async function run(): Promise<number> {
  const s = await (process.argv.includes('--fake') ? fake() : real());
  try {
    for (const d of ['home', 'run']) mkdirSync(join(root, d), { mode: 0o700 });
    console.log(`${s.name}: old ${s.old.version} (${s.old.time}), new ${s.young.version} (${s.young.time})\n`);
    for (const [label, age] of [[`minimumReleaseAge of ${String(AGE_DAYS)} days`, `minimumReleaseAge: ${String(AGE_DAYS * 24 * 60)}\n`], ['pnpm\'s own default of 1 day (the made-up version is younger, the real one may not be)', '']] as const) {
      const dir = join(root, age === '' ? 'default' : 'set');
      const lock = join(dir, 'pnpm-lock.yaml');
      const manifest = (v: string): string => `${JSON.stringify({ name: 'release-age', private: true, packageManager: PINNED, dependencies: { [s.name]: v } })}\n`;
      mkdirSync(dir);
      writeFileSync(join(dir, 'package.json'), manifest(s.old.version));
      writeFileSync(join(dir, 'pnpm-workspace.yaml'), `packages: []\nregistry: ${s.registry}\nstoreDir: ${join(root, 'store')}\ncacheDir: ${join(root, 'cache')}\n${age}`);
      const made = await pnpm(dir, ['install', '--lockfile-only']);
      const control = await pnpm(dir, ['install', '--frozen-lockfile']);
      const installed = join(dir, 'node_modules', s.name, 'package.json');
      if (!made.ok || !control.ok || !existsSync(installed)) {
        console.log(`${label}: NO RESULT, the old version does not install either\n${made.out}\n${control.out}`);
        return 1;
      }
      rmSync(join(dir, 'node_modules'), { recursive: true });
      const text = readFileSync(lock, 'utf8');
      if (!text.includes(s.old.integrity)) throw new Error('the lockfile does not have the integrity of the old version');
      writeFileSync(lock, text.replaceAll(s.old.version, s.young.version).replaceAll(s.old.integrity, s.young.integrity));
      writeFileSync(join(dir, 'package.json'), manifest(s.young.version));
      const r = await pnpm(dir, ['install', '--frozen-lockfile']);
      const got = existsSync(installed) ? (JSON.parse(readFileSync(installed, 'utf8')) as { version: string }).version : 'nothing';
      console.log(`${label}: the control installs. With the lockfile changed by hand pnpm ${r.ok ? 'INSTALLS' : 'REFUSES'} (installed: ${got})`);
      if (!r.ok) console.log(r.out.split('\n').map((l) => `  ${l}`).join('\n'));
    }
    return 0;
  } finally {
    s.close();
  }
}

try {
  process.exitCode = await run();
} finally {
  rmSync(root, { recursive: true, force: true });
}

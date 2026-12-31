// .github: what runs in CI and with which permissions, and who must review (R7, ADR-0003). `verify`
// is the check that main requires, so a step that is gone, skipped or allowed to fail matters.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { parse } from 'yaml';
import { BASELINE, isRecord, noProblems, readText, rejects, ROOT, same, without, type Json } from './lib/common.ts';

const DIR = join('.github', 'workflows');
const EVENTS = ['pull_request', 'schedule', 'workflow_dispatch'];
const BRANCHES = ['main', 'integration/**'];

/** The commands of `verify`, each one a step of its own, exactly as written here. */
const VERIFY = [
  'pnpm install --frozen-lockfile',
  'test -z "$(git status --porcelain)" || { git status --porcelain; exit 1; }',
  'pnpm lint',
  'pnpm typecheck',
  'pnpm --filter sandbox db:migrate',
  'pnpm test',
  'pnpm test:guard',
  'pnpm test:policy',
  'pnpm --filter sandbox build',
];
const MUTATION_PATHS = ['core/hooks/**', 'tests/guard/**', 'scripts/guard-build.ts', '.github/workflows/guard-mutation.yml'];

type Workflows = Record<string, Json>;

const obj = (v: unknown): Json => (isRecord(v) ? v : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : []);
const texts = (v: unknown): string[] => list(v).map(String);

function load(): Workflows {
  return Object.fromEntries(readdirSync(join(ROOT, DIR)).sort().map((f) => {
    const w = parse(readText(join(DIR, f))) as unknown;
    if (!isRecord(w)) throw new Error(`${f} is not a workflow`);
    return [f, w];
  }));
}

/** The events of a workflow, in any of the three forms that GitHub reads. */
function events(w: Json): string[] {
  if (typeof w.on === 'string') return [w.on];
  return Array.isArray(w.on) ? texts(w.on) : Object.keys(obj(w.on));
}

const jobs = (w: Json): [string, Json][] => Object.entries(obj(w.jobs)).map(([name, j]) => [name, obj(j)]);
const steps = (j: Json): Json[] => list(j.steps).map(obj);

/** Every text in a value, with the path that leads to it. */
function strings(v: unknown, path = ''): [string, string][] {
  if (typeof v === 'string') return [[path, v]];
  if (Array.isArray(v)) return v.flatMap((x, i) => strings(x, `${path}[${String(i)}]`));
  return isRecord(v) ? Object.entries(v).flatMap(([k, x]) => strings(x, path === '' ? k : `${path}.${k}`)) : [];
}

function triggers(all: Workflows): string[] {
  return Object.entries(all).flatMap(([f, w]) => [
    ...(events(w).length === 0 ? [`${f} has no trigger that the test can read`] : []),
    ...without(events(w), EVENTS).map((e) => `${f} runs on ${e}, which is not in the baseline`),
  ]);
}

function permissions(all: Workflows): string[] {
  return Object.entries(all).flatMap(([f, w]) => [
    ...(same(w.permissions, { contents: 'read' }) ? [] : [`${f}: permissions must be contents: read (now: ${JSON.stringify(w.permissions)})`]),
    ...jobs(w).filter(([, j]) => j.permissions !== undefined && !same(j.permissions, { contents: 'read' }) && !same(j.permissions, {}))
      .map(([name, j]) => `${f}: the job ${name} asks for ${JSON.stringify(j.permissions)}`),
    ...strings(w).filter(([, s]) => /\bsecrets\b|\bgithub\.token\b/.test(s) && s.includes('${{')).map(([path]) => `${f}: ${path} uses a secret or the token`),
  ]);
}

function pinned(all: Workflows): string[] {
  return Object.entries(all).flatMap(([f, w]) => jobs(w).flatMap(([name, j]) => {
    const images = [j.container, ...Object.values(obj(j.services))].filter((x) => x !== undefined).map((x) => (typeof x === 'string' ? x : String(obj(x).image)));
    return [
      ...(j.uses === undefined ? [] : [`${f}: the job ${name} calls another workflow, ${JSON.stringify(j.uses)}`]),
      ...steps(j).filter((s) => s.uses !== undefined && !/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(String(s.uses))).map((s) => `${f}: ${String(s.uses)} is not pinned to a commit`),
      ...images.filter((i) => !/@sha256:[0-9a-f]{64}$/.test(i)).map((i) => `${f}: the image ${i} is not pinned to a digest`),
    ];
  }));
}

/** A text from a pull request inside `run` is a command that its author chose. */
function commands(all: Workflows): string[] {
  return Object.entries(all).flatMap(([f, w]) => [
    ...jobs(w).flatMap(([, j]) => steps(j)).filter((s) => String(s.run ?? '').includes('${{')).map((s) => `${f}: the step ${String(s.name)} puts an expression in its command; pass it through env`),
    ...jobs(w).flatMap(([, j]) => steps(j)).filter((s) => /^actions\/checkout@/.test(String(s.uses)) && obj(s.with)['persist-credentials'] !== false)
      .map(() => `${f}: checkout must have persist-credentials: false`),
  ]);
}

function onPullRequests(f: string, w: Json, allowed: readonly string[]): string[] {
  const pr = obj(obj(w.on).pull_request);
  return [
    ...without(BRANCHES, texts(pr.branches)).map((b) => `${f} does not run on pull requests into ${b}`),
    ...texts(pr.branches).filter((b) => b.startsWith('!')).map((b) => `${f} leaves out ${b}`),
    ...without(Object.keys(pr), ['branches', ...allowed]).map((k) => `${f}: on.pull_request.${k} can keep it from running`),
  ];
}

function verify(all: Workflows): string[] {
  const w = all['ci.yml'] ?? {};
  const job = obj(obj(w.jobs).verify);
  const runs = steps(job).filter((s) => s.run !== undefined);
  const canSkip = ['if', 'continue-on-error', 'shell', 'working-directory'];
  return [
    ...onPullRequests('ci.yml', w, []),
    ...without(VERIFY, runs.map((s) => String(s.run).trim())).map((c) => `verify does not run \`${c}\` as a step of its own`),
    ...['if', 'continue-on-error', 'needs', 'strategy', 'defaults', 'name'].filter((k) => job[k] !== undefined).map((k) => `verify has ${k}, which can skip it, hide a failure or change the name that main requires`),
    ...steps(job).flatMap((s) => canSkip.filter((k) => s[k] !== undefined).map((k) => `verify: the step ${String(s.name)} has ${k}`)),
    ...(w.defaults === undefined ? [] : ['ci.yml has defaults, which change how every step runs']),
    ...[obj(w.env), obj(job.env), ...steps(job).map((s) => obj(s.env))].filter((e) => 'SKIP_DB_TESTS' in e).map(() => 'verify skips the database tests'),
  ];
}

function mutation(all: Workflows): string[] {
  const w = all['guard-mutation.yml'] ?? {};
  const runs = jobs(w).flatMap(([, j]) => steps(j)).map((s) => String(s.run ?? '').trim());
  return [
    ...onPullRequests('guard-mutation.yml', w, ['paths']),
    ...without(MUTATION_PATHS, texts(obj(obj(w.on).pull_request).paths)).map((p) => `guard-mutation does not run when ${p} changes`),
    ...texts(obj(obj(w.on).pull_request).paths).filter((p) => p.startsWith('!')).map((p) => `guard-mutation leaves out ${p}`),
    ...(list(obj(w.on).schedule).length > 0 ? [] : ['guard-mutation has no weekly run']),
    ...without(['node tests/guard/mutation.ts', 'node tests/guard/mutation.ts --full'], runs).map((c) => `guard-mutation does not run \`${c}\``),
    ...jobs(w).flatMap(([name, j]) => [j, ...steps(j)].filter((x) => x['continue-on-error'] !== undefined).map(() => `guard-mutation: ${name} may fail without a red check`)),
  ];
}

/** The rules of CODEOWNERS. The last one that fits a file wins, so an extra line can take Manuel's review away. */
function owners(text: string): string[] {
  const rules = text.split('\n').map((l) => l.replace(/(^|\s)#.*$/, '').trim()).filter((l) => l !== '');
  return same(rules, BASELINE.codeowners) ? [] : [`.github/CODEOWNERS must hold only ${JSON.stringify(BASELINE.codeowners)} (now: ${JSON.stringify(rules)})`];
}

const all = load();

describe('.github', () => {
  test('workflows: only known triggers, and never pull_request_target', () => noProblems(triggers(all)));
  test('workflows: read-only, and no secrets', () => noProblems(permissions(all)));
  test('workflows: Actions and images are pinned', () => noProblems(pinned(all)));
  test('workflows: no expression in a command, no credentials left by checkout', () => noProblems(commands(all)));
  test('workflows: verify runs every check on every pull request', () => noProblems(verify(all)));
  test('workflows: guard-mutation keeps its paths and triggers', () => noProblems(mutation(all)));
  test('CODEOWNERS: Manuel reviews everything', () => noProblems(owners(readText('.github/CODEOWNERS'))));
});

describe('the checks on .github reject', () => {
  // Until ci.yml has the step for these tests, the copies get it here.
  const good = structuredClone(all);
  const goodSteps = list(obj(obj(good['ci.yml']?.jobs).verify).steps);
  if (!steps(obj(obj(good['ci.yml']?.jobs).verify)).some((s) => s.run === 'pnpm test:policy')) goodSteps.push({ name: 'Test (policy)', run: 'pnpm test:policy' });

  const ci = (w: Workflows): Json => w['ci.yml'] ?? {};
  const job = (w: Workflows): Json => obj(obj(ci(w).jobs).verify);
  const pr = (w: Workflows, f = 'ci.yml'): Json => obj(obj(w[f]?.on).pull_request);
  const step = (w: Workflows, run: string): Json => steps(job(w)).find((s) => s.run === run) ?? {};
  const uses = (w: Workflows): Json => steps(job(w)).find((s) => s.uses !== undefined) ?? {};

  test('dangerous triggers', () => rejects(triggers, good, {
    'pull_request_target': (w) => void (obj(ci(w).on).pull_request_target = {}),
    'the same as a list': (w) => void (ci(w).on = ['pull_request_target']),
    'the same as a text': (w) => void (ci(w).on = 'pull_request_target'),
    'workflow_run': (w) => void (obj(ci(w).on).workflow_run = {}),
    'a new file': (w) => void (w['new.yml'] = { on: { issue_comment: {} } }),
    'no trigger': (w) => void delete ci(w).on,
  }));

  test('more permissions', () => rejects(permissions, good, {
    'none stated': (w) => void delete ci(w).permissions,
    'write': (w) => void (ci(w).permissions = { contents: 'write' }),
    'write-all': (w) => void (ci(w).permissions = 'write-all'),
    'one more': (w) => void (ci(w).permissions = { contents: 'read', 'id-token': 'write' }),
    'in a job': (w) => void (job(w).permissions = { packages: 'write' }),
    'a secret': (w) => void (job(w).env = { X: '${{ secrets.X }}' }),
    'the token': (w) => void (uses(w).with = { token: '${{ github.token }}' }),
  }));

  test('what is not pinned', () => rejects(pinned, good, {
    'a tag': (w) => void (uses(w).uses = 'actions/checkout@v7'),
    'a branch': (w) => void (uses(w).uses = 'actions/checkout@main'),
    'a short commit': (w) => void (uses(w).uses = 'actions/checkout@3d3c42e'),
    'an Action of the branch': (w) => void (uses(w).uses = './.github/actions/x'),
    'an image': (w) => void (uses(w).uses = 'docker://alpine:3'),
    'a service': (w) => void (obj(job(w).services).redis = { image: 'redis:8' }),
    'a container': (w) => void (job(w).container = 'node:26'),
    'another workflow': (w) => void (obj(ci(w).jobs).more = { uses: 'x/y/.github/workflows/z.yml@main' }),
  }));

  test('unsafe commands', () => rejects(commands, good, {
    'the title of a pull request': (w) => void (step(w, 'pnpm lint').run = 'echo ${{ github.event.pull_request.title }}'),
    'credentials left behind': (w) => void (uses(w).with = {}),
  }));

  test('a weaker verify', () => rejects(verify, good, {
    'no guard tests': (w) => void (step(w, 'pnpm test:guard').run = 'true'),
    'no policy tests': (w) => void (step(w, 'pnpm test:policy').run = 'true'),
    'a failure that is hidden': (w) => void (step(w, 'pnpm test:guard').run = 'pnpm test:guard || true'),
    'a step that may fail': (w) => void (step(w, 'pnpm test:policy')['continue-on-error'] = true),
    'a step with a condition': (w) => void (step(w, 'pnpm lint').if = 'false'),
    'a job with a condition': (w) => void (job(w).if = 'false'),
    'another shell': (w) => void (step(w, 'pnpm lint').shell = 'true {0}'),
    'another job name': (w) => void (job(w).name = 'other'),
    'no job': (w) => void delete obj(ci(w).jobs).verify,
    'only main': (w) => void (pr(w).branches = ['main']),
    'only some paths': (w) => void (pr(w).paths = ['docs/**']),
    'not on new commits': (w) => void (pr(w).types = ['opened']),
    'a branch left out': (w) => void list(pr(w).branches).push('!integration/x'),
    'no database tests': (w) => void (obj(job(w).env).SKIP_DB_TESTS = '1'),
    'no file': (w) => void delete w['ci.yml'],
  }));

  test('a weaker guard-mutation', () => rejects(mutation, good, {
    'a lost path': (w) => void list(pr(w, 'guard-mutation.yml').paths).shift(),
    'a path left out': (w) => void list(pr(w, 'guard-mutation.yml').paths).push('!core/hooks/guard/post/**'),
    'no weekly run': (w) => void delete obj(w['guard-mutation.yml']?.on).schedule,
    'no file': (w) => void delete w['guard-mutation.yml'],
  }));

  test('other owners', () => rejects(owners, '# Note\n* @Lolo-MindRise\n', {
    'a later rule without an owner': () => '* @Lolo-MindRise\n/docs/\n',
    'another owner': () => '* @Lolo-MindRise @someone\n',
    'fewer files': () => '/core/ @Lolo-MindRise\n',
    'no rule': () => '# * @Lolo-MindRise\n',
  }));

  test('a workflow is read as GitHub reads it', () => {
    assert.deepEqual(events(parse('on: [push]\n') as Json), ['push'], '"on" is a name, not true');
  });
});

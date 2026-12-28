// ops/github-app/mint.sh against a fake GitHub on 127.0.0.1, with a throwaway key made for
// this run. Every run, good or bad, is also checked for secrets in what it prints.
//
// The fake tokens are put together at run time, so no line here looks like a real one.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createVerify, generateKeyPairSync, type KeyObject } from 'node:crypto';
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

const OPS = join(import.meta.dirname, '..', '..', 'ops', 'github-app');
/** MINT_SCRIPT runs these tests on a broken copy, to check that they notice. */
const SCRIPT = process.env.MINT_SCRIPT ?? join(OPS, 'mint.sh');
const TOKEN = ['ghs', 'FAKE'.repeat(9)].join('_');
const OLD = 'the previous token file\n';
const PERMISSIONS = { actions: 'read', checks: 'read', contents: 'write', metadata: 'read', pull_requests: 'write' };
const EXPIRES = '2030-01-01T01:00:00Z';

interface Seen {
  method: string;
  url: string;
  auth: string;
  body: string;
}

type Reply = (res: ServerResponse, seen: Seen) => void;

interface Fake {
  date?: Reply;
  installation?: Reply;
  token?: Reply;
}

const json = (code: number, body: unknown, headers: Record<string, string> = {}): Reply => (res) => {
  res.writeHead(code, { 'content-type': 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const good = { token: TOKEN, expires_at: EXPIRES, permissions: PERMISSIONS, repository_selection: 'selected', repositories: [{ id: 1, name: 'agency' }] };
/** An error that repeats the credential it was sent, as a careless proxy might. */
const echo = (code: number): Reply => (res, seen) => json(code, { message: `bad credential ${seen.auth}`, token: TOKEN })(res, seen);

let privatePem: string;
let encryptedPem: string;
let publicKey: KeyObject;
let root: string;

before(() => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  publicKey = pair.publicKey;
  // GitHub's keys are PKCS#1.
  privatePem = pair.privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;
  encryptedPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'x' }) as string;
  root = mkdtempSync(join(tmpdir(), 'agency-mint-'));
});
after(() => rmSync(root, { recursive: true, force: true }));

async function fakeGitHub(fake: Fake): Promise<{ url: string; seen: Seen[]; close: () => void }> {
  const seen: Seen[] = [];
  const server: Server = createServer((req: IncomingMessage, res) => {
    let body = '';
    req.on('data', (d: Buffer) => (body += d.toString()));
    req.on('end', () => {
      const s = { method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization ?? '', body };
      seen.push(s);
      if (s.url === '/rate_limit') (fake.date ?? json(200, {}))(res, s);
      else if (s.url === '/repos/Lolo-MindRise/agency/installation') (fake.installation ?? json(200, { id: 4242 }))(res, s);
      else if (s.url === '/app/installations/4242/access_tokens') (fake.token ?? json(201, good))(res, s);
      else json(404, { message: 'Not Found' })(res, s);
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    seen,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

interface Run {
  code: number | null;
  output: string;
  out: string;
  url: string;
  seen: Seen[];
  hosts: string | null;
}

interface Options {
  key?: string | null;
  env?: Record<string, string>;
  bash?: string[];
  /** Runs on the output folder before the script. */
  prepare?: (out: string) => void;
  /** Replaces the address of the fake GitHub. */
  api?: string;
}

async function mint(fake: Fake = {}, options: Options = {}): Promise<Run> {
  const dir = mkdtempSync(join(root, 'run-'));
  const creds = join(dir, 'creds');
  const out = join(dir, 'out');
  mkdirSync(creds);
  mkdirSync(out);
  if (options.key !== null) writeFileSync(join(creds, 'app-key'), options.key ?? privatePem, { mode: 0o400 });
  writeFileSync(join(out, 'hosts.yml'), OLD);
  options.prepare?.(out);
  const github = await fakeGitHub(fake);
  try {
    const child = spawn('/bin/bash', [...(options.bash ?? []), SCRIPT], {
      // Only what systemd would set: nothing is inherited.
      env: { CREDENTIALS_DIRECTORY: creds, RUNTIME_DIRECTORY: out, CLIENT_ID: 'Iv23liFAKE', AGENCY_GH_API: options.api ?? github.url, ...options.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (d: Buffer) => (output += d.toString()));
    child.stderr.on('data', (d: Buffer) => (output += d.toString()));
    const code = await new Promise<number | null>((ok) => child.on('close', ok));
    noSecrets(output, github.seen);
    const hosts = join(out, 'hosts.yml');
    return { code, output, out, url: github.url, seen: github.seen, hosts: existsSync(hosts) && statSync(hosts).isFile() ? readFileSync(hosts, 'utf8') : null };
  } finally {
    github.close();
  }
}

/** The key, the JWTs GitHub was sent, and the token must not be in a text, whole or in part. */
function noSecrets(text: string, seen: readonly Seen[]): void {
  const secrets = [
    TOKEN,
    'ghs_',
    'eyJ', // how every JWT starts
    'PRIVATE KEY',
    ...privatePem.split('\n').filter((l) => l.length > 20 && !l.startsWith('-----')),
    ...encryptedPem.split('\n').filter((l) => l.length > 20 && !l.startsWith('-----')),
    ...seen.flatMap((s) => s.auth.replace('Bearer ', '').split('.')).filter((p) => p.length > 10),
  ];
  // The message does not repeat the text: a failing test must not print it either.
  for (const [i, s] of secrets.entries()) assert.ok(!text.includes(s), `the output contains secret number ${String(i)}`);
}

/** The run failed as expected, kept the previous token and left nothing behind. */
function failed(r: Run, code: number, message: RegExp): void {
  assert.equal(r.code, code, r.output);
  assert.match(r.output, message);
  assert.equal(r.hosts, OLD, 'the previous token file must stay');
  assert.deepEqual(readdirSync(r.out).filter((f) => f.startsWith('.new.')), []);
}

const decode = (part: string | undefined): Record<string, unknown> => JSON.parse(Buffer.from(part ?? '', 'base64url').toString()) as Record<string, unknown>;

describe('mint.sh', { concurrency: 8 }, () => {
  it('writes the files gh reads, readable by the group only', async () => {
    const r = await mint();
    assert.equal(r.code, 0, r.output);
    assert.equal(r.output, `agency-gh: new token for Lolo-MindRise/agency, valid until ${EXPIRES}\n`);
    assert.equal(r.hosts, `github.com:\n    git_protocol: https\n    user: x-access-token\n    oauth_token: "${TOKEN}"\n    users:\n        x-access-token:\n            oauth_token: "${TOKEN}"\n`);
    assert.match(readFileSync(join(r.out, 'config.yml'), 'utf8'), /^version: "1"$/m);
    for (const f of ['hosts.yml', 'config.yml']) assert.equal(statSync(join(r.out, f)).mode & 0o777, 0o640, f);
    assert.deepEqual(readdirSync(r.out).sort(), ['config.yml', 'hosts.yml']);
  });

  it('signs a short JWT and asks for this repository and these permissions only', async () => {
    const r = await mint();
    assert.deepEqual(r.seen.map((s) => `${s.method} ${s.url}`), [
      'GET /rate_limit', 'GET /repos/Lolo-MindRise/agency/installation', 'POST /app/installations/4242/access_tokens',
    ]);
    assert.equal(r.seen[0]?.auth, '', 'the clock request carries no credential');
    const jwt = (r.seen[2]?.auth ?? '').replace('Bearer ', '');
    const [header, payload, signature] = jwt.split('.');
    assert.deepEqual(decode(header), { alg: 'RS256', typ: 'JWT' });
    const claims = decode(payload) as { iat: number; exp: number; iss: string };
    assert.equal(claims.iss, 'Iv23liFAKE');
    assert.equal(claims.exp - claims.iat, 600);
    assert.ok(Math.abs(claims.iat + 60 - Date.now() / 1000) < 30);
    const verify = createVerify('RSA-SHA256').update(`${header ?? ''}.${payload ?? ''}`);
    assert.ok(verify.verify(publicKey, Buffer.from(signature ?? '', 'base64url')), 'the signature is valid');
    assert.deepEqual(JSON.parse(r.seen[2]?.body ?? ''), { repositories: ['agency'], permissions: PERMISSIONS });
  });

  it('accepts the long token format with a JWT inside', async () => {
    const long = ['ghs', '123456', `${'aB3-_'.repeat(200)}.${'x'.repeat(400)}.${'y'.repeat(300)}`].join('_');
    const r = await mint({ token: json(201, { ...good, token: long }) });
    assert.equal(r.code, 0);
    assert.ok(r.hosts?.includes(`oauth_token: "${long}"`) === true);
    assert.ok(!r.output.includes(long.slice(0, 20)));
  });

  it("uses GitHub's time when this machine's clock is behind, as after a sleep", async () => {
    const later = new Date(Date.now() + 2 * 3600_000);
    const r = await mint({ date: json(200, {}, { date: later.toUTCString() }) });
    assert.equal(r.code, 0, r.output);
    assert.match(r.output, /clock is \d+ seconds behind GitHub's/);
    const claims = decode((r.seen[1]?.auth ?? '').split('.')[1]) as { iat: number };
    assert.ok(Math.abs(claims.iat + 60 - later.getTime() / 1000) < 30);
  });

  it('replaces the file by renaming, so a reader never sees half of one', async () => {
    const r = await mint({}, { prepare: (out) => linkSync(join(out, 'hosts.yml'), join(out, 'kept')) });
    assert.equal(r.code, 0);
    // A second name for the old file keeps the old content: it was replaced, not rewritten.
    assert.equal(readFileSync(join(r.out, 'kept'), 'utf8'), OLD);
    assert.notEqual(statSync(join(r.out, 'kept')).ino, statSync(join(r.out, 'hosts.yml')).ino);
  });

  it('removes what a killed run left behind', async () => {
    const r = await mint({}, { prepare: (out) => writeFileSync(join(out, '.new.abc123'), 'half a file') });
    assert.equal(r.code, 0);
    assert.deepEqual(readdirSync(r.out).sort(), ['config.yml', 'hosts.yml']);
  });

  it('never puts a secret in a command line or an environment', async () => {
    const found: string[] = [];
    // While GitHub "thinks", look at every process as any other user could.
    const snoop: (reply: Reply) => Reply = (reply) => (res, seen) => {
      setTimeout(() => {
        for (const pid of readdirSync('/proc').filter((p) => /^\d+$/.test(p) && Number(p) !== process.pid)) {
          for (const f of ['cmdline', 'environ']) {
            try {
              found.push(readFileSync(join('/proc', pid, f), 'utf8'));
            } catch {
              // Gone, or another user's.
            }
          }
        }
        reply(res, seen);
      }, 150);
    };
    const r = await mint({ installation: snoop(json(200, { id: 4242 })), token: snoop(json(201, good)) });
    assert.equal(r.code, 0);
    assert.ok(found.some((c) => c.includes('curl') && c.includes('access_tokens')), 'the snoop saw curl at work');
    // Only this run's own processes, by its server address: other programs, and other runs
    // of these tests, are none of its business.
    const own = found.filter((c) => c.includes(r.url));
    assert.ok(own.length > 0);
    noSecrets(own.join('\n'), r.seen);
  });

  for (const [name, options] of Object.entries<Options>({
    'bash -x': { bash: ['-x'] },
    'bash -xv': { bash: ['-xv'] },
    'an inherited SHELLOPTS=xtrace': { env: { SHELLOPTS: 'xtrace' } },
  })) {
    it(`prints no secret under ${name}, good or bad`, async () => {
      const ok = await mint({}, options); // mint() checks the output
      assert.equal(ok.code, 0);
      assert.equal((await mint({ token: echo(403) }, options)).code, 1);
    });
  }

  describe('failures', { concurrency: 8 }, () => {
    const cases: [string, Fake, number, RegExp][] = [
      ['a revoked key or a wrong client ID', { installation: echo(401) }, 1, /finding the installation: GitHub answered HTTP 401/],
      ['the App not installed here', { installation: echo(404) }, 1, /HTTP 404/],
      ['a GitHub outage', { installation: echo(503) }, 75, /HTTP 503/],
      ['too many requests', { installation: echo(429) }, 75, /HTTP 429/],
      ['a redirect, which is not followed', { installation: json(302, '', { location: 'http://127.0.0.1:1/' }) }, 1, /HTTP 302/],
      ['an installation without an id', { installation: json(200, { id: '4242; rm -rf /' }) }, 1, /no id/],
      ['a suspended installation', { token: echo(403) }, 1, /creating the token: GitHub answered HTTP 403/],
      ['a permission the App lacks', { token: echo(422) }, 1, /HTTP 422/],
      ['an outage while creating the token', { token: echo(500) }, 75, /HTTP 500/],
      ['an answer that is not JSON', { token: json(201, `<html>${TOKEN}</html>`) }, 1, /no usable token/],
      ['an empty answer', { token: json(201, '') }, 1, /no usable token/],
      ['an answer without a token', { token: json(201, { ...good, token: null }) }, 1, /no usable token/],
      ['a token that would break out of the YAML', { token: json(201, { ...good, token: `${TOKEN}"\nother: "x` }) }, 1, /no usable token/],
      ['an unusable expiry time', { token: json(201, { ...good, expires_at: `soon ${TOKEN}` }) }, 1, /no usable expiry/],
      ['a token that can do more than asked', { token: json(201, { ...good, permissions: { ...PERMISSIONS, administration: 'write' } }) }, 1, /exactly the expected permissions/],
      ['a token that can do less than asked', { token: json(201, { ...good, permissions: { metadata: 'read' } }) }, 1, /exactly the expected permissions/],
      ['a token for another repository too', { token: json(201, { ...good, repositories: [{ name: 'agency' }, { name: 'other' }] }) }, 1, /exactly the expected permissions/],
      ['a token for all repositories', { token: json(201, { ...good, repository_selection: 'all', repositories: undefined }) }, 1, /exactly the expected permissions/],
      ['a missing Date header', { date: (res) => { res.sendDate = false; res.end('{}'); } }, 75, /no usable Date/],
      ['a malformed Date header', { date: json(200, {}, { date: '$(id) 2026' }) }, 75, /no usable Date/],
      ['a connection cut half way', { token: (res) => { res.writeHead(201, { 'content-length': '5000' }); res.write(`{"token":"${TOKEN}`); setTimeout(() => res.destroy(), 50); } }, 75, /cannot reach GitHub/],
      ['a GitHub that never answers', { installation: () => undefined }, 75, /cannot reach GitHub \(curl exit 28\)/],
    ];
    for (const [name, fake, code, message] of cases) {
      it(name, async () => failed(await mint(fake), code, message));
    }

    it('no network', async () => failed(await mint({}, { api: 'http://127.0.0.1:1' }), 75, /cannot reach GitHub \(curl exit 7\)/));
    it('no key', async () => failed(await mint({}, { key: null }), 1, /not handed over/));
    it('a file that is not a key', async () => failed(await mint({}, { key: `${privatePem.slice(0, 400)}\n` }), 1, /cannot sign/));
    it('an encrypted key: no prompt, no wait', async () => failed(await mint({}, { key: encryptedPem }), 1, /cannot sign/));
    it('no client ID', async () => failed(await mint({}, { env: { CLIENT_ID: '' } }), 1, /CLIENT_ID/));
    it('a client ID that would break out of the JSON', async () => failed(await mint({}, { env: { CLIENT_ID: 'x","iss":"y' } }), 1, /CLIENT_ID/));
    it('plain HTTP to another machine', async () => failed(await mint({}, { api: 'http://api.github.com' }), 1, /must be an https address/));
    it('an output folder it cannot write to', async () => {
      const r = await mint({}, { prepare: (out) => chmodSync(out, 0o500) });
      chmodSync(r.out, 0o700);
      failed(r, 1, /not writable/);
    });
    it('no output folder', async () => {
      const r = await mint({}, { env: { RUNTIME_DIRECTORY: '' } });
      failed(r, 1, /output folder is missing/);
    });
    it('a folder where the token file goes', async () => {
      const r = await mint({}, { prepare: (out) => { rmSync(join(out, 'hosts.yml')); mkdirSync(join(out, 'hosts.yml', 'x'), { recursive: true }); } });
      assert.equal(r.code, 1);
      assert.match(r.output, /cannot write the token file/);
      assert.deepEqual(readdirSync(join(r.out, 'hosts.yml')), ['x'], 'the token must not go into the folder');
    });
  });
});

describe('systemd units', () => {
  const unit = (name: string): string[] => readFileSync(join(OPS, name), 'utf8').split('\n').filter((l) => l !== '' && !l.startsWith('#'));

  it('the service keeps the token folder between runs and does not run as root', () => {
    const s = unit('agency-gh.service');
    for (const line of [
      'Type=oneshot', 'User=agency-mint', 'RuntimeDirectory=agency-gh', 'RuntimeDirectoryMode=0750', 'RuntimeDirectoryPreserve=yes',
      'LoadCredential=app-key:/etc/agency-app/private-key.pem', 'ExecStart=/usr/local/lib/agency-app/mint.sh', 'RestartForceExitStatus=75', 'LimitCORE=0',
    ]) assert.ok(s.includes(line), line);
    assert.ok(!s.some((l) => l.includes('AGENCY_GH_API')), 'the test address must not be in the unit');
  });

  it('the timer follows the wall clock and catches up', () => {
    const t = unit('agency-gh.timer');
    for (const line of ['OnCalendar=*:0/5', 'Persistent=true', 'OnBootSec=1s', 'AccuracySec=1s']) assert.ok(t.includes(line), line);
    assert.ok(!t.some((l) => l.startsWith('OnUnitActiveSec')), 'monotonic timers pause during a sleep');
  });
});

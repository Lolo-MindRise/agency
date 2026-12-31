// What the facts mean. It starts nothing and reads nothing: facts in, one verdict per check out.
// A fact that could not be collected is NOT CHECKED here, never ok.
import { command } from './commands.ts';
import type { Area, Line } from './print.ts';
import { evaluate, type Row } from './protection.ts';
import { FILE_PARTS, HOSTS, lockRules, NETWORK_PARTS, SANDBOX_PARTS } from './settings.ts';
import type { Blocker, Facts, Got, Installed, Mark, Me, OpenEntry, SandboxSwitch, SettingsFacts, Stat, Step, Tool, ToolName, Unit, Verdict } from './types.ts';

type Judge = (f: Facts, me: Me) => Verdict;

const HERE = 'In this terminal:';
const WINDOWS = 'In PowerShell in Windows, not here.';
const REPO = 'https://github.com/Lolo-MindRise/agency';

const verdict = (mark: Mark, text: string, steps: Step[] = []): Verdict => ({ mark, text, steps });
const ok = (text: string): Verdict => verdict('ok', text);
const missing = (text: string, ...steps: Step[]): Verdict => verdict('MISSING', text, steps);
const wrong = (text: string, ...steps: Step[]): Verdict => verdict('WRONG', text, steps);

// --- fixes that more than one check uses ---

const SYSTEMD_ON: Step[] = [
  { say: 'On WSL, in this terminal: open the file.', run: 'wslConf', put: '[boot]\nsystemd=true' },
  { say: `Then ${WINDOWS.replace('In', 'in')} It restarts WSL and closes every Ubuntu window:`, run: 'restartWsl' },
];
const PROGRAMS: Record<ToolName, Step[]> = {
  git: [{ say: HERE, run: 'tool', package: 'git' }],
  gh: [{ say: HERE, run: 'tool', package: 'gh' }],
  jq: [{ say: HERE, run: 'tool', package: 'jq' }],
  openssl: [{ say: HERE, run: 'tool', package: 'openssl' }],
  curl: [{ say: HERE, run: 'tool', package: 'curl' }],
  bwrap: [{ say: HERE, run: 'sandboxPrograms' }],
  socat: [{ say: HERE, run: 'sandboxPrograms' }],
  claude: [{ say: 'In this terminal. Open a new one afterwards:', run: 'claude' }],
  systemctl: SYSTEMD_ON,
};
const GH_LOGIN: Step = { say: 'In this terminal. Log in as the administrator of the repository:', run: 'ghLogin' };
const MINTER: Step[] = [
  { say: `In this terminal. It must print the last commit of ${REPO}/commits/main:`, run: 'fetchAndShow' },
  { say: 'Then, in the same terminal ("user already exists" is fine):', run: 'minter' },
  { say: 'This makes your own group the one that may read the token:', run: 'dropIn' },
  { run: 'reload' },
  { run: 'timerOn' },
  { run: 'mint' },
  { say: 'The last line must say "new token". For any other message, see github-app.md, part 13:', run: 'journal' },
];
const MINT_AGAIN: Step[] = [
  { say: HERE, run: 'mint' },
  { say: 'The last line must say "new token". For any other message, see github-app.md, part 13:', run: 'journal' },
];
const NEW_KEY: Step[] = [
  { say: 'First, in this terminal. It must say that a password is required; if it says nothing, stop and fix that:', run: 'sudoAsks' },
  {
    say: 'In the browser, on github.com: Settings > Developer settings > GitHub Apps > Edit > Credentials > Key pairs > New key. '
      + 'Never use the key of another computer. Then here; it must print the path of the new file, and if not, set PEM= to it:',
    run: 'keyFile',
  },
  { run: 'keyFolder' },
  { run: 'keyStore' },
  { say: 'This is the public fingerprint, which GitHub shows next to the key. Note it with the name of this computer:', run: 'keyPrint' },
  { say: 'It must end with "No such file or directory":', run: 'keyDelete' },
  { say: "The Client ID is on the App's page and starts with Iv. It is not a secret:", run: 'clientId' },
];
const INSTALL: Step[] = [
  { say: HERE, run: 'goThere' },
  { run: 'useNode' },
  { run: 'install' },
];
const LOCK_UNIT: Step[] = [{ run: 'lockUnit' }, { run: 'lockFolders' }];

/** What has to be fixed first, and how. */
const FIRST: Record<Blocker, { text: string; steps: Step[] }> = {
  git: { text: 'git has to be there first (part 2, Tools)', steps: PROGRAMS.git },
  gh: { text: 'gh has to be there first (part 2, Tools)', steps: PROGRAMS.gh },
  bwrap: { text: 'bubblewrap has to be there first (part 2, Tools)', steps: PROGRAMS.bwrap },
  socat: { text: 'socat has to be there first (part 2, Tools)', steps: PROGRAMS.socat },
  systemctl: { text: 'systemd has to run first (part 1, System)', steps: SYSTEMD_ON },
  version: { text: 'it is there, but it does not say its version. First install it again', steps: [{ say: HERE, run: 'again' }] },
  'git-answer': {
    text: 'git gave no answer that the doctor understands. First see what git itself says',
    steps: [{ say: HERE, run: 'gitTry' }],
  },
  'systemctl-answer': {
    text: 'systemctl gave no answer that the doctor understands. First see what it says: running or degraded is right',
    steps: [{ say: HERE, run: 'systemState' }],
  },
  'user-systemctl': {
    text: 'systemctl --user gave no answer that the doctor understands. First see what it says',
    steps: [{ say: HERE, run: 'userState' }],
  },
  'guard-answer': {
    text: "the guard's own status gave no answer that the doctor understands. First see what it says",
    steps: [{ say: HERE, run: 'guardStatus' }],
  },
  'bwrap-answer': { text: 'bubblewrap did not end in time. First see what it does', steps: [{ say: 'In this terminal. It must say "code 0":', run: 'bwrapTry' }] },
  'versions-file': {
    text: '.nvmrc or package.json does not name an exact version. First bring them back',
    steps: [{ say: HERE, run: 'bringBack' }],
  },
  'gh-login': { text: 'gh needs your own login first', steps: [GH_LOGIN] },
  'gh-settings': {
    text: 'the settings of gh are not there, or are of an older version, so gh may rewrite them and its login file when it starts. The doctor changes nothing. First let gh do it',
    steps: [{ say: HERE, run: 'ghMigrate' }],
  },
  'gh-rights': { text: "GitHub does not show this to gh's login. First log in as the repository's administrator", steps: [GH_LOGIN] },
  github: {
    text: 'GitHub gave no answer that the doctor understands. First see whether this computer reaches it',
    steps: [{ say: HERE, run: 'fetch' }, { run: 'again' }],
  },
  fetch: { text: "this computer's copy of main is not the one on GitHub. First bring it up to date", steps: [{ say: HERE, run: 'fetch' }] },
  'user-settings': {
    text: '~/.claude/settings.json cannot be read, or it is not valid JSON, or a part has another form. First correct it',
    steps: [{ say: 'In this terminal. Look for a missing comma or bracket:', run: 'userSettings' }],
  },
  'local-settings': {
    text: '.claude/settings.local.json cannot be read, or it is not valid JSON, or a part has another form. First correct it',
    steps: [{ say: 'In this terminal. Look for a missing comma or bracket:', run: 'localSettings' }],
  },
  'project-settings': {
    text: ".claude/settings.json of the repository cannot be read or is not valid JSON. First bring back the committed one",
    steps: [{ say: 'In this terminal. The first command shows what is different:', run: 'settingsDiff' }, { run: 'settingsBack' }],
  },
  file: {
    text: 'the doctor may not look at a file or folder that this needs. First see whose they are',
    steps: [{ say: HERE, run: 'look' }],
  },
};

const notChecked = (first: Blocker): Verdict => verdict('NOT CHECKED', FIRST[first].text, FIRST[first].steps);

/** Judges a fact, or says what has to be fixed before it can be collected. */
function on<T>(fact: Got<T>, judge: (value: T) => Verdict): Verdict {
  return fact.got ? judge(fact.value) : notChecked(fact.first);
}

// --- tools ---

/** Whether version a is at least b, number by number. */
export function atLeast(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

/** To install the tool again fixes nothing here: its place is what is wrong. */
function unsafe(name: ToolName, { place, why }: Extract<Tool, { state: 'unsafe' }>, me: Me): Verdict {
  if (why === 'repository') {
    return wrong(`it is in ${place}, inside the repository, where agents can change it. So the doctor did not start it`,
      { say: 'In this terminal. The first line is the one that your terminal uses:', run: 'whereIs', package: name },
      { say: 'Take that folder out of PATH, or delete that file if it is a link, and open a new terminal. PATH is usually set in this file:', run: 'newShell' });
  }
  const own = place.startsWith('~/');
  // The names of folders in the home folder can be private.
  if (own && !me.names) {
    return wrong('others can change a place in your home folder where it is, so the doctor did not start it', { say: 'In this terminal. It shows that place on your screen, with the command that closes it:', run: 'names' });
  }
  return wrong(`others can change ${place}, so the doctor did not start it`, { say: 'In this terminal. It takes that right away from others:', run: own ? 'closeOwnPlace' : 'closePlace', place });
}

function tool(name: ToolName, judge: (version: string) => Verdict = ok): Judge {
  const steps = PROGRAMS[name];
  return (f, me) => {
    const fact: Got<Tool> = f.tools[name];
    if (!fact.got) return fact.first === 'version' ? verdict('NOT CHECKED', FIRST.version.text, steps) : notChecked(fact.first);
    switch (fact.value.state) {
      case 'missing': return missing('it is not installed', ...steps);
      case 'windows': return wrong('this one is a Windows program. Install it in Ubuntu too', ...steps);
      case 'unsafe': return unsafe(name, fact.value, me);
      case 'there': return judge(fact.value.version);
    }
  };
}

/** The version of Claude Code with which the hooks and the sandbox were last tried (plan 0003, section 4). */
const CLAUDE_TRIED = '2.1.358';
const CURL_LEAST = '7.84';

// --- user settings ---

const quoted = (list: readonly string[]): string => list.map((x) => JSON.stringify(x)).join(', ');

/** A settings file that counts in this repository, and how a wrong setting leaves it. */
interface SettingsFile {
  name: string;
  s: SettingsFacts;
  /** `say` is what to take out. In the project's file nobody edits anything: the committed one comes back. */
  fix: (say: string) => Step[];
}

const SETTINGS_BACK: Step[] = [
  { say: 'In this terminal. It shows what is different; find out why before you go on:', run: 'settingsDiff' },
  { say: 'Then this brings back the committed file:', run: 'settingsBack' },
];

/**
 * The three files together, because Claude Code adds up their lists and their hooks. For a yes or no, the
 * first file here that says something wins. While one of them cannot be read, nothing is known.
 */
function together(f: Facts, judge: (files: { local: SettingsFile; project: SettingsFile; user: SettingsFile }, all: SettingsFile[]) => Verdict): Verdict {
  const edit = (run: 'localSettings' | 'userSettings') => (say: string): Step[] => [{ say: `In this terminal: open the file. ${say}`, run }];
  return on(f.localSettings, (l) => on(f.projectSettings, (p) => on(f.userSettings, (u) => {
    const local = { name: '.claude/settings.local.json', s: l, fix: edit('localSettings') };
    const project = { name: '.claude/settings.json', s: p, fix: () => SETTINGS_BACK };
    const user = { name: '~/.claude/settings.json', s: u, fix: edit('userSettings') };
    return judge({ local, project, user }, [local, project, user]);
  })));
}

const has = (files: SettingsFile[], what: string): string => files.map((x) => `${x.name} has ${what}`).join('; ');

/** What the settings must say for agents' commands to run in the sandbox, and whether saying nothing will do. */
const SWITCHES: readonly { key: SandboxSwitch; right: boolean; silence: boolean }[] = [
  { key: 'enabled', right: true, silence: false },
  { key: 'failIfUnavailable', right: true, silence: false },
  { key: 'allowUnsandboxedCommands', right: false, silence: false },
  { key: 'enableWeakerNestedSandbox', right: false, silence: true },
];

/** Whether the settings keep agents' commands in the sandbox. */
const sandboxed: Judge = (f) => together(f, ({ local, project }, all) => {
  const says: string[] = [];
  const steps: Step[] = [];
  for (const { key, right, silence } of SWITCHES) {
    const from = all.find((x) => x.s.sandbox[key] !== null);
    if (from === undefined ? silence : from.s.sandbox[key] === right) continue;
    says.push(from === undefined ? `no settings file has "${key}": ${String(right)}` : has([from], `"${key}": ${String(!right)}`));
    // Without the line in the user's or the local file, the project's file decides.
    const file = from === undefined || (from !== local && project.s.sandbox[key] === null && !silence) ? project : from;
    steps.push(...file.fix(`Under "sandbox", delete the line with "${key}".`));
  }
  const excluded = all.filter((x) => x.s.excludedCommands > 0);
  if (excluded.length > 0) says.push(has(excluded, '"excludedCommands", which run outside the sandbox'));
  steps.push(...excluded.flatMap((x) => x.fix('Under "sandbox", delete "excludedCommands" with all that belongs to it.')));
  if (says.length > 0) return wrong(`the settings let commands out of the sandbox: ${says.join('; ')}`, ...new Set(steps)); // the project's file comes back once

  const unknown = all.filter((x) => x.s.unknownSandbox > 0);
  if (unknown.length === 0) return ok('yes');
  const known = `Look up each part of "sandbox" that is not one of these: ${SANDBOX_PARTS.join(', ')}. Under "filesystem": ${FILE_PARTS.join(', ')}. None may let a command out or show it a hidden file.`;
  return verdict('BY HAND', has(unknown, 'settings under "sandbox" that the doctor does not know'), unknown.flatMap((x) => x.fix(known)));
});

/** One setting in ~/.claude/settings.json: the whole file when there is none, or the one text when there is. */
function userSetting(judge: (s: SettingsFacts, fix: (say: string, put: string) => Step, me: Me, f: Facts) => Verdict): Judge {
  return (f, me) => on(f.userSettings, (s) => {
    if (s.exists) return judge(s, (say, put) => ({ say: `In this terminal: open the file. ${say}`, run: 'userSettings', put }), me, f);
    const put = `{
  "sandbox": {
    "network": {
      "strictAllowlist": true,
      "allowedDomains": [${quoted(HOSTS)}]
    },
    "filesystem": {
      "allowWrite": [
        ${lockRules(me.uid).map((r) => JSON.stringify(r)).join(',\n        ')}
      ]
    }
  }
}`;
    return missing('there is no ~/.claude/settings.json', {
      say: 'In this terminal: open the file. This is all of it. It applies to every Claude Code project on this computer.', run: 'userSettings', put,
    });
  });
}

/** Names of variables, and where each one was found. */
function variables(f: Facts, key: 'modelVariables' | 'loginVariables', fine: string, bad: string): Verdict {
  const places: { names: string[]; where: string; steps: Step[] }[] = [
    {
      names: f[key], where: 'this terminal',
      steps: [
        { say: 'In this terminal. It prints the files that may set it, without what is in them:', run: 'findVariable' },
        { say: 'Open each of them in this terminal, delete the line that sets it, and open a new terminal. For ~/.bashrc:', run: 'newShell' },
      ],
    },
    { names: f.userSettings.got ? f.userSettings.value[key] : [], where: '~/.claude/settings.json', steps: [{ say: 'In this terminal: delete its line under "env".', run: 'userSettings' }] },
    { names: f.localSettings.got ? f.localSettings.value[key] : [], where: '.claude/settings.local.json', steps: [{ say: 'In this terminal: delete its line under "env".', run: 'localSettings' }] },
  ];
  const found = places.filter((p) => p.names.length > 0);
  if (found.length > 0) {
    const askPass = f[key].some((n) => n.endsWith('_ASKPASS'));
    const code: Step[] = askPass ? [{ say: 'The terminal inside VS Code sets GIT_ASKPASS by itself: start Claude Code from another terminal, such as Ubuntu in Windows Terminal.' }] : [];
    return wrong(`${bad}: ${found.map((p) => `${p.names.join(', ')} (${p.where})`).join('; ')}`, ...found.flatMap((p) => p.steps), ...code);
  }
  if (!f.userSettings.got) return notChecked(f.userSettings.first);
  if (!f.localSettings.got) return notChecked(f.localSettings.first);
  return ok(fine);
}

// --- guard ---

type FileCount = { changed: number; missing: number; extra: number };

function committed(fact: Got<FileCount>, steps: Step[]): Verdict {
  return on(fact, (n) => {
    if (n.changed + n.missing + n.extra === 0) return ok('yes');
    return wrong(`not as in the last commit: ${String(n.changed)} changed, ${String(n.missing)} missing, ${String(n.extra)} too many`, ...steps);
  });
}

const RESET: Step[] = [
  { say: 'In this terminal. Read what it says before you go on:', run: 'guardStatus' },
  { say: 'Only when you know what happened:', run: 'guardReset' },
];

// --- files and folders ---

const octal = (mode: number): string => mode.toString(8).padStart(4, '0');

/** What is wrong with a file or folder, or null. */
function problem(s: Exclude<Stat, null>, want: { kind: 'file' | 'folder'; uid: number; gid?: number; mode: number }): string | null {
  if (s.kind !== want.kind) return `it is not a ${want.kind}`;
  if (s.uid !== want.uid) return 'it has another owner';
  if (want.gid !== undefined && s.gid !== want.gid) return 'it has another group';
  return s.mode === want.mode ? null : `it has mode ${octal(s.mode)} instead of ${octal(want.mode)}`;
}

/** Whether only root can change it. */
const rootOnly = (s: Stat): boolean => s !== null && s.uid === 0 && (s.mode & 0o022) === 0;

function sameAsMain(f: Facts, files: (keyof Extract<Facts['main'], { got: true }>['value'])[], text: string): Verdict | null {
  if (!f.installed.got) return notChecked(f.installed.first);
  if (!f.main.got) return notChecked(f.main.first);
  const [here, main] = [f.installed.value, f.main.value];
  return files.every((k) => (here[k] as Installed).id === main[k]) ? null : wrong(text, ...MINTER);
}

const OWNERS: Step[] = [{ say: 'In this terminal. It gives them back to root:', run: 'rootOwns' }];

const minter: Judge = (f) => on(f.installed, (i) => {
  if (i.minter.stat === null) return missing('it is not installed', ...MINTER);
  if (!rootOnly(i.folder) || i.minter.stat.kind !== 'file' || i.minter.stat.mode !== 0o755 || !rootOnly(i.minter.stat)) {
    return wrong('root runs it, but it is not closed to others: it or its folder has another owner or mode', ...OWNERS, { say: 'Then install it again.' }, ...MINTER);
  }
  return sameAsMain(f, ['minter'], 'it is not the one on main') ?? ok('the same');
});

const REVERT: Step[] = [
  { say: 'In this terminal. It shows each file that systemd uses, with its path:', run: 'showUnits' },
  { say: 'This takes every change away, the Group= too:', run: 'revertUnits' },
  { say: 'Then install them again.' },
  ...MINTER,
];

const units: Judge = (f) => on(f.installed, (i) => {
  const files = [['agency-gh.service', i.service], ['agency-gh.timer', i.timer]] as const;
  const gone = files.filter(([, x]) => x.stat === null).map(([name]) => name);
  if (gone.length > 0) return missing(`not installed: ${gone.join(', ')}`, ...MINTER);
  if (!files.every(([, x]) => x.stat?.kind === 'file' && rootOnly(x.stat))) return wrong('root runs them, but others can change one of them', ...OWNERS, { say: 'Then install them again.' }, ...MINTER);
  const different = sameAsMain(f, ['service', 'timer'], 'they are not the ones on main');
  if (different !== null) return different;
  return on(f.service, (service) => on(f.timer, (timer) => on(f.group, (group) => {
    const both: Unit[] = [service, timer];
    if (both.some((u) => u.otherDropIns > 0)) return wrong('another file changes what they do (a drop-in). Only the Group= of github-app.md, part 10, may be there', ...REVERT);
    if (both.some((u) => u.loaded && !u.ownFile)) return wrong('systemd uses other files than the ones in /etc/systemd/system', ...REVERT);
    if (both.some((u) => u.stale || !u.loaded)) return wrong('systemd has not read the files since they changed', { say: HERE, run: 'reload' });
    if (service.group !== group) return wrong('the token goes to another group than yours, so the agents cannot read it', { say: HERE, run: 'dropIn' }, { run: 'reload' }, { run: 'mint' });
    return ok('the same, and systemd uses them as they are');
  })));
});

const tokenFolder: Judge = (f, me) => on(f.tokenFolder, (t) => {
  if (t.minterUser === null) return missing('the user agency-mint, which makes the token, does not exist', ...MINTER);
  if (t.folder === null) return missing('/run/agency-gh is not there: the minter has not run since the start', ...MINT_AGAIN);
  if (t.token === null || t.settings === null) return missing('the folder is there, but the token is not', ...MINT_AGAIN);
  const own = { uid: t.minterUser, gid: me.gid };
  const bad = problem(t.folder, { kind: 'folder', ...own, mode: 0o750 }) ?? problem(t.token, { kind: 'file', ...own, mode: 0o640 }) ?? problem(t.settings, { kind: 'file', ...own, mode: 0o640 });
  return bad === null ? ok('yes') : wrong(`in /run/agency-gh, ${bad}`, ...MINTER);
});

const TOO_OLD_MS = 10 * 60_000;

const tokenAge: Judge = (f, me) => on(f.tokenFolder, (t) => {
  if (t.token === null) return missing('there is no token', ...MINT_AGAIN);
  const age = me.now - t.token.changed;
  if (age < -60_000) return wrong("the token's date is in the future: the clock of this computer went back", ...MINT_AGAIN);
  const minutes = String(Math.max(0, Math.floor(age / 60_000)));
  return age < TOO_OLD_MS ? ok(`${minutes} minutes`) : wrong(`it is ${minutes} minutes old, and a new one comes every 5`, ...MINT_AGAIN);
});

// --- private folders ---

/** What a rule reads as a pattern or cannot hold. U+FFFD stands for what is not valid text. */
const NO_RULE = /[*?[\]{}()!\\\uFFFD]|\p{C}/u;

function hidden(open: readonly OpenEntry[], me: Me): Verdict {
  if (open.length === 0) return ok('both lists hide everything that is not known to be harmless');
  const n = (m: OpenEntry['missing']): string => String(open.filter((e) => e.missing === m).length);
  const text = `${String(open.length)} places in your home folder are open to agents: ${n('both')} in neither list, `
    + `${n('sandbox')} only in the Read rules, ${n('rules')} only in the sandbox's list`;
  if (!me.names) return wrong(text, { say: 'In this terminal. It shows their names on your screen, with the text that hides them:', run: 'names' });
  const fits = open.filter((e) => e.above !== true && !NO_RULE.test(e.path));
  const rule = (e: OpenEntry): string => e.path + (e.folder ? '/**' : '');
  const list = (rules: string[], indent: string): string => rules.map((r) => `\n${indent}  ${JSON.stringify(r)}`).join(',') + (rules.length > 0 ? `\n${indent}` : '');
  // In a Read rule, an absolute path starts with two slashes.
  const deny = fits.filter((e) => e.missing !== 'sandbox').map((e) => `Read(${e.path.startsWith('/') ? '/' : ''}${rule(e)})`);
  const denyRead = fits.filter((e) => e.missing !== 'rules').map(rule);
  const put = `{
  "sandbox": {
    "filesystem": {
      "denyRead": [${list(denyRead, '      ')}]
    }
  },
  "permissions": {
    "deny": [${list(deny, '    ')}]
  }
}`;
  const lists: Step = {
    say: 'In this terminal: open the file. If it already has these two lists, add the lines to them. Leave out what agents may read.', run: 'localSettings', put,
  };
  const odd = open.filter((e) => !fits.includes(e)).map((e): Step => ({
    say: e.above === true ? `Delete this link, because it leads to a folder that holds your whole home folder: ${e.path}` : `Rename this one, because a rule cannot hold its name: ${e.path}`,
  }));
  return wrong(text, ...(fits.length > 0 ? [lists] : []), ...odd);
}

// --- branch protection ---

const BRANCH_RULE = `In the browser: ${REPO}/settings/branches > Edit on the rule for main.`;
const CHECK_PROTECTION: Step[] = [
  { say: 'Then in this terminal:', run: 'goThere' },
  { run: 'useNode' },
  { say: 'No line may say FAIL:', run: 'protection' },
];
/** What to set for each row of evaluate(), in its order. */
const TICK = [
  'Tick "Require a pull request before merging"',
  'Tick "Require status checks to pass before merging" and add the check verify',
  'Tick "Require branches to be up to date before merging"',
  'Tick "Do not allow bypassing the above settings"',
  'Untick "Allow force pushes"',
  'Untick "Allow deletions"',
  'Tick "Require approvals" and set it to 1',
  'Tick "Dismiss stale pull request approvals when new commits are pushed"',
  'Tick "Require review from Code Owners"',
  'Tick "Require approval of the most recent reviewable push"',
];

function protectionRow(row: Row | undefined, steps: Step[]): Verdict {
  if (row?.[0] === true) return ok(row[1]);
  return wrong(`GitHub has it otherwise. It must be: ${row?.[1] ?? ''}`, ...steps, ...CHECK_PROTECTION);
}

function protection(at: number): Judge {
  const steps: Step[] = [{ say: `${BRANCH_RULE} ${TICK[at] ?? ''}. Then "Save changes".` }];
  return (f) => on(f.protection, (p) => (p === null ? wrong('main is not protected at all', ...steps, ...CHECK_PROTECTION) : protectionRow(evaluate(p, [])[at], steps)));
}

const ruleset: Judge = (f) => on(f.rulesets, (rulesets) => protectionRow(evaluate({}, rulesets)[10], [{
  say: `In the browser: ${REPO}/settings/rules > main-only-manuel, or New branch ruleset. Enforcement: Active. Bypass list: only Repository admin, `
    + '"For pull requests only". Target: the default branch. Rules: Restrict updates, Restrict deletions, Block force pushes.',
}]));

// --- the checks, by the ids of checks.txt ---

export const JUDGES: Readonly<Record<string, Judge>> = {
  linux: (f) => on(f.kernel, (kernel) => {
    if (kernel === '') {
      return wrong('this is neither Linux nor WSL2, and the agents need one of them',
        { say: `On Windows: ${WINDOWS.replace('In', 'in')} It may ask to restart the computer:`, run: 'wslInstall' });
    }
    if (!kernel.endsWith('-Microsoft')) return ok(`Linux ${kernel}`);
    return wrong('this is WSL1, which cannot run the sandbox',
      { say: `${WINDOWS} The name in the next command must be one of these:`, run: 'wslList' },
      { say: `${WINDOWS} It stops this Ubuntu and closes its windows:`, run: 'wslVersion' });
  }),
  systemd: (f) => on(f.systemd, (state) => {
    if (state === 'running' || state === 'degraded') return ok(state);
    if (state === 'starting' || state === 'initializing') return verdict('NOT CHECKED', 'it is still starting. First wait a minute', [{ say: HERE, run: 'again' }]);
    return wrong(state === '' ? 'it does not run, and the token and the lock folders need it' : `its state is "${state}"`, ...SYSTEMD_ON);
  }),
  folder: (f) => on(f.windowsDisk, (bad) => (bad
    ? wrong('it is on a Windows disk, where file modes do not work. Clone it again in your home folder', { say: HERE, run: 'clone' })
    : ok('yes'))),

  git: tool('git'),
  node: (f, me) => on(f.node, ({ version, inPlace }) => {
    if (inPlace && version === me.node) return ok(version);
    return wrong(`the doctor runs on Node ${version}, but the agents need ${me.node} in ~/.nvm/versions/node`, { say: HERE, run: 'node' });
  }),
  pnpm: (f) => {
    const fix: Step = { say: 'In this terminal. It goes into the Node that the agents use, in place of the pnpm that is there, if any:', run: 'pnpm' };
    if (!f.pnpm.got) return f.pnpm.first === 'version' ? verdict('NOT CHECKED', FIRST.version.text, [fix]) : notChecked(f.pnpm.first);
    const { version, want } = f.pnpm.value;
    if (version === null) return missing('it is not installed in the Node that the agents use', fix);
    return version === want ? ok(version) : wrong(`it is ${version}, and package.json asks for ${want}`, fix);
  },
  claude: tool('claude', (v) => ok(v === CLAUDE_TRIED ? v : `${v} (this setup was last tried with ${CLAUDE_TRIED})`)),
  bwrap: tool('bwrap'),
  socat: tool('socat'),
  gh: tool('gh'),
  jq: tool('jq'),
  openssl: tool('openssl'),
  curl: tool('curl', (v) => (atLeast(v, CURL_LEAST) ? ok(v) : wrong(`it is ${v}, and the minter needs ${CURL_LEAST} or later`, ...PROGRAMS.curl))),

  sandbox: (f, me) => on(f.sandbox, ({ starts, appArmor }) => {
    if (starts) return sandboxed(f, me);
    if (!appArmor) return wrong('bubblewrap is there, but the system does not let it start a sandbox', { say: 'In this terminal. It must say "code 0"; if not, its message says why:', run: 'bwrapTry' });
    return wrong('AppArmor does not let bubblewrap start a sandbox', {
      say: 'In this terminal: open the file.', run: 'appArmor',
      put: 'abi <abi/4.0>,\ninclude <tunables/global>\n\nprofile bwrap /usr/bin/bwrap flags=(unconfined) {\n  userns,\n  include if exists <local/bwrap>\n}',
    }, { say: 'Then:', run: 'appArmorReload' });
  }),

  // Only the user settings can switch it on. Whether another file can switch it off is not certain, so none may.
  allowlist: userSetting((s, fix, _, f) => {
    if (s.strictAllowlist !== true) return wrong('strictAllowlist is not on, so Claude Code asks you about other hosts instead of refusing them', fix('Inside "sandbox", inside "network":', '"strictAllowlist": true'));
    return together(f, (_files, all) => {
      const off = all.filter((x) => x.s.strictAllowlist === false);
      return off.length === 0 ? ok('yes') : wrong(has(off, '"strictAllowlist" switched off'), ...off.flatMap((x) => x.fix('Under "sandbox", under "network", delete the line with "strictAllowlist".')));
    });
  }),
  domains: userSetting((s, fix, _, f) => together(f, ({ user }, all) => {
    const list = fix('Inside "sandbox", inside "network". Every project on this computer uses this list:', `"allowedDomains": [${quoted(HOSTS)}]`);
    const count = (n: number, what: string): string => `${String(n)} other${what}${n > 1 ? 's' : ''}`;
    const says = s.missingHosts.length > 0 ? [`missing: ${s.missingHosts.join(', ')}`] : [];
    const steps = s.missingHosts.length > 0 || s.otherHosts > 0 ? [list] : [];
    for (const x of all) {
      if (x.s.otherHosts > 0) {
        says.push(`${count(x.s.otherHosts, '')} in ${x.name} that agents could then reach`);
        if (x !== user) steps.push(...x.fix('Under "sandbox", under "network", delete "allowedDomains" with its list.'));
      }
      if (x.s.otherNetwork > 0) {
        says.push(`${count(x.s.otherNetwork, ' setting')} under "network" in ${x.name}, which can open another way out`);
        steps.push(...x.fix(`Under "sandbox", under "network", keep only these: ${NETWORK_PARTS.join(', ')}.`));
      }
    }
    return says.length === 0 ? ok('yes') : wrong(`the hosts are not right: ${says.join('; ')}`, ...steps);
  })),
  'lock-rules': userSetting((s, fix, me) => {
    if (s.missingLockRules.length === 0) return ok('yes');
    const why = s.foreignLockRules > 0 ? 'the rules are there with another user number' : `${String(s.missingLockRules.length)} of the 2 rules are missing`;
    return wrong(`${why}, so pnpm fails for agents`, fix('Inside "sandbox", inside "filesystem". Keep the other lines of the list:', `"allowWrite": [${quoted(lockRules(me.uid))}]`));
  }),
  hooks: (f) => together(f, ({ project }, all) => {
    const off = all.filter((x) => x.s.disableAllHooks === true);
    if (off.length > 0) return wrong(`${has(off, '"disableAllHooks"')}, which switches the guard off`, ...off.flatMap((x) => x.fix('Delete the line with "disableAllHooks".')));
    const answers = all.filter((x) => x.s.permissionRequest);
    if (answers.length > 0) {
      return wrong(`${has(answers, 'a PermissionRequest hook')}. It can answer a prompt in your place, and the guard would take it for your approval`,
        ...answers.flatMap((x) => x.fix('Delete "PermissionRequest" with all that belongs to it.')));
    }
    // The project's own is the guard. The area "Guard" compares that file with the committed one.
    const before = all.filter((x) => x.s.preToolUse && x !== project);
    if (before.length === 0) return ok('yes');
    return verdict('BY HAND', `${has(before, 'a PreToolUse hook')}, and the doctor cannot know what it answers`,
      before.flatMap((x) => x.fix('Look at each command under "PreToolUse". None of them may answer "allow".')));
  }),
  model: (f) => variables(f, 'modelVariables', 'yes', 'these change which model or effort answers'),

  'guard-copy': (f) => committed(f.guardFiles, [
    { say: 'In this terminal. It shows what is different; find out why before you go on:', run: 'guardDiff' },
    { say: 'Then this brings back the committed files, and deletes the ones that are too many:', run: 'guardBack' },
  ]),
  'guard-settings': (f) => committed(f.settingsFile, SETTINGS_BACK),
  tripwire: (f) => on(f.guard, (g) => (g.tripped ? wrong('it is set: a protected file changed, and agents can only read', ...RESET) : ok('yes'))),
  locks: (f) => on(f.guard, (g) => (g.locks > 0
    ? wrong(`${String(g.locks)} session${g.locks > 1 ? 's are' : ' is'} locked after three denials for the same rule`, ...RESET)
    : ok('yes'))),
  warnings: (f) => on(f.guard, (g) => (g.warnings > 0
    ? wrong(`${String(g.warnings)} warning${g.warnings > 1 ? 's' : ''} that you have not acknowledged`, { say: 'In this terminal. Read them; its last lines have the command that acknowledges them:', run: 'guardStatus' })
    : ok('yes'))),

  key: (f) => on(f.keyFolder, ({ stat, canEnter }) => {
    if (stat === null) return missing("this computer has no key of its own for the agents' App", ...NEW_KEY);
    const bad = problem(stat, { kind: 'folder', uid: 0, gid: 0, mode: 0o700 }) ?? (canEnter ? 'you can open it, and so can any program of yours' : null);
    return bad === null ? ok('it belongs to root') : wrong(`/etc/agency-app: ${bad}`, { say: HERE, run: 'keyFolder' });
  }),
  minter,
  units,
  'token-folder': tokenFolder,
  'token-path': (f) => on(f.guard, (g) => (g.tokenPath
    ? ok('yes')
    : wrong('a settings file points gh at another login', { say: 'In this terminal: open the file, and delete the line with GH_CONFIG_DIR. If there is none, see part 5, Guard.', run: 'localSettings' }))),

  timer: (f) => on(f.timer, (t) => {
    if (!t.loaded) return missing('the timer is not installed (part 6, App identity)', ...MINTER);
    if (t.active === 'active' && t.enabled === 'enabled') return ok('yes, and it starts with the computer');
    return wrong(t.active === 'active' ? 'it runs, but it does not start with the computer' : 'it does not run', { say: HERE, run: 'timerOn' });
  }),
  'token-age': tokenAge,

  'login-variables': (f) => variables(f, 'loginVariables', 'yes', 'with these, agents could push as you'),
  'old-token': (f) => on(f.oldToken, (there) => (there ? wrong('~/.config/gh-agency is still there', { say: HERE, run: 'oldToken' }) : ok('yes'))),
  push: (f) => on(f.pushAddresses, ({ right, other }) => (right > 0 && other === 0
    ? ok('yes')
    : wrong('origin does not push to the HTTPS address of the repository, or a setting of git rewrites it. An SSH address would push with your key',
      { say: HERE, run: 'remote' }, { say: 'If the line stays wrong, open the settings of git in this terminal, and delete each part that starts with [url:', run: 'gitSettings' }))),
  helper: (f) => on(f.helpers, ({ gh, other, settings }) => {
    const set: Step = { say: HERE, run: 'gitLogin' };
    const edit: Step = { say: 'If the line stays wrong: open the settings of git, and delete every other helper, extraHeader and askPass.', run: 'gitSettings' };
    if (settings > 0) return wrong('a setting of git (http extraHeader or core.askPass) carries or asks for a login', { ...edit, say: 'In this terminal: open the settings of git, and delete the lines with extraHeader and askPass.' });
    if (other > 0) return wrong('another helper gives git a login for GitHub, so agents could push as you', set, edit);
    return gh > 0 ? ok('yes') : missing('no helper gives git a login for GitHub, so agents cannot push', set);
  }),

  'lock-folders': (f, me) => on(f.lockFolders, ({ store, dirs }) => {
    if (store === null || dirs === null) {
      const entry = f.lockEntry.got && f.lockEntry.value === 'right';
      return missing('they are not there, so pnpm fails for agents', ...(entry ? [{ say: HERE, run: 'lockFolders' } as Step] : [{ say: HERE, run: 'lockEntry' } as Step, ...LOCK_UNIT]));
    }
    const own = { kind: 'folder', uid: me.uid, mode: 0o700 } as const;
    const bad = problem(store, own) ?? problem(dirs, own);
    return bad === null ? ok('yes') : wrong(`one of them is not right: ${bad}`, { say: HERE, run: 'lockAway' });
  }),
  'lock-start': (f) => on(f.lockEntry, (entry) => {
    const write: Step[] = [{ say: HERE, run: 'lockEntry' }, ...LOCK_UNIT];
    if (entry === 'missing') return missing('nothing creates them when the computer starts', ...write);
    if (entry === 'other') return wrong('~/.config/user-tmpfiles.d/agency-pnpm.conf does not have the two lines', ...write);
    return on(f.lockUnit, (state) => (state === 'enabled' ? ok('yes') : wrong('the entry is there, but systemd does not read it at the start', { say: HERE, run: 'lockUnit' }, { run: 'lockFolders' })));
  }),
  store: (f, me) => on(f.store, ({ stat, filled }) => {
    if (stat === null || !filled) return missing('it is empty or not there', ...INSTALL);
    const bad = stat.kind !== 'folder' ? 'it is not a folder' : stat.uid !== me.uid ? 'it has another owner' : null;
    return bad === null ? ok('yes') : wrong(bad, { say: HERE, run: 'storeOwner' });
  }),
  packages: (f) => on(f.packages, (state) => {
    if (state === 'right') return ok('the ones of pnpm-lock.yaml');
    return state === 'missing' ? missing('they are not installed', ...INSTALL) : wrong('they are not the ones of pnpm-lock.yaml', ...INSTALL);
  }),

  hidden: (f, me) => on(f.open, (open) => {
    if (open.length > 0) return hidden(open, me);
    // Outside the sandbox its list hides nothing.
    const box = sandboxed(f, me);
    return box.mark === 'ok' ? hidden(open, me) : box;
  }),

  name: (f) => on(f.hasName, (set) => (set ? ok('set') : missing('git has no name for your commits', { say: HERE, run: 'nameSet' }))),
  email: (f) => on(f.hasEmail, (set) => (set ? ok('set') : missing('git has no e-mail for your commits', { say: HERE, run: 'emailSet' }))),

  ...Object.fromEntries(TICK.map((_, i) => [`protection-${String(i + 1)}`, protection(i)])),
  'protection-11': ruleset,

  sudo: () => verdict('BY HAND', 'the doctor never calls sudo', [
    { say: 'In this terminal. It must say that a password is required. If it says nothing, any program of yours could read the App\'s key:', run: 'sudoAsks' },
  ]),
};

/** Without systemd, a fix that asks it for something fails. Then the line says so before the fix. */
function systemdFirst(v: Verdict, f: Facts, me: Me): Verdict {
  const needs = v.steps.some((s) => s.run !== undefined && /\bsystemctl |^systemd-tmpfiles /m.test(command(s.run, me)));
  if (!needs || !f.systemd.got || f.systemd.value !== '') return v;
  return { ...v, steps: [{ say: `${FIRST.systemctl.text}. Do what the line on systemd says, and after that:` }, ...v.steps] };
}

/** One line for each check of checks.txt, in its order. */
export function examine(f: Facts, me: Me, areas: readonly Area[]): Line[] {
  return areas.flatMap((area) => area.checks.map(({ id, title }): Line => {
    const judge = JUDGES[id];
    const v = judge === undefined ? verdict('NOT CHECKED', 'the doctor has no code for this check', [{ say: HERE, run: 'again' }]) : judge(f, me);
    return { id, title, area, verdict: systemdFirst(v, f, me) };
  }));
}

// Every command that the machine doctor can tell Manuel to run. It runs none of them.
//
// A command with sudo or credentials, or that downloads and runs something, comes word for word from
// docs/runbooks/machine-setup.md or github-app.md, or it is in NEW. tests/ops/doctor-judge.test.ts
// checks it, for doctor.sh too. {repo}, {node}, {pnpm}, {distro}, {package} and {place} are filled in for this
// computer.
import type { Me } from './types.ts';

/** Word for word from the two runbooks. */
export const FROM_RUNBOOKS = {
  sandboxPrograms: 'sudo apt install bubblewrap socat',
  node: 'nvm install {node}',
  useNode: 'nvm use',
  install: 'pnpm install --frozen-lockfile',
  lockEntry: `mkdir -p ~/.config/user-tmpfiles.d
cat > ~/.config/user-tmpfiles.d/agency-pnpm.conf <<'EOF'
# The two lock folders of pnpm. Agents run in a sandbox that may write inside them but cannot
# create them, and /run/user/<uid> is empty after every start. See agency/docs/runbooks/machine-setup.md
d %t/pnpm-store-operation-locks-%U 0700 - - -
d %t/pnpm-dir-locks-%U 0700 - - -
EOF`,
  lockUnit: 'systemctl --user enable systemd-tmpfiles-setup.service',
  lockFolders: 'systemd-tmpfiles --user --create',
  restartWsl: 'wsl --shutdown',
  fetch: 'cd {repo} && git fetch origin',
  fetchAndShow: 'cd {repo} && git fetch origin && git rev-parse origin/main',
  sudoAsks: 'sudo -k; sudo -n true',
  keyFile: 'PEM=$(ls -t /mnt/c/Users/*/Downloads/lolo-agency-agent.*.private-key.pem 2>/dev/null | head -1); echo "$PEM"',
  keyFolder: 'sudo install -d -m 0700 -o root -g root /etc/agency-app',
  keyStore: `sudo install -m 0400 -o root -g root "$PEM" /etc/agency-app/private-key.pem
sudo ls -l /etc/agency-app`,
  keyPrint: 'sudo openssl rsa -in /etc/agency-app/private-key.pem -pubout -outform DER 2>/dev/null | openssl sha256 -binary | openssl base64',
  keyDelete: 'rm "$PEM"; ls "$PEM"',
  clientId: `read -r -p 'Client ID: ' CID; printf 'CLIENT_ID=%s\\n' "$CID" | sudo tee /etc/agency-app/app.env`,
  minter: `sudo useradd --system --no-create-home --shell /usr/sbin/nologin agency-mint
sudo install -d -m 0755 /usr/local/lib/agency-app
git show origin/main:ops/github-app/mint.sh | sudo tee /usr/local/lib/agency-app/mint.sh >/dev/null
sudo chmod 0755 /usr/local/lib/agency-app/mint.sh
git show origin/main:ops/github-app/agency-gh.service | sudo tee /etc/systemd/system/agency-gh.service >/dev/null
git show origin/main:ops/github-app/agency-gh.timer | sudo tee /etc/systemd/system/agency-gh.timer >/dev/null`,
  dropIn: `sudo install -d /etc/systemd/system/agency-gh.service.d
printf '[Service]\\nGroup=%s\\n' "$(id -gn)" | sudo tee /etc/systemd/system/agency-gh.service.d/group.conf`,
  reload: 'sudo systemctl daemon-reload',
  timerOn: 'sudo systemctl enable --now agency-gh.timer',
  mint: 'sudo systemctl start agency-gh.service',
  journal: `sudo journalctl -u agency-gh.service -n 30 -o short-iso | grep -E 'agency-gh:|Failed'`,
  oldToken: 'rm -r ~/.config/gh-agency; ls ~/.config/gh-agency',
  gitLogin: 'gh auth setup-git',
  protection: 'cd {repo} && node scripts/check-branch-protection.ts Lolo-MindRise/agency',
} as const;

/** NEW: with sudo or credentials, or downloading and running something, and in neither runbook. */
export const NEW = {
  tool: 'sudo apt update && sudo apt install {package}',
  closePlace: 'sudo chmod o-w {place}',
  nvm: 'curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.6/install.sh | bash',
  nodeAway: 'nvm uninstall {node}',
  // --force: without it npm stops with EEXIST where corepack, or something else, already put a pnpm.
  pnpm: 'nvm exec {node} npm install -g --force pnpm@{pnpm}',
  claude: 'curl -fsSL https://claude.ai/install.sh | bash',
  wslInstall: 'wsl --install -d Ubuntu',
  clone: 'git clone https://github.com/Lolo-MindRise/agency.git ~/own/agency',
  wslConf: 'sudo nano /etc/wsl.conf',
  appArmor: 'sudo nano /etc/apparmor.d/bwrap',
  appArmorReload: 'sudo systemctl reload apparmor',
  rootOwns: `sudo chown root:root /usr/local/lib/agency-app /usr/local/lib/agency-app/mint.sh
sudo chown root:root /etc/systemd/system/agency-gh.service /etc/systemd/system/agency-gh.timer
sudo chmod 0755 /usr/local/lib/agency-app /usr/local/lib/agency-app/mint.sh
sudo chmod 0644 /etc/systemd/system/agency-gh.service /etc/systemd/system/agency-gh.timer`,
  revertUnits: 'sudo systemctl revert agency-gh.service agency-gh.timer',
  ghLogin: 'gh auth login --hostname github.com --git-protocol https --web',
  // Any command does: a new gh rewrites its settings, the login file too, the first time it runs.
  ghMigrate: 'gh config get git_protocol',
} as const;

/** The rest: without sudo or credentials, and nothing that downloads and runs something. */
export const PLAIN = {
  goThere: 'cd {repo}',
  names: 'cd {repo} && sh scripts/doctor.sh --names',
  again: 'cd {repo} && sh scripts/doctor.sh',
  closeOwnPlace: 'chmod o-w {place}',
  whereIs: 'type -a {package}',
  wslVersion: 'wsl --set-version {distro} 2',
  wslList: 'wsl --list --verbose',
  bringBack: 'cd {repo} && git restore .nvmrc package.json',
  userSettings: 'mkdir -p ~/.claude && nano ~/.claude/settings.json',
  localSettings: 'cd {repo} && nano .claude/settings.local.json',
  settingsDiff: 'cd {repo} && git diff HEAD -- .claude/settings.json',
  settingsBack: 'git restore --source=HEAD --staged --worktree -- .claude/settings.json',
  guardDiff: 'cd {repo} && git status --short --ignored -- .claude/hooks .claude/agency; git diff HEAD -- .claude/hooks .claude/agency',
  guardBack: 'git restore --source=HEAD --staged --worktree -- .claude/hooks .claude/agency; git clean -fdx -- .claude/hooks .claude/agency',
  guardStatus: 'cd {repo} && nvm use && node core/hooks/guard/cli.ts status',
  guardReset: 'node core/hooks/guard/cli.ts reset',
  systemState: 'systemctl is-system-running; systemctl --failed --no-pager',
  showUnits: 'systemctl cat agency-gh.service agency-gh.timer --no-pager',
  userState: 'systemctl --user is-enabled systemd-tmpfiles-setup.service',
  lockAway: 'ls -ld /run/user/$(id -u)/pnpm-*; chmod 700 /run/user/$(id -u)/pnpm-*',
  lockEntryShow: 'nano ~/.config/user-tmpfiles.d/agency-pnpm.conf',
  storeOwner: 'ls -ld ~/.local/share/pnpm-agency ~/.local/share/pnpm-agency/store',
  findVariable: `grep -lsE '(GH|GITHUB)(_ENTERPRISE)?_TOKEN|GIT_(ASKPASS|CONFIG)|SSH_ASKPASS|ANTHROPIC_|CLAUDE_CODE_|MAX_THINKING' ~/.bashrc ~/.profile ~/.bash_profile ~/.bash_aliases ~/.zshrc /etc/environment /etc/profile.d/*`,
  newShell: 'nano ~/.bashrc',
  remote: `cd {repo} && git remote set-url origin https://github.com/Lolo-MindRise/agency.git
git remote set-url --push origin https://github.com/Lolo-MindRise/agency.git`,
  gitSettings: 'git config --global --edit',
  gitWhere: 'cd {repo} && git config --show-origin --name-only --list',
  gitVersion: 'git --version',
  gitTry: 'cd {repo} && git status',
  bwrapTry: 'bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user --unshare-pid --unshare-net /usr/bin/true; echo "code $?"',
  look: 'ls -ld ~ ~/.claude ~/.config /etc/systemd/system /usr/local/lib /run/user/$(id -u)',
  nameSet: `read -r -p 'Your name: ' N && git config --global user.name "$N"`,
  emailSet: `read -r -p 'Your e-mail: ' E && git config --global user.email "$E"`,
} as const;

const COMMANDS = { ...FROM_RUNBOOKS, ...NEW, ...PLAIN };
export type CommandName = keyof typeof COMMANDS;

/** A path as one word for the shell, with ~ for the home folder. */
export function shellWord(path: string, home: string): string {
  const quote = (s: string): string => (/^[A-Za-z0-9._/-]*$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);
  return path.startsWith(`${home}/`) ? `~/${quote(path.slice(home.length + 1))}` : quote(path);
}

/** The command as it can be pasted on this computer. */
export function command(name: CommandName, me: Pick<Me, 'repo' | 'node' | 'pnpm' | 'distro'>, pkg = '', place = ''): string {
  const values: Record<string, string> = { repo: me.repo, node: me.node, pnpm: me.pnpm, distro: me.distro || 'Ubuntu', package: pkg, place };
  return COMMANDS[name].replace(/\{(repo|node|pnpm|distro|package|place)\}/g, (_, key: string) => values[key] ?? '');
}

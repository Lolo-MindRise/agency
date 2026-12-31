# Runbook: setting up a machine

What a machine needs before Claude Code works in this repository. Manuel runs all of it in his own
terminal. It assumes Linux or WSL2 with systemd.

## 1. Programs

1. **Node 26.15.1 with nvm:** `nvm install 26.15.1`. The nvm default may stay on another version: a
   SessionStart hook puts the version of `.nvmrc` first in each session. In your own terminal, run `nvm use`
   in the repository first.
2. **pnpm 12.30.1** (the `packageManager` field), with corepack or a standalone install.
3. **The sandbox's programs:** `sudo apt install bubblewrap socat`. Without them no session starts
   (`failIfUnavailable`).

## 2. Your user settings

In `~/.claude/settings.json`, outside the repository:

| Setting | Value |
|---|---|
| `sandbox.network.strictAllowlist` | `true` |
| `sandbox.network.allowedDomains` | `registry.npmjs.org`, `github.com`, `api.github.com` |
| `sandbox.filesystem.allowWrite` | `/run/user/<uid>/pnpm-store-operation-locks-<uid>/**` and `/run/user/<uid>/pnpm-dir-locks-<uid>/**`, with the number that `id -u` prints |

## 3. pnpm's lock folders

pnpm keeps its locks in two folders under `/run/user/<uid>`. That place is in memory, so every start of the
computer empties it. The sandbox lets agents write inside the two folders but not create them, so after a
restart an agent's install fails with `ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK`. systemd can create them
at each start. Nothing in the sandbox changes.

Create the file:

```bash
mkdir -p ~/.config/user-tmpfiles.d
cat > ~/.config/user-tmpfiles.d/agency-pnpm.conf <<'EOF'
# The two lock folders of pnpm. Agents run in a sandbox that may write inside them but cannot
# create them, and /run/user/<uid> is empty after every start. See agency/docs/runbooks/machine-setup.md
d %t/pnpm-store-operation-locks-%U 0700 - - -
d %t/pnpm-dir-locks-%U 0700 - - -
EOF
```

`%t` is `/run/user/<uid>` and `%U` is your user number. The last `-` means that systemd never cleans the
folders up while the computer runs.

Switch it on, and create the folders now:

```bash
systemctl --user enable systemd-tmpfiles-setup.service
systemd-tmpfiles --user --create
```

Check it:

```bash
systemctl --user is-enabled systemd-tmpfiles-setup.service
ls -ld /run/user/$(id -u)/pnpm-*
```

> `enabled`, and two folders that start with `drwx------` and belong to you.

The real check is the next start (on WSL: `wsl --shutdown` in Windows, then open a terminal). Do not run pnpm
first, because pnpm outside the sandbox creates the folders itself:

```bash
ls -ld /run/user/$(id -u)/pnpm-*
systemctl --user status systemd-tmpfiles-setup.service
```

> The same two folders, and `Active: active (exited)`.

If they are missing, create them by hand for that day, and look at what the second command says:
`mkdir -m 700 /run/user/$(id -u)/pnpm-store-operation-locks-$(id -u) /run/user/$(id -u)/pnpm-dir-locks-$(id -u)`.

To undo it, delete the file and run `systemctl --user disable systemd-tmpfiles-setup.service`.

## 4. GitHub

Agents use the GitHub App, not your login: [`github-app.md`](github-app.md), part 10. Until its minter is
there, agents can work but not push.

## 5. The repository

1. Clone it, and run `nvm use` and `pnpm install --frozen-lockfile` in it. That fills the store that only this
   repository uses (`~/.local/share/pnpm-agency`, about 510 MB).
2. `node scripts/guard-sync.ts --check` must say that the installed guard matches a fresh build. If it does
   not, run `node scripts/guard-sync.ts`.
3. Start Claude Code in the repository's root and look at `/sandbox` (on), `/hooks` (the guard's entries) and
   `! node -v` (26.15.1).

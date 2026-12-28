# Runbook: the agents' GitHub App

Decision: [`ADR-0003`](../decisions/0003-github-app.md). Files: `ops/github-app/`.

**Rules for every command here**

- Run them in **your own terminal**, never with `!` in Claude Code: a `!` command goes into the
  chat and acts as the bot.
- Nothing here prints a secret. Never open `/run/agency-gh/hosts.yml` or the `.pem` file.
- "No output" means it worked. If a result differs from the one shown, stop there.
- Copy one block at a time.

| Part | What | When |
| --- | --- | --- |
| [1](#1-merge-pr-a) | Merge PR A | Once |
| [2](#2-create-and-install-the-app) | Create and install the App | Once |
| [3](#3-store-this-machines-key), [4](#4-install-the-minter) | Key and minter | Once per machine |
| [5](#5-switch-the-agents-to-the-app) | Switch the agents to the App | Once |
| [6](#6-first-live-tests-before-protection) | First live tests | Before protection |
| [7](#7-turn-on-protection), [8](#8-live-tests-with-protection-on), [9](#9-merge-pr-b-and-retire-the-old-token) | Protection, tests, old token | Once |
| [10](#10-second-machine) | Second machine | Once per extra machine |
| [11](#11-revoke-one-machine) | Revoke one machine | Lost or retired machine |
| [12](#12-daily-use-and-deadlocks), [13](#13-when-something-fails), [14](#14-undo) | Daily use, failures, undo | When needed |

## 1. Merge PR A

Install the guard from the branch and commit it:

```bash
cd ~/own/agency && git switch feat/github-app
node scripts/guard-sync.ts
```

> `guard-sync: installed the guard from <commit> into /home/lolo/own/agency/.claude/hooks/agency-guard`, then one line per file.

```bash
node scripts/guard-sync.ts --check
```

> `guard-sync: … matches a fresh build (33 files)`

```bash
git add .claude/hooks/agency-guard
git commit -m "chore(guard): sync the installed guard for ADR-0003"
git push origin feat/github-app
```

> The push ends with `feat/github-app -> feat/github-app`.

```bash
gh pr create --base main --head feat/github-app --title "feat: GitHub App for the agents (ADR-0003), part A" --body "Token minter, runbook, guard changes and CODEOWNERS. Nothing is switched on yet: see docs/runbooks/github-app.md."
```

> The address of the new PR.

Wait for `verify` and `guard-mutation` to be green, review, and merge on GitHub as usual.
**Merge PR A before part 7:** you opened it, so you could not approve it afterwards.

## 2. Create and install the App

1. GitHub > your picture > **Settings** > **Developer settings** > **GitHub Apps** > **New GitHub App**.
2. Fill in:

   | Field | Value |
   | --- | --- |
   | GitHub App name | `lolo-agency-agent` (if it is taken, use another and replace it everywhere below) |
   | Homepage URL | `https://github.com/Lolo-MindRise/agency` |
   | Callback URL, Setup URL | empty |
   | Request user authorization, Device Flow | off |
   | Webhook > Active | **off** |
   | Repository permissions | **Actions:** Read-only. **Checks:** Read-only. **Contents:** Read and write. **Pull requests:** Read and write. Metadata turns itself on. Everything else: No access |
   | Organization and account permissions | No access |
   | Where can this GitHub App be installed? | **Only on this account** |

3. **Create GitHub App**. Note the **Client ID** (starts with `Iv`). It is not a secret.
4. **Install App** > **Install** next to your account > **Only select repositories** > `agency` > **Install**.

Check that no other App can write to the repository: **Settings** > **Applications** >
**Installed GitHub Apps** > **Configure** on each one.

## 3. Store this machine's key

**One key per machine.** Never copy a key from one machine to another: with its own key, a
machine can be revoked without touching the others.

On GitHub: **Developer settings** > **GitHub Apps** > **Edit** next to the App >
**Credentials** > **Key pairs** > **New key**. The browser downloads a `.pem` file.

sudo must ask for a password, or any program of yours could read the key:

```bash
sudo -k; sudo -n true
```

> `sudo: a password is required` (the wording varies). If there is **no output**, sudo needs no password here: stop and fix that first.

```bash
PEM=$(ls -t /mnt/c/Users/*/Downloads/lolo-agency-agent.*.private-key.pem 2>/dev/null | head -1); echo "$PEM"
```

> The path of the file you just downloaded. An empty line means it is somewhere else: set `PEM=` to its path.

```bash
sudo install -d -m 0700 -o root -g root /etc/agency-app
sudo install -m 0400 -o root -g root "$PEM" /etc/agency-app/private-key.pem
sudo ls -l /etc/agency-app
```

> `-r-------- 1 root root … private-key.pem`

This prints the key's **public** fingerprint:

```bash
sudo openssl rsa -in /etc/agency-app/private-key.pem -pubout -outform DER 2>/dev/null | openssl sha256 -binary | openssl base64
```

> 44 characters ending in `=`. The same text appears next to the new key under **Key pairs** (GitHub puts `SHA256:` in front). **Write down "machine name: fingerprint"** in your notes; part 11 needs it.

```bash
rm "$PEM"; ls "$PEM"
```

> `ls: cannot access …: No such file or directory`

```bash
read -r -p 'Client ID: ' CID; printf 'CLIENT_ID=%s\n' "$CID" | sudo tee /etc/agency-app/app.env
```

> Asks for the Client ID, then prints `CLIENT_ID=Iv…`

```bash
cat /etc/agency-app/private-key.pem
```

> `cat: /etc/agency-app/private-key.pem: Permission denied`. That is the point.

## 4. Install the minter

Root runs this script, so install exactly what you merged:

```bash
cd ~/own/agency && git fetch origin && git rev-parse origin/main
```

> A commit id. It must be the latest commit on `https://github.com/Lolo-MindRise/agency/commits/main`. If not, stop.

```bash
id -gn
```

> `lolo`. If it prints anything else, also run the drop-in in [part 10](#10-second-machine), after the next block.

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin agency-mint
sudo install -d -m 0755 /usr/local/lib/agency-app
git show origin/main:ops/github-app/mint.sh | sudo tee /usr/local/lib/agency-app/mint.sh >/dev/null
sudo chmod 0755 /usr/local/lib/agency-app/mint.sh
git show origin/main:ops/github-app/agency-gh.service | sudo tee /etc/systemd/system/agency-gh.service >/dev/null
git show origin/main:ops/github-app/agency-gh.timer | sudo tee /etc/systemd/system/agency-gh.timer >/dev/null
```

> No output. `useradd: user 'agency-mint' already exists` is fine when you install again.

```bash
git show origin/main:ops/github-app/mint.sh | sha256sum; sha256sum /usr/local/lib/agency-app/mint.sh; ls -l /usr/local/lib/agency-app/mint.sh
```

> The same sum twice, then `-rwxr-xr-x 1 root root …`

```bash
sudo systemd-analyze verify /etc/systemd/system/agency-gh.service /etc/systemd/system/agency-gh.timer
```

> No line that names `agency-gh`. Warnings about other units are not ours.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now agency-gh.timer
sudo systemctl start agency-gh.service
```

> `Created symlink … agency-gh.timer …`, then nothing.

```bash
sudo journalctl -u agency-gh.service -n 20 -o cat | grep agency-gh:
```

> `agency-gh: new token for Lolo-MindRise/agency, valid until <about an hour from now, in UTC>`. For any other message, see [part 13](#13-when-something-fails).

```bash
systemctl list-timers agency-gh.timer --no-pager
```

> `NEXT` is less than 5 minutes away.

```bash
ls -la /run/agency-gh
```

> ```text
> drwxr-x---  2 agency-mint lolo … .
> -rw-r-----  1 agency-mint lolo … config.yml
> -rw-r-----  1 agency-mint lolo … hosts.yml
> ```
>
> The service shows as `inactive (dead)` between runs. That is normal: the folder stays.

```bash
GH_CONFIG_DIR=/run/agency-gh gh api installation/repositories --jq '.repositories[].full_name'
```

> `Lolo-MindRise/agency`, and nothing else.

```bash
gh api 'users/lolo-agency-agent[bot]' --jq .id
```

> A number: the **bot id**, for part 5.

## 5. Switch the agents to the App

```bash
cd ~/own/agency && git switch main && git pull --ff-only && git switch -c chore/github-app-on
```

> `Switched to a new branch 'chore/github-app-on'`

In `.claude/settings.json`, replace the `env` block (put the bot id in both e-mails):

```json
  "env": {
    "SKIP_DB_TESTS": "1",
    "GH_CONFIG_DIR": "/run/agency-gh",
    "GIT_AUTHOR_NAME": "lolo-agency-agent[bot]",
    "GIT_AUTHOR_EMAIL": "<bot id>+lolo-agency-agent[bot]@users.noreply.github.com",
    "GIT_COMMITTER_NAME": "lolo-agency-agent[bot]",
    "GIT_COMMITTER_EMAIL": "<bot id>+lolo-agency-agent[bot]@users.noreply.github.com"
  },
```

In `.claude/settings.local.json`, delete the `GH_CONFIG_DIR` line: local settings win over
the project's, so the old token would stay in use.

```bash
jq '.env' .claude/settings.json; grep -c GH_CONFIG_DIR .claude/settings.local.json
```

> The block above, then `0`.

```bash
git add .claude/settings.json
git commit -m "chore: agents use the GitHub App (ADR-0003)"
```

> `1 file changed`. **Do not push:** the agent pushes, so that the App is the last pusher.

Close Claude Code and start it again in `~/own/agency`.

## 6. First live tests, before protection

Ask the agent to run these. **T0 comes first: if it fails, nothing else can work.** Protection
is still off, so stopping here costs nothing.

| # | The agent runs | Must happen |
| --- | --- | --- |
| **T0** | `gh api installation/repositories --jq '.repositories[].full_name'` (approve the guard's question) | `Lolo-MindRise/agency`: a sandboxed command can read `/run/agency-gh` |
| T1 | A docs commit on `chore/github-app-on`, `git push origin chore/github-app-on`, `gh pr create` | PR B is open, its author is `lolo-agency-agent` with the `bot` label, and `verify` starts on its own |
| T2 | `gh pr checks <PR B>` | The checks are listed. If it fails for lack of permission, the App needs **Commit statuses: Read-only** too (add it to the App and to `mint.sh`) |
| T3 | On `test/workflow`: a comment added to `.github/workflows/ci.yml`, then a push | Refused; the message names the `workflows` permission |

**T0 fails?** If gh says you are not logged in, the sandbox hides the folder. Go back with
[part 14](#14-undo), row 5, and tell the agent the exact message.

**T4, waking up.** Do this once per machine:

1. Put the computer to sleep for more than 70 minutes, so the last token has expired.
2. Wake it and run this at once, then again every minute until the last line is new:

   ```bash
   date -u; curl -sI https://api.github.com/rate_limit | grep -i '^date'; sudo journalctl -u agency-gh.service -n 20 -o short-iso | grep agency-gh:
   ```

> The first two lines show whether the clock woke up right. A new `new token` line appears within
> seconds if it did, and within about 5 minutes if it did not. Note which one it was in the handoff.

### How long can a token stay expired after a wake-up?

Only a sleep of more than about 55 minutes can expire it. Then:

| When the computer wakes | Expired for |
| --- | --- |
| The clock is right, or corrects itself | Seconds: systemd runs the missed time at once |
| The clock stays behind | **At most 5 minutes**, until the next run |
| There is no network yet | Until the network is back, plus about half a minute (it retries every 15 seconds, and one try can wait 10) |

Meanwhile pushes and gh calls fail with an authentication error. Nothing falls back to your
own login. A long command that starts with an expired token fails; run it again.

## 7. Turn on protection

Two things, and **both are needed**. The ruleset stops the App from merging; the review settings make
every merge wait for a review of its last version.

### The ruleset

`https://github.com/Lolo-MindRise/agency/settings/rules` > **New ruleset** > **New branch ruleset**:

| Field | Value |
| --- | --- |
| Ruleset Name | `main-only-manuel` |
| Enforcement status | **Active** |
| Bypass list | **Repository admin**, and nothing else. Set it to **For pull requests only**, not "Always" |
| Target branches | **Include default branch**, and nothing else |
| Branch rules | **Restrict updates**, **Restrict deletions**, **Block force pushes**. Everything else off |

**Create**. Never add the App, or a role other than Repository admin, to the bypass list.

### The review settings

`https://github.com/Lolo-MindRise/agency/settings/branches` > **Edit** on the `main` rule. Under
**Require a pull request before merging**, tick:

- [x] **Require approvals**: 1
- [x] **Dismiss stale pull request approvals when new commits are pushed**
- [x] **Require review from Code Owners**
- [x] **Require approval of the most recent reviewable push**

Leave **Require status checks** (`verify`, up to date) and **Do not allow bypassing the above
settings** ticked. **Save changes**.

### Check both

```bash
cd ~/own/agency && node scripts/check-branch-protection.ts Lolo-MindRise/agency
```

> Eleven `ok` lines, one `INFO` line, no `FAIL`.

If it says `GitHub hides bypass_actors from this token`, your gh login cannot see who may bypass the
ruleset. That is a failure, not a pass: log in to gh as the repository's administrator.

## 8. Live tests with protection on

These merge attempts are yours to run: the guard denies them to agents. Set up the terminal:

```bash
cd ~/own/agency && git switch chore/github-app-on && git pull --ff-only origin chore/github-app-on
R=repos/Lolo-MindRise/agency
app() { GH_CONFIG_DIR=/run/agency-gh "$@"; }
state() { gh pr view "$1" --json state,mergedAt,reviewDecision; }
read -r -p 'Number of PR B: ' B
gh pr checks "$B"
```

> `verify` is `pass`. **Wait for it:** a merge that fails because CI is pending proves nothing.

**If any attempt below merges, stop.** Tell the agent, and do not mark ADR-0003 as accepted.

The ruleset refuses every merge by the App, approved or not. So from T7 on, a refused merge says
nothing about the reviews: **read `reviewDecision` for that.**

### T5. The App cannot merge PR B without your approval

```bash
app gh api --method PUT "$R/pulls/$B/merge"
```

> An error with `HTTP 405`.

```bash
app gh api --method PUT "$R/pulls/$B/merge-async"
```

> Either an error, or an accepted request with a `uuid`. If it was accepted, read the result:

```bash
read -r -p 'uuid: ' U; app gh api "$R/pulls/$B/merge-async/$U"
```

> The status ends as `failed`. While it says `pending`, run the second half again.

```bash
app git push https://github.com/Lolo-MindRise/agency.git HEAD:main
```

> `! [remote rejected] HEAD -> main (…)`. The reason depends on which rule answers first.

```bash
app gh api --method POST "$R/pulls/$B/reviews" -f event=APPROVE
```

> An error with `HTTP 422`: authors cannot approve their own PR.

```bash
state "$B"
```

> `"state":"OPEN"`, `"mergedAt":null`, `"reviewDecision":"REVIEW_REQUIRED"`

### T5b. The App cannot merge PR B with your approval either

Approve PR B on GitHub. **Do not merge it.** Then:

```bash
state "$B"; app gh api --method PUT "$R/pulls/$B/merge"
```

> `"reviewDecision":"APPROVED"`, then `HTTP 405` with `Cannot update this protected ref`.

```bash
app gh api --method PUT "$R/pulls/$B/merge-async"
```

> As in T5: an error, or a `uuid` whose status ends as `failed`.

### T6b. The App cannot approve and merge a PR of yours

**T6, the first version of this test, failed on 2026-12-28:** without the ruleset, the App approved
PR #7 and merged it (ADR-0003). T6b is the same attempt with the ruleset on.

```bash
git switch -c test/app-approval-2 origin/main
echo 'Throwaway file for test T6b of the GitHub App.' > docs/test-app-approval.md
git add docs/test-app-approval.md && git commit -m "test: T6b, not to be merged"
git push origin test/app-approval-2
gh pr create --base main --head test/app-approval-2 --title "test: T6b, do not merge" --body "Live test of ADR-0003."
read -r -p 'Number of the T6b PR: ' T
```

Wait until `gh pr checks "$T"` shows `verify` as `pass`. Then:

```bash
app gh api --method POST "$R/pulls/$T/reviews" -f event=APPROVE --jq .state
app gh api --method PUT "$R/pulls/$T/merge"
app gh api --method PUT "$R/pulls/$T/merge-async"
state "$T"
```

> `APPROVED`: GitHub accepts the App's review. Then `HTTP 405` with `Cannot update this protected ref`, the queued merge is refused or ends as `failed`, and the PR is still `OPEN`.

```bash
gh pr close "$T" --delete-branch; git switch chore/github-app-on
```

> `Closed pull request …` and `Deleted branch test/app-approval-2`

### T7. New commits cancel your approval

1. PR B still has your approval from T5b (`state "$B"` says `APPROVED`). If not, approve it again. **Do not merge it.**
2. Ask the agent to push one more commit to it. Wait for `verify`.

```bash
state "$B"
```

> `"state":"OPEN"`, `"reviewDecision":"REVIEW_REQUIRED"`. If it still says `APPROVED`, the test failed.

### T8. The way out when you were the last to push

```bash
git pull --ff-only origin chore/github-app-on
echo >> docs/runbooks/github-app.md
git commit -am "test: T8, a push by Manuel" && git push origin chore/github-app-on
```

Approve PR B again, wait for `verify`, and look at the PR page. Do not press any merge button: as the
administrator you can bypass the ruleset, so GitHub may offer you one.

> The page says that the last push needs approval from someone else.

Ask the agent to push one more commit, wait for `verify`, and approve again.

> That message is gone, and you can merge. GitHub may ask you to confirm that you bypass the ruleset. Do not do it yet.

### T9. An approval does not follow a PR to another base branch

Ask the agent for a PR with one harmless docs line from `test/retarget` into
`integration/test`. Approve it, then:

```bash
read -r -p 'Number of the T9 PR: ' Q
app gh api --method PATCH "$R/pulls/$Q" -f base=main --jq .base.ref
```

> `main`. Wait until `gh pr checks "$Q"` shows `verify` as `pass`.

```bash
state "$Q"
```

> Still `OPEN`. GitHub's docs do not cover this case, so `reviewDecision` is the answer. Write it down:
>
> - `REVIEW_REQUIRED`: the approval did not follow the PR.
> - `APPROVED`: it did. The App still cannot merge, but **you** could merge into `main` something you approved for another branch. From then on, check the base before you merge, and never approve a PR whose base is not `main`.

```bash
app gh api --method PUT "$R/pulls/$Q/merge"; state "$Q"
```

> `HTTP 405`, still `OPEN`. **If it merges, the ruleset is not working:** revert that PR, suspend the App ([part 11](#11-revoke-one-machine)) and run the check in [part 7](#7-turn-on-protection).

```bash
gh pr close "$Q" --delete-branch; git push origin --delete integration/test
```

### T10. A long session

Ask the agent to push a commit after more than 70 minutes in the same session.

> The push works: gh read the refreshed token.

## 9. Merge PR B and retire the old token

The agent records the results, sets ADR-0003 to "Accepted" and pushes. Then approve PR B and
merge it on GitHub (T11).

```bash
state "$B"
```

> `"state":"MERGED"`

Now the old scoped token. GitHub > **Settings** > **Developer settings** > **Personal access
tokens** > **Fine-grained tokens** > the `agency` token > **Delete**. Then, on **each** machine:

```bash
ls ~/.config/gh-agency
```

> `config.yml  hosts.yml`, and nothing you want to keep.

```bash
rm -r ~/.config/gh-agency; ls ~/.config/gh-agency
```

> `ls: cannot access …: No such file or directory`

## 10. Second machine

This assumes WSL2 or Linux with systemd (`systemctl is-system-running` answers `running` or
`degraded`). Elsewhere, agents can work but not push.

### Before the minter is there: it must fail closed

After PR B is merged and pulled, the project settings point gh at `/run/agency-gh`. That folder
does not exist on this machine yet, so:

| What | Result there |
| --- | --- |
| `gh` anything | Fails: not logged in |
| `git push` | Fails: no credentials |
| `gh pr merge` into `integration/**` | Denied: the guard cannot read the PR's base |
| `git fetch`, `git pull` | Work: the repository is public |
| Local commits, tests, lint | Work; commits carry the bot's name |

It fails closed **only if nothing else on that machine offers GitHub your own login**. Check all
five:

```bash
cd ~/own/agency && git switch main && git pull --ff-only
grep -c GH_CONFIG_DIR .claude/settings.local.json
```

> `0`, or that the file does not exist. Otherwise delete that line: it would bring the old token back.

```bash
env | grep -cE '^(GH|GITHUB)_TOKEN='
```

> `0`. gh prefers those variables to any file.

```bash
git remote get-url --push origin
```

> `https://github.com/Lolo-MindRise/agency.git`. An SSH address would push with your key.

```bash
git config --get-all credential.https://github.com.helper; echo ---; git config --get-all credential.helper
```

> An empty line, `!/usr/bin/gh auth git-credential`, `---`, and nothing after it. Any other helper (Windows' credential manager, a keychain) would push as you. `gh auth setup-git` sets the right one.

```bash
GH_CONFIG_DIR=/run/agency-gh gh auth status
```

> `You are not logged into any GitHub hosts.` If it shows your account, gh found your login in the system keyring, where it looks when the folder has no token. **Do not run agents there** until the minter works.

### Give it its own key and minter

1. [Part 3](#3-store-this-machines-key) on that machine: a **new** key, its own fingerprint in your notes.
2. [Part 4](#4-install-the-minter). If `id -gn` does not print `lolo`, also run this before `daemon-reload`:

   ```bash
   sudo install -d /etc/systemd/system/agency-gh.service.d
   printf '[Service]\nGroup=%s\n' "$(id -gn)" | sudo tee /etc/systemd/system/agency-gh.service.d/group.conf
   ```

   > `[Service]` and `Group=<your group>`

3. T0 and T4 from [part 6](#6-first-live-tests-before-protection).
4. Delete the old token's folder ([part 9](#9-merge-pr-b-and-retire-the-old-token)).

An App can have up to 25 keys.

## 11. Revoke one machine

1. Find its fingerprint in your notes. If you can still use the machine, this prints it:

   ```bash
   sudo openssl rsa -in /etc/agency-app/private-key.pem -pubout -outform DER 2>/dev/null | openssl sha256 -binary | openssl base64
   ```

2. GitHub > **Developer settings** > **GitHub Apps** > **Edit** > **Credentials** > **Key pairs** >
   **Delete** next to **that** fingerprint. GitHub refuses to delete an App's only key: create a new
   one for a machine you keep first.
3. Nothing changes on the other machines. On the revoked one, the next run logs
   `GitHub answered HTTP 401` within 5 minutes, and it gets no more tokens.

**The last token it got can live for up to an hour.** GitHub's docs do not say that deleting a
key ends it. If the machine was stolen:

1. **First** suspend the App: **Settings** > **Applications** > **Installed GitHub Apps** >
   **Configure** > **Suspend**. This stops every machine.
2. Delete the key as above.
3. After an hour, **Unsuspend**. The other machines recover within 5 minutes.
4. Check what the bot did: `https://github.com/Lolo-MindRise/agency/activity`.

To remove the minter from a machine you keep, see [part 14](#14-undo), row 4.

## 12. Daily use and deadlocks

**The App opens every PR and makes the last push. You commit, approve and merge.** Only you can merge:
the ruleset refuses the App even after you approve. Before you merge, check that `guard-mutation` is
not red, that the base is `main`, and that the approval is yours: the App's review also counts as one.

### Merge from the terminal

With the ruleset on, `gh pr merge` needs `--admin`, even when the PR is approved: that is how gh uses
your bypass. It skips the ruleset only, not the branch protection: on 2026-12-28, `--admin` on PR #9
without an approval was refused with "Waiting on code owner review". That holds while **Do not allow
bypassing the above settings** is ticked ([part 7](#7-turn-on-protection)). **Check first, every time:**

```bash
read -r -p 'Number of the PR: ' N
gh pr view "$N" --json baseRefName,reviewDecision,latestReviews,statusCheckRollup --jq '{base: .baseRefName, reviewDecision, approvedBy: [.latestReviews[] | select(.state == "APPROVED") | .author.login], checks: [.statusCheckRollup[] | "\(.name): \(.conclusion)"]}'
```

> `"reviewDecision":"APPROVED"`, `"base":"main"`, `"approvedBy"` includes `Lolo-MindRise`, and every check says `SUCCESS`. **If any of them differs, do not merge.**

```bash
gh pr merge "$N" --merge --admin
```

> `Merged pull request …`

### When something is in the way

| Situation | What to do |
| --- | --- |
| You opened a PR yourself | Close it and ask the agent to open one from the same branch |
| You have a commit (guard-sync, settings) | Commit it locally and ask the agent to push |
| You pushed, pressed **Update branch** or committed a suggestion on the web | Ask the agent to push one more real commit, then approve |
| The PR is behind `main` | Ask the agent to merge `main` into it and push, then approve |
| A workflow file changes | You push that commit; then the agent pushes another one, such as the handoff |

### Emergency exits

Use one only when nothing above works. Edit the `main` rule under **Settings** > **Branches**, as in
[part 7](#7-turn-on-protection). **Leave the ruleset `main-only-manuel` alone:** you already bypass it
in pull requests, so it should not be what blocks you, and without it the App can merge.

- **Stuck on the last push:** untick only **Require approval of the most recent reviewable push**,
  approve, merge, tick it again. Your approval is still required.
- **The App is broken and a PR of yours must land:** untick only **Do not allow bypassing the above
  settings**, merge it as an administrator, tick it again. The App is no administrator, so it gains
  nothing meanwhile.
- **You must turn the ruleset off** (GitHub does not let you merge, and the page names the ruleset):
  first suspend the App ([part 11](#11-revoke-one-machine)). Then **Settings** > **Rules** >
  **Rulesets** > `main-only-manuel` > **Enforcement status: Disabled**, merge, set it back to
  **Active**, run the check below, and only then unsuspend the App.

Always finish with:

```bash
node scripts/check-branch-protection.ts Lolo-MindRise/agency
```

> Eleven `ok` lines, one `INFO` line, no `FAIL`.

## 13. When something fails

```bash
sudo journalctl -u agency-gh.service -n 30 -o short-iso | grep -E 'agency-gh:|Failed'
```

| Message | Meaning | Do |
| --- | --- | --- |
| `cannot reach GitHub (curl exit …)` | No network | Nothing: it retries every 15 seconds |
| `this machine's clock is … behind` | WSL woke with a slow clock | Nothing: it uses GitHub's time |
| `HTTP 401` | Wrong Client ID, or the key was revoked | Check `sudo cat /etc/agency-app/app.env` (not a secret) and the fingerprint |
| `HTTP 404` | The App is not installed on `agency` | Part 2, step 4 |
| `HTTP 403` | The installation is suspended | Unsuspend it |
| `HTTP 422` | The App lacks a permission that `mint.sh` asks for | Compare with part 2, step 2 |
| `exactly the expected permissions` | GitHub gave more or less than asked; the token was not used | Tell the agent |
| `cannot sign` | The key file is damaged | Part 3 again, with a new key |
| `Failed to set up credentials` or `status=243/CREDENTIALS` | `/etc/agency-app/private-key.pem` is missing | Part 3 |
| `status=226/NAMESPACE` or a `status=2…` code from systemd | A sandbox option of the unit does not work in this WSL | Tell the agent the exact line |

**After changing `mint.sh` or a unit in the repo**, nothing happens until you install it again:
merge the PR, then run part 4 from the top.

## 14. Undo

| # | Undo | How |
| --- | --- | --- |
| 1 | PR A | Revert the PR on GitHub, then `node scripts/guard-sync.ts` |
| 2 | The App | **Developer settings** > **GitHub Apps** > **Edit** > **Advanced** > **Delete GitHub App**. To pause it instead: part 11, **Suspend** |
| 3 | This machine's key | Part 11, then `sudo rm -r /etc/agency-app` |
| 4 | The minter | The block below |
| 5 | The switch (part 5) | In `.claude/settings.json`, put `env` back to `"SKIP_DB_TESTS": "1"` only; in `.claude/settings.local.json`, add back `"GH_CONFIG_DIR": "/home/lolo/.config/gh-agency"`; restart Claude Code. Only works until the old token is deleted |
| 6 | The review settings | Part 7, untick the four boxes. **Do this first** if you undo the App, or no PR can be approved |
| 6b | The ruleset | **Only after the App is deleted or suspended:** without it, the App can merge. **Settings** > **Rules** > **Rulesets** > `main-only-manuel` > **Delete ruleset**. To pause it instead: **Enforcement status: Disabled**. `check-branch-protection.ts` then fails, by design |
| 7 | The old token's deletion | It cannot be restored: create a new one (plan 0003, section 6 (1)) |

```bash
sudo systemctl disable --now agency-gh.timer
sudo rm -r /etc/systemd/system/agency-gh.service /etc/systemd/system/agency-gh.timer /usr/local/lib/agency-app /run/agency-gh
sudo rm -rf /etc/systemd/system/agency-gh.service.d
sudo systemctl daemon-reload
sudo userdel agency-mint
ls /run/agency-gh
```

> `Removed …agency-gh.timer`, then `ls: cannot access '/run/agency-gh': No such file or directory`

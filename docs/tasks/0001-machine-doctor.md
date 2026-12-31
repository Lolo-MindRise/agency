# Task 0001: The machine doctor

<!-- Only the orchestrator writes this file. The repository is public: nothing private here. -->

| | |
| --- | --- |
| Branch | `feat/machine-doctor`. Task 0002, the installation guide, follows on it. One PR for both (PR B of plan 0004) |
| Risk, writer | **High: the one named exception of 3a-1** (D53); `implementer` |
| Brief approved | 2026-12-31 11:41 UTC, by Manuel, with one addition to criterion 2 |
| **Next step** | Stopped for the day on 2026-12-31, after round 2 was written. Next: the gates of round 2, run by the orchestrator, then a new reviewer for `ac66324` to `aa9ad30`. No agent is running |

**The doctor must not run on a real computer** until the security review below is done and its result is in this record.

## Brief

**Goal.** Manuel runs `sh scripts/doctor.sh` in his own terminal, on this computer or on a new one (his home PC, Windows
with WSL). He reads what is right, what is not, and how to fix it, without asking anybody. It is plan 0004, section 8,
which holds except where this brief says otherwise.

**Why high risk, and why here.** Manuel runs this code outside the sandbox, on computers with his logins and the App's
key. High-risk tasks do not use this flow until 3a-2. ADR-0004 names the machine doctor as the only exception: normal
flow, plus a separate security review in its own session (Opus 4.8, xhigh) before he runs it for the first time.

**Files.** `scripts/doctor.sh`, `scripts/doctor.ts` (parts of it may go in `scripts/doctor/`), `tests/ops/doctor*.test.ts`.
In `scripts/check-branch-protection.ts`, only what is needed to reuse its code; its own output stays the same.

**Out.** The guide (task 0002), any option that fixes something, native Windows or macOS, new dependencies, `package.json`,
CI, `.claude/`, `core/`, and the runbooks.

### Acceptance criteria

**What Manuel reads**

1. One line per check, with the marks of the plan: `ok`, `MISSING`, `WRONG`, `BY HAND`, `NOT CHECKED`. Every check of the
   plan's table is there, grouped by its 13 areas, in that order.
2. Every line that is not `ok` says, in plain words, **what is wrong, the exact command that fixes it, and the part of the
   guide.** The command can be pasted as it is on that computer: its user number, group and folder, not this one's. When the
   fix is an edit, it gives the command that opens the file and the exact text to put in. `BY HAND` says what to run and
   what must appear. `NOT CHECKED` says what has to be fixed first. **When a fix has to be run somewhere other than this
   Ubuntu terminal, such as PowerShell in Windows, or needs WSL to restart, the line says so before the command.**
3. The parts of the guide are the 13 area names of the plan's table, numbered 1 to 13, in `docs/runbooks/new-computer.md`.
   They are in one list in the code, which task 0002 turns into the guide's headings.
4. It ends with a count per mark and with the first thing to do next. Exit code 0 only when there is no `MISSING`, `WRONG`
   or `NOT CHECKED`. `BY HAND` does not change the code, but it is counted and never called ok.
5. On a new computer without Node, git or gh, it still runs to the end: what it cannot look at is `NOT CHECKED`.
6. Fix commands come word for word from `machine-setup.md` or `github-app.md` wherever those have one. **Any command with
   sudo or credentials, or that downloads and runs something, that is not in them is in one list named as new.** A test
   fails if such a command is in neither place. The PR shows that list.

**It never opens, prints or copies a secret**

7. For keys, tokens and logins it looks only at existence, owner, mode, size and date, and never opens the file: the App's
   key, `/run/agency-gh`, gh's, Claude's, SSH's and npm's logins, `.git-credentials`, `.env` files. It never runs
   `gh auth token` or `gh auth status`, and never asks for sudo.
8. Some places it must read can hold a secret: the user settings, `settings.local.json`, git's settings (credential
   helpers, addresses, extra headers) and the environment. There it looks only at the names and keys it needs. **No value
   from them reaches the output, not even in an error message** (`JSON.parse` quotes the text it fails on).
9. Private folders are shown as a number. Only `--names` shows them, and only on the screen.
10. Text that comes from outside (folder names, answers from GitHub, the guard's status) is printed without control
    characters.

**It never changes anything, not even indirectly**

11. It writes no file, not even a temporary one (some shells make one for a here-document), and starts no program that
    writes. It never calls `sudo`, `git fetch`, an install, or a `systemctl` verb that changes something. Known traps:
    - **pnpm** outside the sandbox creates its lock folders and can download another version of itself. **Claude Code** may
      also write when it starts. Their versions are read from the installed files, without running them.
    - **git** refreshes its index, can start a file watcher and can fetch missing objects: no optional locks,
      `core.fsmonitor` off, no lazy fetch.
    - **gh** looks for updates and notes it in a file: that is switched off. It is called only with `api --method GET`.
12. All programs start through one function with a fixed list of programs and arguments. A test checks that list, and that
    nothing else in the code can start a program, write a file or open a connection.
13. It refuses to run inside Claude Code, before it looks at anything, and says to use a terminal.

**It never says ok for what it did not see**

14. A check that fails, gets no answer or gets one it does not understand is `NOT CHECKED` or `WRONG`, never `ok`.
    Programs that can hang have a time limit.
15. The minter and units are compared with `main` as GitHub has it. If the local copy of `main` is behind or GitHub does not
    answer, the line is `NOT CHECKED` with `git fetch origin` as the fix; the doctor does not fetch.
16. What systemd really uses counts, drop-ins included. The only one allowed is the `Group=` of `github-app.md`, part 10.
17. On WSL, a tool that comes from Windows (a path under `/mnt/`) is `WRONG`. Node and pnpm must be where the session hook
    looks for them: `~/.nvm/versions/node/v<.nvmrc>/bin`. The version active in Manuel's terminal does not matter.
18. **Private folders.** Everything directly in the home folder counts, files too. An entry is fine when both the
    sandbox's list and the `Read` rules hide it, or when its name is on a short list of known harmless ones, which holds
    only names of common programs. When only one of the two hides it, it is open. A folder that contains this repository, or
    that is only partly hidden, is not fine as a whole: the same rule applies to what is directly inside it.
19. In the user settings, a `PermissionRequest` hook is `WRONG`. A `PreToolUse` hook there is `BY HAND`: the doctor cannot
    know what it answers.

**How it is built**

20. One part collects facts, another judges them. **Each check has a test case that passes and one that fails,** and one
    where its fact could not be collected.
21. `doctor.sh` is plain POSIX shell. `doctor.ts` and all it loads import only Node's own modules and files of this
    repository, so it works before `pnpm install`.
22. Lint, typecheck and `pnpm test:ops` pass, and no existing test is weakened.

### How it is checked

- **By tests,** `pnpm test:ops`, also in CI. Judging is tested with invented facts and starts no program. The two traps of
  the plan, pnpm and git's index, each have a test, with a case that shows the test would notice the change.
- **One difference from the plan,** which says that the tests start no program: `doctor.sh` and the "changes nothing" tests
  need real ones. They may start only `sh`, `node` and `git`, with everything else replaced by stubs, in an invented home
  folder and repository.
- **No agent runs the doctor on the real computer,** nor removes the variable that shows it is inside Claude Code to get
  past criterion 13. Only a test may do that, in its invented home.
- **By Manuel:** the first run, step 3 below.

### Steps, in this order

1. **Build and review,** at most 3 rounds. The writer commits after each area or trap, so that a shutdown loses minutes.
2. **Security review, before Manuel runs the doctor for the first time.** Manuel starts it (next section). High and Medium
   findings go to a new round if one is left, otherwise to him. After any change to the doctor, the change is reviewed the
   same way before he runs it again. If the model's safeguards stop the review, it is "not done": no run and no PR.
3. **First run,** by Manuel on this computer, at the reviewed commit. He compares the result with what he knows of the
   computer, and says what was hard to understand. He shares only what he wants to: the record gets no private names.
4. The writers' handovers and the numbers go into this record. Then task 0002, with its own record and brief. If it needs a
   change in the doctor, step 2 applies again.
5. The PR, for both tasks. The home PC is the field test, after the merge, and only when the doctor finds no open private
   folder there (D50).

### The security review

In a terminal of its own, with no other Claude Code session open in this repository:

```bash
cd ~/own/agency && claude --model claude-opus-4-8 --effort xhigh --settings ops/metrics/event-log.json
```

Then paste:

> Security review of the machine doctor. Read docs/tasks/0001-machine-doctor.md and review the code on this branch against
> criteria 6 to 19. The question: can it show, copy or open a secret, change anything, run something unexpected, or say ok
> when it is not? Consider a hostile folder name, setting, PATH, git configuration or answer from GitHub. Do not run the
> doctor and change nothing. Read the code before the findings in the record. Report the commit you reviewed, findings with
> severity, file, line and how each fails, a verdict per criterion, and what you did not look at.

Manuel brings the report to the orchestrator, who writes the result here:

| Commit | Model | Result |
| --- | --- | --- |
| | | **Not done** |

### If the computer is shut down in the middle

This is expected: one of the two tasks must survive a real shutdown (plan 0004, section 7). Nothing special is needed
before it. Afterwards:

1. Start Claude Code once **before** pulling `main` or changing settings:
   `claude --model claude-opus-5-6 --effort high --settings ops/metrics/event-log.json`
2. Type `/task continue docs/tasks/0001-machine-doctor.md`.

The new session goes on from this record, the commits and the unfinished files. The agent that was cut off is not
continued. The shutdown gets its own row under "Steps", with what was lost.

## Decisions

- 2026-12-31, Manuel: the writer is `implementer`; the security review comes before his first run; task 0002 goes on the
  same branch with `implementer-light`; new commands with sudo or credentials are marked in the PR.
- 2026-12-31, Manuel, when he approved the brief: a fix that runs outside the Ubuntu terminal, or needs WSL to restart, says
  so before the command (criterion 2).
- 2026-12-31, proposed by the orchestrator and approved by Manuel with the brief:
  - `NOT CHECKED` also gives an exit code other than 0 (criterion 4).
  - The private folder check covers files, what is next to this repository, and the inside of partly hidden folders
    (criterion 18). The plan says only "every folder in the home folder".
  - The tests of the shell part and of "changes nothing" start `sh`, `node` and `git`. The plan says none.
  - The security review and the first run come before the guide is written, so that the guide describes what he saw.
- 2026-12-31, orchestrator, after review 1:
  - **Finding 2, scope.** The brief names only the user settings, but criterion 14 forbids a false `ok`. So the checks on the
    sandbox, hosts, hooks and private folders judge what really applies in this repository: the user settings, the
    project's and `settings.local.json` together. The doctor already reads all three. A switch that turns off the sandbox
    or the hooks is `WRONG`, with the file named. No new area; a new check only if no present one fits.
  - **Criterion 11 is "not verified"** beyond finding 3, because the tests replace gh, systemctl and bubblewrap with stubs,
    and agents cannot run the real ones here. Manuel's first run closes it: right after it, he lists the files that
    changed in those minutes. The orchestrator gives him the command then.

## Steps

Times in UTC. "Waiting" is time spent waiting for Manuel.

| Round | Step | Start | End | Waiting | Commit | Model that answered | Tokens | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| – | brief | 2026-12-31 11:36 | 11:41 | 2 min | `8dd1281` | `claude-opus-5-6` | | Approved with one addition |
| 1 | write | 2026-12-31 11:42 | 12:42 | | `1ac3231` | `claude-opus-5-6` | 107,068 | Done; writer `ab2e9b4913b3b20e4` |
| 1 | gates | 2026-12-31 12:43 | 12:44 | | `1ac3231` | – | | Pass, run by the orchestrator: lint, typecheck, `test:ops` 432 of 432, `test:policy` 79 of 79 |
| 1 | review | 2026-12-31 12:44 | 12:55 | | `ac66324` to `1ac3231` | `claude-opus-5-6` | 191,239 | 0 High, 3 Medium, 7 Low. Criteria 14 and 18 not met, 11 not verified, the others met. The repository is as before |
| 2 | write | 2026-12-31 12:58 | 13:09 | | `aa9ad30` | `claude-opus-5-6` | 285,947 | Done; writer `a26176b38aa0f1758`. Its report did not arrive by itself (see "What the flow got wrong"), but it is complete in the transcript, and has a question for Manuel in its section 3 |

## Findings

Places are those of commit `1ac3231`.

| # | Round | Severity | Where | What fails | Outcome |
| --- | --- | --- | --- | --- | --- |
| 1 | 1 | Medium | `scripts/doctor/look.ts:49`, `settings.ts:204-206` | **A private folder can disappear and the line says `ok`.** A name that is not valid UTF-8 (old zip files make them) is read as text, then not found, then skipped. An entry that was listed but cannot be looked at must count as open, or give `NOT CHECKED` | To round 2 |
| 2 | 1 | Medium | `judge.ts:424-452` and `:529` | **`.claude/settings.local.json` can undo what the doctor calls `ok`**, and the user settings partly too: `sandbox.enabled: false`, `disableAllHooks`, `strictAllowlist: false`, more hosts, `PermissionRequest` or `PreToolUse` hooks. All those lines stay `ok`. See "Decisions" for the scope | To round 2 |
| 3 | 1 | Medium | `collect.ts:317-320` | **gh may rewrite its login file.** With a login but no `config.yml`, gh 2.40 or later is started, and it may then migrate its settings. Not confirmed with the real gh, so the doctor must not start it in that state | To round 2 |
| 4 | 1 | Low | `settings.ts:145-161` | The harmless list has entries that can hold text of other projects: `.viminfo`, `.lesshst`, and `.cache` as a whole, which has Claude Code's folder per project | To round 2 |
| 5 | 1 | Low | `collect.ts:158-160`, `judge.ts:401` | Where corepack already put a `pnpm`, the fix with `npm install -g` probably stops with `EEXIST` | To round 2 |
| 6 | 1 | Low | `judge.ts:155` | A tool in a place that others can write to gets `sudo apt install`, which fixes nothing, and the place is not named | To round 2 |
| 7 | 1 | Low | `commands.ts:48` | The branch protection command runs `node` without `nvm use`: it fails when the terminal has an older Node | To round 2 |
| 8 | 1 | Low | `settings.ts:210` | A link in the home folder to `/` or `/home` is skipped as harmless | To round 2 |
| 9 | 1 | Low | `judge.ts:82` | With systemd off, the lines about the units and the timer do not say that systemd comes first (part 1) | To round 2 |
| 10 | 1 | Low | `collect.ts:360` | Test gap in criterion 16: without the comparison of `FragmentPath`, no test fails | To round 2 |

## Numbers

| What | Value |
| --- | --- |
| Planned prompts (brief, questions, PR) | |
| Permission prompts: event log, and Manuel's own count | |
| Trips and locks | |
| Time working, time waiting | |
| Tokens per role; estimate from `/usage` | |
| Rounds; findings High, Medium, Low | |
| Lines changed after the first review, of all lines changed | |
| Faults found after the merge (filled in by the next task's PR) | |

## What the flow got wrong

- `/task` inside pasted text does not start the skill, and the orchestrator may not start it either. Manuel has to type it.
- **An agent can hand back its report only while the session is in auto mode** (fact F10b of plan 0004). In round 2 the
  session had left auto mode, the hand-back tool was refused four times, and the orchestrator only heard that the agent had
  ended. The report was in the agent's transcript, at the place that the skill names, but not as its very last message.

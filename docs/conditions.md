# Completion conditions

A completion condition says what must be true before an issue closes. `lpm`
checks it with files, commands and numbers. No model takes part. Examples:

- The file `docs/guide.md` changes.
- No file in `src/generated/` changes.
- The command `npm test` passes.
- The project has at least 3 more tests than at the start of the work.

This document is the reference for conditions. [reviews.md](reviews.md) covers
the review of a parent, and [actions.md](actions.md) covers commands that a change
of the board starts.

## The central rule

The **record** in `_conditions.md` says that the conditions passed. An issue is
**unverified** when all of these facts are true:

- It has conditions.
- It is in the first end state of the board, for example `done`.
- It has no record.

The path that closed the issue does not matter. A hand edit of the markdown
file, a remote tracker and `lpm move` all have the same result.

An unverified issue counts as open:

- Its dependents stay blocked.
- Its parent does not close or go to review.
- An action that waits for its end state does not fire.

Other end states, such as `cancelled`, need no conditions.

Conditions find mistakes and work that ended too early. They are not a sandbox.
A person or an agent that can write files can also write a record by hand, and
`lpm` accepts it.

## Where a condition is stored

The file `_conditions.md` is in the folder of the issue, beside `_issue.md`. Git
commits it with the board. A board without conditions opens no extra file.

```yaml
---
conditions:
  - id: guide
    title: The user guide changes
    kind: files
    changed: [docs/guide.md]
  - id: new-tests
    use: test-count          # defined in .lpm/config.yml
    increases_by: 3
baseline:                    # written by the first claim
  at: 2026-12-28T10:00:00Z
  by: Ada (RS-1)
  commit: 3f2a…
  dirty: { docs/notes.md: <digest> }
  numbers: { new-tests: 141 }
record:                      # written by a pass or an override
  at: 2026-12-28T12:00:00Z
  by: Ada (RS-1)
  result: passed
  conditions:
    - { id: guide, result: passed, reason: docs/guide.md }
    - { id: new-tests, result: passed, reason: "141 at the start, 144 now" }
---
```

Only issues have conditions. Templates of the registry have none, and
`lpm copy` does not copy them.

## The kinds

| Kind | Keys | Passes when |
| --- | --- | --- |
| `files` | `changed`, `at_least` (default 1) | At least this number of matching files is new, changed or renamed |
| `files` | `unchanged` | No matching file is new, changed, renamed or deleted |
| `command` | `run`, `timeout` | The command ends with exit code 0 |
| `measure` | `run`, `timeout`, and one or more of `increases_by`, `at_least`, `at_most` | The command prints one number, and the number meets each limit |

- `changed` and `unchanged` hold path patterns, relative to the workspace. `**`
  matches folders of any depth. `["**"]` means any file.
- `increases_by: 0` means that the number does not decrease.
- A `measure` command must end with exit code 0 and print one number on stdout,
  and nothing else. `lpm` ignores its stderr.
- `timeout` is a number of seconds. The default is 300.
- `lpm` ignores changes of the board folder.
- An unknown key is a mistake, and `lpm` names it. A typo in `increases_by` can
  therefore not switch the limit off.

A command runs in the workspace and sees `LPM_CONDITION_ID` and
`LPM_CONDITION_ISSUE`. Two conditions with the same command share one run.
A command that needs the work branch of the issue can call
`lpm branch "$LPM_CONDITION_ISSUE"`. See [work-branch.md](work-branch.md).

### Definitions in the config

A team can write a command one time in `.lpm/config.yml`:

```yaml
conditions:
  test-count:
    title: Number of tests
    kind: measure
    run: node scripts/count-tests.mjs
    timeout: 120
```

An issue names the definition with `use`. A key of the issue replaces the same
key of the definition. An issue cannot replace `run` or `kind`.

## The baseline

`files` and `increases_by` compare the result with the start of the work. The
baseline holds that start:

- The git commit.
- A digest of each file that already differs from the commit. The changes of an
  earlier task therefore do not count, also when nobody committed them.
- The number of each `measure` condition with `increases_by`.

These rules apply:

- The first claim writes the baseline, with `lpm task start`, `start_task` or
  `lpm queue agent`.
- The first claim inside a parent also writes the baseline of the parent.
- A later claim keeps the baseline, so the work of the first person still counts
  after a handover.
- `lpm conditions begin <issue> --replace` writes a new one. The changes until
  that moment then do not count.
- A file counts as changed when it differs from the start, committed or not.

If a number cannot be measured at the start, the claim stays and the reply says
so. Correct the command, then run `lpm conditions begin <issue>`.

## The approval of commands

A command can arrive through git, from an agent or from a hand edit. It runs only
after a person approved its text on this computer. Actions use the same list
(`approved_commands` in `.lpm/local.json`).

- `lpm conditions add` and `edit` approve the command that you type.
- `lpm conditions approve [<issue> [<condition>]]` approves the others, and
  prints each one.
- A start with a command that nobody approved is refused before the claim.
- An unverified issue with such a command stays as it is. `lpm` does not reopen
  it, because the approval says nothing about the work.

## The results

| Result | Meaning | Closes the issue |
| --- | --- | --- |
| `passed` | The condition is true | Yes, if all others pass |
| `failed` | The condition is false | No |
| `approval` | Nobody on this computer approved the command | No |
| `error` | There is no answer, for example no baseline, a timeout or an output that is not a number | No |

All conditions run, also after one fails, so the report is complete the first
time. It holds the last part of the output of a command that did not pass.

## Each path that closes an issue

| Path | What happens |
| --- | --- |
| `lpm task done`, `finish_task` | The conditions run first. If one does not pass, nothing changes. `lpm task done` exits with 1 |
| `lpm queue agent` | The same check. On a failure, the runner flags the issue `help`, adds the report as a comment, commits nothing and takes the next issue |
| `lpm move`, `update_document`, a push of the web app | The status changes, then the conditions run. On a failure the issue goes back, with a comment. The web server does this in the background |
| A remote pull | The conditions run, and `lpm` prints the report. The issue does not go back, because the code may not be on this computer yet |
| A hand edit, a git merge | `lpm check` reports the issue. `lpm check --fix` runs the conditions, and a failure moves the issue back. `lpm queue agent` does the same before it takes a task |

`lpm check` without `--fix` runs no command.

An issue goes back to one of these statuses:

- A parent whose children are all finished goes to the waiting status.
- An issue with an assignee and a baseline goes to the work status.
- Any other issue goes to the default status.

A change of the status deletes the record. A closed issue that opens again must
therefore pass again.

## Parents

A parent with conditions uses the review gate ([reviews.md](reviews.md)), also
when its type has no `rollup: review`:

1. The last issue inside it finishes.
2. The parent moves to the waiting status, and the queue offers it to its
   assignee as a review.
3. The assignee closes it with `lpm task done`, which runs the conditions.

The roll-up never closes an issue that has conditions, because a command can take
minutes. An atomic issue, such as a story with sub-tasks, keeps its status when
its last sub-task finishes. The person who works on it closes it.

The board needs a waiting status and a reviewing status. Without them,
`lpm conditions add` refuses a parent and names `lpm board update`.

## An override

A person can close an issue although a condition does not pass:

```bash
lpm task done LP-12 --override new-tests --comment "The tests moved to LP-15"
```

The comment is required. The record holds the result `overridden`, and the
activity section of the issue names the person, the condition and the comment. No
MCP tool has an override. An agent that cannot meet a condition flags the issue.

## The workspace

The board and the work can be in different folders. The **workspace** is the
folder where the files change and the commands run. The default is the first of
these that applies:

1. The worktree that `lpm worktree link` connected to the board.
2. The git worktree that the command runs in, when it belongs to the repository
   of the board.
3. The project folder of the board.

`--workspace <dir>` names another folder. `lpm conditions begin` and `check`,
`lpm task start` and `done`, and `lpm check` accept it.

## The commands

| Command | Does |
| --- | --- |
| `lpm conditions [list] [<issue>] [--json]` | Lists the conditions |
| `lpm conditions add <issue> <condition> …` | Adds one |
| `lpm conditions edit <issue> <condition> …` | Changes the options that you give, and keeps the others |
| `lpm conditions rm <issue> <condition>` | Removes one. The baseline goes with the last one |
| `lpm conditions approve [<issue> [<condition>]]` | Approves the commands on this computer |
| `lpm conditions begin <issue> [--replace]` | Writes the baseline |
| `lpm conditions check <issue> [--json]` | Runs the conditions and writes nothing. It exits with 1 when one does not pass |

```bash
lpm conditions add LP-12 guide --changed docs/guide.md
lpm conditions add LP-12 generated --unchanged "src/generated/**"
lpm conditions add LP-12 tests --run "npm test" --timeout 900
lpm conditions add LP-12 new-tests --use test-count --increases-by 3
```

## The MCP tools

| Tool | Does |
| --- | --- |
| `save_condition` | Adds or replaces a condition. It never approves a command |
| `remove_condition` | Removes a condition |
| `check_conditions` | Runs the conditions and writes nothing |
| `get_document` | Returns `conditions` and `unverified` for an issue |

`save_condition` and `remove_condition` refuse a change after the baseline
exists, so the agent that does the work cannot weaken its own goal by accident. A
person can still use `lpm conditions`.

Many MCP clients stop a call after 60 seconds. A tool that runs conditions
therefore replies `running: true` after about 45 seconds, and the check
continues. The next call of the same tool returns the result.

## The brief

`lpm instructions` lists the conditions of the issue and names the command that
checks them. A layout of the board can print them itself with the value
`conditions` ([context-templates.md](context-templates.md)). If the layout does
not use that value, `lpm` adds the section at the end.

## The skill for agents

The skill `assets/skills/lpm-conditions.md` teaches agents the content of this
document without the code paths. It also says when to use a condition, and has
examples for each type of work. `lpm agent` and `lpm apm install`
install it with the other skills. Update the skill when this document changes.

## In code

| Function in `src/core/index.ts` | Does |
| --- | --- |
| `saveCondition`, `removeCondition`, `approveConditions` | Write the definitions and the approvals |
| `startWork` | Checks the approvals, claims the issue and writes the baselines |
| `beginConditions` | Writes one baseline |
| `checkConditions` | Runs the conditions and writes nothing |
| `attemptCompletion` | Runs the conditions and closes the issue when all of them pass |
| `verifyClosed` | Runs the conditions of unverified issues. Writes the record or moves the issue back |

No function holds the lock of the board while a command runs.
`attemptCompletion` reads the issue again under the lock before it closes it. If
the conditions changed during the check, it refuses.

A program that calls `claimIssue` and `moveNode` directly writes no baseline and
no record. Its issues with conditions stay unverified until something runs the
conditions.

## Known limits

- **Two agents in one folder.** The changes of one agent count for the other. Give
  each agent its own worktree.
- **An updated branch.** After a merge or a rebase, the changes of other people
  count until `lpm conditions begin <issue> --replace`.
- **`files` needs git.** Without a repository at the start, or without the commit
  of the baseline, the result is `error`.
- **Remote trackers.** A move back is a change of status, so the next push opens
  the ticket again.
- **A reply `running`.** The issue can close although the agent never calls the
  tool again.
- **The web app** shows "unverified" on the card, but it has no editor for
  conditions.

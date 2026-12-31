# Actions

An action is a shell command, a prompt, or both, that an issue holds. light-plan
fires the action once, when its trigger holds. Examples:

- A user story runs `git commit` when the story before it reaches `done`.
- A feature tells an agent to clean up its worktree when the feature upstream
  of it is finished.
- A user story runs a notification command when the story upstream of it is
  flagged `help`.
- A feature tells a person to write the documentation when every child story
  is done.
- A story tells its owner that it is due when its priority is `high` and its
  date `needed_by` is two days away.

This document is the reference for the file, the trigger, the modes, the
approval of commands, templates and copies, the commands of `lpm actions`, the
MCP tools, the web app and the design.

An action does something after a change of the board. To stop an issue from
closing before its work is complete, use a completion condition
([conditions.md](conditions.md)). A `when.status` test does not match an issue
whose conditions did not pass yet.

## Where an action is stored

| Item | Value |
| --- | --- |
| File | `_actions.md` in the folder of the issue, beside `_issue.md` |
| Key | `actions`: a list of definitions in the YAML frontmatter |
| Run state | The key `fired` of each definition |
| Run log | The body of the file, one entry per run and per reset |
| Written by | `lpm actions`, the MCP tools, the web app, the runner, `lpm copy`, `lpm template apply`, or a person by hand |
| Read by | `readIssueActions` and `boardActions` in `src/core/board/actions.ts` |

The file is a document of the board. Git commits it, `lpm worktree copy`
copies it, and a move of the issue moves it with the folder. `load.ts` never
opens it, so a board without actions loads as it did before.

Issues of every type and registry templates hold actions. An epic, a feature
and a sub-task hold actions as a user story does. A registry folder holds none. A
file beside a period, a resource or a squad is ignored. The actions of a
template never fire. See [Templates and copies](#templates-and-copies).

## One definition

```yaml
---
actions:
  - id: commit
    title: Commit the finished story
    mode: auto
    when:
      source: upstream
      status: [done]
    run: git commit -am "LP-12 can start: LP-11 is done"
    timeout: 120
  - id: support
    title: Help the upstream story
    when:
      source: [LP-19]
      flag: [help]
    prompt: |
      LP-19 asks for support. Read its comments and offer help in a comment.
---
```

| Key | Values | Default | Meaning |
| --- | --- | --- | --- |
| `id` | Lower-case letters, digits, `-` and `_` | Required | Names the action in the log and in the commands. Unique on the issue. |
| `title` | Text | The id | What the action does, in a few words. |
| `mode` | `manual`, `auto` | `manual` | When the action can fire. See [Modes](#modes). |
| `when.source` | `self`, `upstream`, `downstream`, `parent`, `children`, or a list of issue ids | `self` | The issues that the trigger reads. |
| `when.status` | A list of status ids | Empty | A source issue meets the trigger when its status is in the list. |
| `when.flag` | A list of `blocked`, `paused`, `help`, or `[any]` | Empty | A source issue meets the trigger when its flag is in the list. `any` accepts every flag. |
| `when.attributes` | Attribute name -> a value test | Empty | A source issue meets the trigger when each of its attributes passes its test. See [Attribute tests](#attribute-tests). |
| `when.dates` | Date field -> a date test | Empty | A source issue meets the trigger when each of its dates passes its test. See [Date tests](#date-tests). |
| `when.match` | `all`, `any` | `all` | `all`: every source issue must meet the trigger. `any`: one source issue is enough. |
| `run` | A shell command | None | The runner runs it in the folder that `run_in` names. |
| `run_in` | `project`, `workspace` | `project` | The folder of the command. See [The folder of the command](#the-folder-of-the-command). |
| `prompt` | Markdown | None | Instructions for the agent or the person who runs the action. |
| `timeout` | Whole seconds above 0 | `300` | The runner stops the command after this time. |
| `fired` | A mapping | Absent | Written by the runner. See [The run state](#the-run-state). |

A definition must have `run`, `prompt`, or both. `when` must name at least one
of `status`, `flag`, `attributes` and `dates`. A source issue must meet every
one that `when` names.

An unknown key of a definition is a problem. `lpm check` names the key, and the
action does not fire. Without this rule, a typo such as `run_im: workspace` would
run the command in the wrong folder. The rule does not cover the keys inside
`when`.

`parseAction` in `src/shared/actions.ts` applies these rules. The CLI, the MCP
tools and the web form use the same function, so all three refuse the same
definitions with the same sentences.

## The trigger

A trigger reads the board as it is now. It does not wait for an event. Each
run of `lpm actions run` evaluates every trigger, and fires each action whose
trigger holds and whose key `fired` is absent. Consequences:

- An action whose trigger already holds when you add it fires on the next run.
- An action fires once. A later change to the source issues does nothing until
  somebody resets the action.

The source relations:

| `when.source` | The issues the trigger reads |
| --- | --- |
| `self` | The issue that holds the action |
| `upstream` | The issues in `depends_on` of the holder |
| `downstream` | The issues whose `depends_on` names the holder |
| `parent` | The parent issue of the holder |
| `children` | The issues directly inside the holder |
| `[LP-7, LP-9]` | The issues with these ids |

With `match: all`, a trigger with no source issue never holds. An `upstream`
trigger on an issue without dependencies waits until somebody adds one. With
an explicit list, an id that names no issue keeps an `all` trigger from
holding, and `lpm check` reports the id.

`evaluateAction` in `src/core/board/actions.ts` computes the source issues,
the issues that meet the trigger, and whether the trigger holds.

### Attribute tests

The key `when.attributes` maps an attribute name to a test. Each operator in a
test must hold. A value or a list alone is short for `in`.

```yaml
when:
  source: upstream
  attributes:
    priority: [high, critical]        # in
    story_points: { gte: 5, lt: 13 }  # two bounds
    labels: { contains: backend }     # an element of a list attribute
    reviewer: { set: true }           # the attribute has a value
```

| Operator | Holds when |
| --- | --- |
| `in` | The value equals one of the list. For a list attribute: one element does. |
| `not_in` | The value equals none of the list. For a list attribute: no element does. |
| `gt`, `gte`, `lt`, `lte` | The value is a number above, at least, below or at most the bound. |
| `contains` | A list attribute holds the element, or a text attribute holds the text. |
| `set` | `true`: the attribute has a value. `false`: it is absent, empty or an empty list. |

Values compare as text, so `3` and `"3"` are equal. The attribute must be
declared by an issue type of `.lpm/config.yml`. `saveAction` refuses an
unknown name, and `lpm check` reports one in a file written by hand.
`meetsValueTest` in `src/shared/action-conditions.ts` evaluates a test.

### Date tests

The key `when.dates` maps a date field to a test. A date alone is short for
`on`.

```yaml
when:
  source: self
  status: [in_progress]
  dates:
    needed_by: { on_or_before: today+2 }   # a date attribute
    period.ends: { after: today }          # the sprint has not ended
```

| Field | The date it reads |
| --- | --- |
| `created` | The key `created` of the issue (the date part) |
| `updated` | The key `updated` of the issue (the date part) |
| `period.starts` | The key `starts` of the period the issue is scheduled in |
| `period.ends` | The key `ends` of the period the issue is scheduled in |
| An attribute of the type `date` | The value of that attribute |

The operators are `before`, `after`, `on`, `on_or_before` and `on_or_after`.
Each compares the date with a reference: `YYYY-MM-DD`, `today`, `today+N` or
`today-N`, where N counts days. `today` is the UTC date when the trigger is
evaluated, the same rule that `lpm task next` uses. An issue without the date
(no period, an empty attribute) does not meet the test.

A date test can start to hold on a day when nothing on the board changes. The
auto pass runs only after a write, so a date trigger fires at the next run
after that day. To fire it on the day, run `lpm actions run` from an agent
hook or from a scheduler, such as cron or the Windows Task Scheduler.
`meetsDateTest` in `src/shared/action-conditions.ts` evaluates a test, and
`dateOf` in `src/core/board/actions.ts` reads the field.

## Modes

| Mode | What fires the action |
| --- | --- |
| `manual` | Only `lpm actions run`, the MCP tool `run_actions`, or the Run buttons of the web app. |
| `auto` | The same, and also the auto pass after each write. |

The auto pass runs after each write that the CLI, the MCP server or `lpm ui`
makes to the board. `withBoardWrite` in `src/core/operations/git-sync.ts`
calls `noteBoardWritten` (`write-events.ts`) after each outermost write. The
listener of `enableAutoActions` (`action-runner.ts`) then fires the due auto
actions of that board. `src/cli/index.ts` turns the listener on for every
command, which includes the servers of `lpm ui` and `lpm mcp`.

The auto pass reports each run on stderr: `actions auto action LP-12 commit
(Commit the finished story): ok, exit 0`. Under `lpm mcp`, the reply of the
tool that made the write also lists the runs, with their prompts.

Use `manual` for an action that hands instructions to a person or an agent:
"write the documentation", "consider an optional step". Use `auto` for work
that needs no attention, such as a cleanup or a commit.

| Item | Value |
| --- | --- |
| Environment variable | `LPM_AUTO_ACTIONS` |
| Values | `0`, `false` or `off` turn the auto pass off |
| Default | Absent, which means on |
| Read by | `autoActionsAllowed` in `src/core/operations/action-runner.ts` |

The auto pass does not start when the board holds no `_actions.md`.
`anyActionFile` walks the folder names and parses nothing, so a write to a
board without actions costs one directory walk.

## The folder of the command

The key `run_in` selects the folder where the command runs:

| `run_in` | The command runs in |
| --- | --- |
| `project` | The project folder of the board. When a git worktree uses the board through a link, this is the main checkout. |
| `workspace` | The workspace: the folder where the files of the work change. This is the git worktree of the caller. Outside a worktree, it is the project folder. |

Use `project` for a command about the repository, for example a command that
removes the worktree of a finished feature. Use `workspace` for a command that
reads or changes the files of the work, for example a command that saves a
report of the code.

```yaml
actions:
  - id: report
    title: Save a report of the code
    run_in: workspace
    when:
      source: self
      status: [in_progress]
    run: ./scripts/report.sh "$LPM_ACTION_ISSUE"
```

These rules apply to `run_in: workspace`:

- **It needs `mode: manual`.** The next write of any person or agent fires an
  auto action. The folder would thus depend on who made that write.
- **It needs `run`.** A prompt has no folder.
- **It fires only when the run names its issue**, as in
  `lpm actions run LP-15 report`. A run without an issue id reports the outcome
  `needs_issue`, and the action stays due. An agent hook runs
  `lpm actions run --quiet` for the full board. Without this rule, the hook of one
  agent could fire the action of another agent in the wrong worktree.

`defaultWorkspace` in `src/core/operations/workspace.ts` finds the workspace. The
commands of conditions use the same function ([conditions.md](conditions.md)).
When the project is a subfolder of the repository, the command runs in the same
subfolder of the worktree. `lpm actions run <issue> --workspace <dir>` names a
different folder. The option needs an issue id. It does not change the folder of
an action with `run_in: project`.

The brief of an issue lists its actions with `run_in: workspace` that did not
fire, each with the command that fires it. An agent thus learns about them from
`get_instructions`.

The web app and `lpm mcp` use one folder for their full life: the folder where
the process started. This has two consequences:

- Before the web app fires a workspace action, it shows the folder and its git
  branch. The person continues or cancels.
- Start one MCP server for each worktree. `lpm mcp setup` in a linked worktree
  writes this configuration ([worktrees.md](worktrees.md)).

**Older versions.** `lpm` 0.1.16 and older versions ignore `run_in` and run the
command in the project folder. Update `lpm` for each person and agent of the board
before you use the key.

## Approving commands

The runner runs a command only when a person on this checkout approved it.
Without this rule, a command that arrives through `lpm git pull`, from an
agent or from a hand edit runs on the next write of anybody on the team.

| Item | Value |
| --- | --- |
| File | `.lpm/local.json`, which git ignores |
| Key | `approved_commands` |
| Values | A list of SHA-256 digests (hex) of the trimmed text of `run` |
| Default | Absent, which means no command is approved |
| Written by | `approveCommands` in `src/core/operations/actions.ts` |
| Read by | `evaluateAction` in `src/core/board/actions.ts` |

| Who saves the action | Approved |
| --- | --- |
| `lpm actions add` and `lpm actions edit` | Yes. The person typed the command. |
| The web app | Yes. The person read the command in the form. |
| The MCP tool `save_action` | No. A person must approve it. |
| A hand edit of `_actions.md`, or `lpm git pull` | No. A person must approve it. |

An action whose trigger holds and whose command is not approved has the state
`approval`. A run reports it with the outcome `approval` and writes nothing.
Approve it with `lpm actions approve <issue> <action>`, or with the button
"Approve command" in the side panel.

A changed command has a new digest, so it needs a new approval. An approval
covers a command text, not one action. Two actions with the same command
share one approval.

A prompt needs no approval.

## Templates and copies

A registry template holds actions in its own `_actions.md`, beside its
`_template.md`. `lpm actions add TPL-3 ...`, the MCP tool `save_action` and the
side panel of the registry view write it. The actions of a template never
fire, because `boardActions` reads issues only.

`lpm template apply` copies the actions of each template onto the issue it
creates. `planInstantiate` in `src/shared/plans/instantiate.ts` sets the patch
field `actionsFrom` on each create. The copy:

- fills the parameters into the title, the command and the prompt, as it does
  for the title and the body of the issue;
- points an explicit source that names a template of the same subtree at the
  issue that the template produced;
- drops an explicit source that names any other template, because the registry
  is not on the board;
- keeps the key `fired`.

`lpm copy`, the MCP tool `copy_documents` and Duplicate in the web app copy the
actions of each copied document. `planDuplicate` in
`src/shared/plans/breakdown.ts` sets `actionsFrom` in the same way. The copy:

- points an explicit source that names a copied issue at its copy;
- keeps an explicit source that names an issue outside the copy;
- keeps the key `fired` and the run log, so an action that fired on the
  original has fired on the copy. Run `lpm actions reset` on the copy to fire
  it again;
- drops a `running` claim, because no runner finishes it on the copy.

A relation source (`upstream`, `children` and the others) is not rewritten. It
reads the relations of the copy. `lpm copy` drops a dependency that leaves the
copied set, so an `upstream` trigger on a copy reads no issue until somebody
links one.

`copyActions` in `src/core/operations/actions.ts` writes the copy. It appends
one log entry with the result `copied` that names each action and its source.
The push in `src/sync/patch.ts` runs it after every document of the push
exists, so a trigger can name an issue that the same push creates later.

A copied command keeps its approval only when its text stays the same. A
command with parameters filled in has a new digest, and waits for a person.

| Item | Value |
| --- | --- |
| Patch field | `actionsFrom` on a `create` change (`src/shared/changes.ts`) |
| Values | `{ from, rename?, params? }`: the source id, source id -> new id, and parameter values |
| Written by | `planDuplicate`, `planInstantiate` |
| Read by | `createNode` and `applyPatch` in `src/sync/patch.ts`, and `applyChange` in `web/src/lib/board/working.ts` |

## The run state

The runner writes the key `fired` on each action it fires:

```yaml
    fired:
      at: 2026-11-28T15:59:57.461Z
      by: Alice Smith (RS-1)
      result: ok
      exit_code: 0
      sources: [LP-11]
```

| Key | Values |
| --- | --- |
| `at` | ISO timestamp of the run |
| `by` | The resource of the checkout (`lpm me`), else the git identity. Under MCP, the session user. |
| `result` | `running`, `ok`, `failed`, `delivered` |
| `exit_code` | The exit code of the command. Absent when there was no command or it did not exit. |
| `sources` | The source issues that met the trigger |

`delivered` records an action with a prompt and no command. `failed` records a
command with an exit code other than 0, a command that did not start, and a
command that ran past its timeout.

A failed action does not fire again. Reset it to retry.

`lpm actions reset <issue> [<action>]` removes the key `fired`, and writes an
entry with the result `reset` in the log. The next run can fire the action
again. A change to a definition keeps its key `fired`.

## The run log

The body of `_actions.md` holds one entry per run and per reset, oldest first:

```markdown
## 2026-11-28T15:59:57.461Z — commit — ok

- Run by Alice Smith (RS-1).
- Trigger: LP-11 (done).
- Command: `git commit -am "LP-12 can start: LP-11 is done"`
- Folder: /home/ada/work/shop
- Exit code: 0.

~~~text
[main 1a2b3c4] LP-12 can start: LP-11 is done
~~~
```

The heading holds the timestamp, the action id and the result. A prompt is
written as a quotation. The output of a command is written in a fenced block,
cut to its last 8,000 characters. `readActionLog` in
`src/core/storage/actions.ts` reads the entries, and ignores a heading inside a
fenced block.

## How a run works

`runActions` in `src/core/operations/action-runner.ts` fires the due actions
one after the other, in board order:

1. It selects each action whose trigger holds, whose key `fired` is absent and
   whose definition has no problem.
2. For an action with `run_in: workspace`, it reports `needs_issue` and goes on
   when the run names no issue. For an action with an unapproved command, it
   reports `approval` and goes on.
3. For an action with a command, it writes the claim: the key `fired` with the
   result `running`. The claim is a test and set under the board lock. It
   reads `_actions.md` again and refuses when the key `fired` is present.
4. It releases the lock and runs the command through the shell, in the folder
   that `run_in` names.
5. It writes the result in the key `fired` and appends a log entry.

An action with only a prompt is claimed and recorded in one write.

Two runners never start one command twice. A runner that loses the claim
reports the outcome `taken`.

On a board shared through git, each write of the runner is a commit:
`lpm: action commit of LP-12: running`, then `lpm: action commit of LP-12: ok`.

A command sees these environment variables:

| Variable | Value |
| --- | --- |
| `LPM_ACTION_ID` | The action id |
| `LPM_ACTION_TITLE` | The action title |
| `LPM_ACTION_ISSUE` | The id of the issue that holds the action |
| `LPM_ACTION_ISSUE_TITLE` | Its title |
| `LPM_ACTION_SOURCES` | The ids of the source issues that met the trigger, separated by commas |
| `LPM_ACTION_BRANCH` | The work branch of the issue, or empty when it has none. See [work-branch.md](work-branch.md) |
| `LPM_ACTION_BRANCH_BASE` | The base of that branch, or empty |
| `LPM_BOARD_PATH` | The board folder, so that a nested `lpm` works on the same board |

A command that runs `lpm` writes the board in its own process. That process
runs its own auto pass, so one action can fire the next one. The claim stops a
cascade from firing one action twice.

When a command runs past its timeout, the runner stops the command and every
process it started: with `taskkill /T` on Windows, and with a signal to the
process group elsewhere.

## Commands

```bash
lpm actions [list] [<issue>] [--due] [--json]
lpm actions show <issue>
lpm actions add <issue> <action> --status <ids> | --flag <reasons> [options]
lpm actions edit <issue> <action> [options]
lpm actions rm <issue> <action>
lpm actions run [<issue> [<action>]] [--mode manual|auto] [--force] [--dry-run]
                [--workspace <dir>] [--quiet] [--json]
lpm actions reset <issue> [<action>]
lpm actions approve [<issue> [<action>]]
```

The options of `add` and `edit` are `--title`, `--mode`, `--source`,
`--status`, `--flag`, `--attr`, `--date`, `--match`, `--run`, `--run-in`,
`--prompt`, `--prompt-file` and `--timeout`. `edit` keeps each value that you do not give.
An empty value clears a list or removes a text: `--status ""`, `--attr ""`,
`--date ""`, `--run ""`, `--prompt ""`.

`--attr` and `--date` each hold one test, and several flags on one name add up.
`src/cli/action-flags.ts` reads them:

| Flag | Test |
| --- | --- |
| `--attr "priority=high,critical"` | `priority: { in: [high, critical] }` |
| `--attr "priority!=low"` | `priority: { not_in: [low] }` |
| `--attr "story_points>=5"` | `story_points: { gte: 5 }` (also `>`, `<`, `<=`) |
| `--attr "labels~backend"` | `labels: { contains: backend }` |
| `--attr "reviewer?"`, `--attr "!reviewer?"` | `reviewer: { set: true }`, `{ set: false }` |
| `--date "needed_by<=today+2"` | `needed_by: { on_or_before: today+2 }` (also `<`, `>`, `>=`, `=`) |

Each subcommand except `run` accepts a template id in place of an issue id.

`run --force` fires the named actions whether or not their trigger holds. It
needs an issue id. `run --dry-run` prints what is due and fires nothing.
`run --quiet` prints nothing when no action fired. `run` exits with 1 when a
command failed. `run --workspace <dir>` names the folder for the actions with
`run_in: workspace`, and needs an issue id.

### Running actions from an agent hook

`lpm actions run --quiet` prints each prompt in full and nothing else when no
action is due, so a hook of the agent host can call it after each turn. An
example for Claude Code, in `.claude/settings.json`:

```json
{
  "hooks": {
    "Stop": [
      { "hooks": [{ "type": "command", "command": "lpm actions run --quiet --mode manual" }] }
    ]
  }
}
```

The host decides whether the agent reads the output of a hook. Read the hook
documentation of the host for the events whose output reaches the agent. This
document does not record those rules.

The hook names no issue, so it never fires an action with `run_in: workspace`. With
`--quiet`, it prints nothing about these actions. The brief of the issue tells the
agent which command to run.

## MCP tools

| Tool | What it does |
| --- | --- |
| `list_actions` | Every action, with its state. With `issue` (an issue or a template id), the actions of one holder and its run log. |
| `save_action` | Adds an action to an issue or a template, or with `replace: true` changes one. Never approves a command. |
| `remove_action` | Removes one action. |
| `run_actions` | Fires the due actions, or one action with `issue` and `action`. Returns the prompts, and the folder of each command. An action with `run_in: workspace` needs `issue`. |
| `reset_action` | Lets one action, or every action of an issue, fire again. |

There is no MCP tool that approves a command, because an approval records that
a person read the command. A read-only server registers `list_actions` only.

## The web app

- **The card.** An issue that holds actions shows the mark ⚡ with the number
  of actions. The colour of the mark is the state that needs attention first:
  failed, approval, due, running, waiting, done. An issue whose change can fire
  an action of another issue shows the dashed mark ↯. The tooltip of each mark
  names the actions.
- **The issue window.** A double-click on a card opens the issue window. Its
  top bar has the button "Actions", with the mark ⚡ and the number of
  actions. The button opens the actions window of the issue. An issue that
  is not saved yet has the button turned off.
- **The actions window.** The window lists the actions of one issue or
  template on the left, and "+ New action" adds one. The right column shows
  the state of the selected action, its form and its run log. The form has
  two groups: "Trigger" (the source issues, the match, the status, the flag,
  the attribute tests and the date tests) and "Action" (the command, the
  folder of the command, the prompt and the timeout). The buttons are Approve
  command, Run now, Run anyway, Reset and Delete. The window asks before it
  drops a form with unsaved changes. After each write, it tells the canvas and the issue window
  to read the board again. The address of the window is
  `#/actions/<id>?view=<view>`, and its name is `actions-<id>`, so a second
  press brings the open window to the front.
- **The side panel.** The section "Actions" lists the actions of the selected
  issue or template, with the trigger, the source issues (a solid border marks a source
  that meets the trigger), the command, the prompt and the run state. The
  buttons are Approve command, Run now, Run anyway, Reset, Edit and Delete.
  "Add action…" opens the form, which adds attribute tests and date tests as
  rows. "Show run log" shows the log, newest first. A template shows no Run
  buttons.
- **The drawer.** The tab "Actions" lists every action on the board. A row
  selects its issue. "Run due actions" fires every due action.
- **The confirmation.** Run now and Run anyway of an action with
  `run_in: workspace` show the folder and its git branch first. The action fires
  only when the person confirms. "Run due actions" does not fire these actions.
- **Notices.** When the poll finds that an action fired since the last read,
  for example an auto action fired by a write from the CLI, the app shows a
  notice.

The web app writes actions straight to disk, like comments and flags. It does
not queue them in the view. The runner writes the run state into the same file
at any moment, and a definition replayed from a view at Push could write over
a run that happened in between.

The published viewer of `lpm export` shows the marks. It shows no command and
no prompt, because the snapshot carries only the id, the title, the mode and
the state of each action.

## `lpm check`

`checkActions` in `src/core/validation/checks/actions.ts` reports, as
warnings that `--fix` does not repair:

- a file whose frontmatter is not valid YAML, or whose key `actions` is not a
  list;
- an entry that `parseAction` refuses, with each problem, for example an unknown
  key;
- an action id that the issue uses twice;
- a trigger that names a status or a flag that the board does not have;
- an explicit source id that names no issue.

The runner does not fire an entry that `parseAction` refuses. An entry with an
unknown status is valid and never fires.

## Code

| File | Responsibility |
| --- | --- |
| `src/shared/actions.ts` | The vocabulary, `parseAction`, `describeTrigger`, `actionState` and the DTOs |
| `src/shared/action-conditions.ts` | The attribute tests and the date tests: parse, evaluate, describe |
| `src/core/storage/actions.ts` | The file: read, write, the run log, `anyActionFile` |
| `src/core/board/actions.ts` | The evaluation: source issues, the trigger, approvals, `isDue` |
| `src/core/operations/actions.ts` | Save, remove, reset, approve, copy |
| `src/core/operations/action-runner.ts` | Run, the claim, the command, the auto pass |
| `src/core/operations/workspace.ts` | `defaultWorkspace`: the workspace of an action and of a condition |
| `src/core/operations/write-events.ts` | The notice after each outermost write |
| `src/core/validation/checks/actions.ts` | The warnings of `lpm check` |
| `src/sync/action-dto.ts` | The DTOs, and the marks on `IssueDto.actions` and `IssueDto.actionTriggers` |
| `src/cli/commands/actions.ts` | `lpm actions` |
| `src/cli/action-flags.ts` | The flags `--attr` and `--date` |
| `src/shared/plans/breakdown.ts`, `src/shared/plans/instantiate.ts` | `actionsFrom` on the creates of a copy and of an instantiation |
| `src/sync/patch.ts` | Runs `copyActions` at the end of a push |
| `src/mcp/tools/actions.ts` | The MCP tools. `guard` in `src/mcp/reply.ts` adds the auto runs to a reply |
| `src/server/routes/actions.ts` | The HTTP routes |
| `web/src/features/actions/` | The panel section, the form, the state of the actions window (`actions-editor.svelte.ts`), the confirmation of a workspace run (`workspace-run.svelte.ts`), the drawer tab and the card marks |
| `web/src/routes/ActionsWindow.svelte`, `web/src/lib/app/actions-window.ts` | The actions window and the function that opens it |

## The skill for agents

The skill `assets/skills/lpm-actions.md` teaches agents the content of this
document without the code paths. It also says when to use an action, and has
examples. `lpm agent` and `lpm apm install` install it with the
other skills. Update the skill when this document changes.

## Known limits

- A date trigger fires at the next run after its day. It fires on the day
  only when something runs `lpm actions run` on that day.
- A trigger reads the status, the flag, the attributes and the dates of its
  source issues. It does not read their body, comments or assignee.
- Outside Windows, a command runs in its own process group. Ctrl-C in the
  terminal of `lpm` does not reach it. The timeout still stops it.
- A runner that stops between the claim and the record (a crash, or a killed
  terminal) leaves the result `running`. Reset the action to fire it again.
- The runner fires due actions in board order, one after the other. It does not
  run two commands at the same time.
- On a gated issue type (`rollup: review`, [reviews.md](reviews.md)), the
  status roll-up moves a parent to the waiting status when every child is
  terminal. A trigger with `source: self` and `status: [done]` on that parent
  fires after the reviewer closes it, not after the last child. A trigger with
  `source: children` and `status: [done]` still fires after the last child.

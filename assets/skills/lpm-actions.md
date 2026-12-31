---
name: lpm-actions
description: "How to give an issue on a light-plan board an action: a shell command, a prompt, or both, that fires once when a trigger on the board holds. Load this before you add, change, run, reset or remove an action, when a tool reply says that a change fired auto actions or carries a prompt, when you see a file `_actions.md`, or when a task involves `lpm actions`, the MCP tools list_actions, save_action, remove_action, run_actions or reset_action, an agent hook that runs the actions, or the Actions window of the web app. It gives the definition, the trigger with its attribute and date tests, the modes, the approval of commands, the run state, templates and copies, the CLI, the MCP tools, the web app, when to use an action and when not to, and examples."
roles:
  - developer
  - pm
---

# Actions: work that a change on the board starts

An **action** is a shell command, a prompt, or both, that an issue holds. The
runner fires the action once, when the trigger of the action holds on the board.
Examples:

- A user story runs `git commit` when the story upstream of it reaches `done`.
- A feature tells an agent to remove its git worktree when the feature
  upstream of it is done.
- A user story runs a command that sends an email when the story upstream of
  it is flagged `help`.
- An epic tells a person to plan the retrospective when every child feature is
  done.
- A story tells its owner that it is due when its priority is `high` and its
  date `needed_by` is two days away.

Every issue type holds actions: an epic, a feature, a story, a bug, a sub-task
and every type that the board declares. A registry template holds actions too,
and never fires them. A period, a resource, a squad and a registry folder hold
no actions.

An action does something **after** a change of the board. To stop an issue from
closing **before** its work is complete, use a completion condition. Load
`lpm-conditions`.

## When to use an action

| You want | Use |
| --- | --- |
| Do something when an issue changes its status, its flag or an attribute | An action |
| Remind somebody of a date | An action with a date test, and a scheduler |
| Prove that the work of an issue is complete | A condition (`lpm-conditions`) |
| Make one issue wait for another issue | A dependency (`link_issues`) |
| Do work that needs an estimate, an assignee or a review | An issue |
| Do something on each commit or each push | A git hook or the CI |

These cases give the most value:

- The step is small, and people often forget it: a cleanup, a notice, a changelog.
- The step belongs between two issues, so no issue holds it.
- The moment is not known when you write the plan: "when the last story is done".
- Each feature from one template needs the same step.

### Recommendations

1. **Start with `prompt` and `manual`.** A prompt needs no approval, and the agent
   can adapt the work to the facts. Use `run` when the step is always the same.
2. **Use `auto` only for a short command that is safe without a person.** The
   reply of the write that fires the action waits until the command ends. Keep a
   deployment, a release or a message to a customer `manual`.
3. **Put the action on the issue that the work belongs to.** "When LP-11 is done,
   update LP-12" is an action of LP-12 with `source: upstream`.
4. **Prefer a relation to a list of ids.** `upstream` and `children` stay correct
   when the plan changes, and also in a copy or a template.
5. **Give one action one step.** Two steps in one command share one result, so you
   cannot repeat only the step that failed.
6. **Write a command that is safe to run twice.** Somebody can reset the action.
   On a board shared through git, two computers can fire it before they sync.
7. **Write a prompt that stands alone.** Name the issue, the input, the result and
   where to report it. The agent that gets the prompt did not see the plan.
8. **Never write a secret in `run`.** Git commits the file. Read the secret from an
   environment variable or from a script.
9. **Test the trigger first.** `lpm actions run LP-12 docs --dry-run` prints what is
   due and fires nothing. An action whose trigger already holds fires on the next
   run.

## Where an action is stored

| Item | Value |
| --- | --- |
| File | `_actions.md` in the folder of the issue, beside `_issue.md` |
| Key | `actions` in the YAML frontmatter: a list of definitions |
| Run state | The key `fired` of each definition |
| Run log | The body of the file: one entry for each run, reset and copy, oldest first |
| Written by | `lpm actions`, the MCP tools, the web app, the runner, `lpm copy` and `lpm template apply` |

Git commits the file with the board. A move of the issue moves the file with
the folder. Do not edit `_actions.md` by hand. Use the CLI or the MCP tools,
because a command written by hand does not run until a person approves it.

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
| `id` | Lower-case letters, digits, `-` and `_` | Required | The name of the action in the log and in the commands. It is unique on the issue. |
| `title` | Text | The id | What the action does, in a few words. |
| `mode` | `manual`, `auto` | `manual` | When the action can fire. See [Modes](#modes). |
| `when.source` | `self`, `upstream`, `downstream`, `parent`, `children`, or a list of issue ids | `self` | The issues that the trigger reads. |
| `when.status` | A list of status ids | Empty | A source issue meets the trigger when its status is in the list. An issue whose completion conditions did not pass does not meet it. |
| `when.flag` | A list of `blocked`, `paused`, `help`, or `[any]` | Empty | A source issue meets the trigger when its flag is in the list. `any` accepts every flag. |
| `when.attributes` | Attribute name -> a value test | Empty | Each named attribute must pass its test. See [Attribute tests](#attribute-tests). |
| `when.dates` | Date field -> a date test | Empty | Each named date must pass its test. See [Date tests](#date-tests). |
| `when.match` | `all`, `any` | `all` | `all`: every source issue must meet the trigger. `any`: one source issue is enough. |
| `run` | A shell command | None | The runner runs the command in the folder that `run_in` names. |
| `run_in` | `project`, `workspace` | `project` | The folder of the command. See [The folder of the command](#the-folder-of-the-command). |
| `prompt` | Markdown | None | Instructions for the agent or the person who runs the action. |
| `timeout` | Whole seconds above 0 | `300` | The runner stops the command after this time. |
| `fired` | A mapping | Absent | The runner writes this key. Do not write it. |

A definition must have `run`, `prompt`, or both. The key `when` must name at
least one of `status`, `flag`, `attributes` and `dates`. A source issue must
meet every test that `when` names. An unknown key of a definition is a problem,
and the action then does not fire. The CLI, the MCP tools and the web form
refuse the same definitions with the same sentences.

The status ids and the attribute names come from `.lpm/config.yml`. Call
`board_overview` or run `lpm check` before you write a trigger. Do not assume
that a status such as `done` exists.

## The trigger

A trigger reads the board as it is now. It does not wait for an event. Each run
evaluates every trigger. The run fires each action whose trigger holds and
whose key `fired` is absent. Two results follow:

- An action whose trigger already holds when you add it fires on the next run.
- An action fires once. A later change to the source issues does nothing until
  somebody resets the action.

| `when.source` | The issues that the trigger reads |
| --- | --- |
| `self` | The issue that holds the action |
| `upstream` | The issues in `depends_on` of the holder |
| `downstream` | The issues whose `depends_on` names the holder |
| `parent` | The parent issue of the holder |
| `children` | The issues directly inside the holder |
| `[LP-7, LP-9]` | The issues with these ids |

With `match: all`, a trigger without a source issue never holds. An `upstream`
trigger on an issue without dependencies waits until somebody links one. In an
explicit list, an id that names no issue stops an `all` trigger from holding.
`lpm check` reports that id.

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
| `in` | The value equals one of the list. For a list attribute, one element equals one of the list. |
| `not_in` | The value equals none of the list. For a list attribute, no element does. |
| `gt`, `gte`, `lt`, `lte` | The value is a number above, at least, below or at most the bound. |
| `contains` | A list attribute holds the element, or a text attribute holds the text. |
| `set` | `true`: the attribute has a value. `false`: the attribute is absent, empty or an empty list. |

Values compare as text, so `3` and `"3"` are equal. An issue type of
`.lpm/config.yml` must declare the attribute. A save with an unknown attribute
fails.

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

| Field | The date that the test reads |
| --- | --- |
| `created` | The date part of the key `created` of the issue |
| `updated` | The date part of the key `updated` of the issue |
| `period.starts` | The key `starts` of the period that the issue is scheduled in |
| `period.ends` | The key `ends` of the period that the issue is scheduled in |
| An attribute of the type `date` | The value of that attribute |

The operators are `before`, `after`, `on`, `on_or_before` and `on_or_after`.
Each operator compares the date with a reference: `YYYY-MM-DD`, `today`,
`today+N` or `today-N`, where N counts days. `today` is the UTC date when the
trigger is evaluated. An issue without the date does not meet the test. Examples
are an issue in no period and an empty attribute.

A date test can start to hold on a day when nothing on the board changes. The
auto pass runs only after a write, so a date trigger fires at the next run after
that day. To fire it on the day, run `lpm actions run` from an agent hook or
from a scheduler, for example cron or the Windows Task Scheduler.

## Modes

| Mode | What fires the action |
| --- | --- |
| `manual` | `lpm actions run`, the MCP tool `run_actions`, or a Run button of the web app |
| `auto` | The same, and the auto pass after each write |

The auto pass runs after each write that the CLI, the MCP server or `lpm ui`
makes to the board. It fires the due `auto` actions of that board. The CLI
prints each run on stderr. Under the MCP server, the reply of the tool that made
the write lists the runs, with their prompts.

Use `manual` for an action that gives instructions to a person or an agent,
for example "write the documentation". Use `auto` for work that needs no
attention, for example a cleanup or a commit.

| Item | Value |
| --- | --- |
| Environment variable | `LPM_AUTO_ACTIONS` |
| Values | `0`, `false` or `off` turn the auto pass off for that process |
| Default | Absent, which means on |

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

**If you work in a worktree**, read the section "Actions to run in your workspace"
of your brief. It lists each workspace action of your issue that did not fire. Run
the command of the list from your worktree. Do not fire the workspace action of an
issue that you do not work on.

`lpm actions run <issue> --workspace <dir>` names a different folder. The MCP server
uses the folder where it started. If the `folder` in the reply of `run_actions` is
not your worktree, use the CLI in your worktree instead. Start one MCP server for
each worktree.

`lpm` 0.1.16 and older versions ignore `run_in` and run the command in the project
folder. Tell the person to update `lpm` for the full team before you use the key.

## Approving commands

The runner runs a command only when a person on this checkout approved the
command. Without this rule, a command that arrives through git, from an agent or
from a hand edit runs on the next write of anybody on the team.

| Item | Value |
| --- | --- |
| File | `.lpm/local.json`, which git ignores |
| Key | `approved_commands` |
| Values | A list of SHA-256 digests of the trimmed text of `run`. Completion conditions use the same list |
| Default | Absent, which means that no command is approved |
| Written by | `lpm actions add`, `lpm actions edit`, `lpm actions approve` and the web app |

| Who saves the action | Is the command approved? |
| --- | --- |
| `lpm actions add` and `lpm actions edit` | Yes. The person typed the command. |
| The web app | Yes. The person read the command in the form. |
| The MCP tool `save_action` | No. A person must approve it. |
| A hand edit of `_actions.md`, or `lpm git pull` | No. A person must approve it. |

An action whose trigger holds and whose command is not approved has the state
`approval`. A run reports the outcome `approval` and writes nothing. A person
approves the command with `lpm actions approve <issue> <action>`, or with the
button "Approve command" in the web app.

A changed command has a new digest, so it needs a new approval. An approval
covers a command text, so two actions with the same command share one approval.
A prompt needs no approval.

**An agent never approves a command.** There is no MCP tool for an approval,
because an approval records that a person read the command. After you add a
command with `save_action`, tell the person the issue, the action id and the
command, and ask the person to approve it.

## The run state and the run log

The runner writes the key `fired` on each action that it fires:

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
| `at` | The ISO timestamp of the run |
| `by` | The resource of the checkout (`lpm me`), else the git identity. Under MCP, the session user. |
| `result` | `running`, `ok`, `failed`, `delivered` |
| `exit_code` | The exit code of the command. Absent when there is no command or the command did not exit. |
| `sources` | The source issues that met the trigger |

| Result | Meaning |
| --- | --- |
| `running` | The runner claimed the action and runs its command now. |
| `ok` | The command exited with 0. |
| `failed` | The command exited with another code, did not start, or ran past its timeout. |
| `delivered` | The action has a prompt and no command. The run gave the prompt out. |

A failed action does not fire again. `lpm actions reset <issue> [<action>]` or
the MCP tool `reset_action` removes the key `fired` and writes the result
`reset` in the log. The next run can then fire the action again. A change to a
definition keeps its key `fired`.

The state that the tools and the web app show for an action:

| State | Meaning |
| --- | --- |
| `waiting` | The trigger does not hold. |
| `due` | The trigger holds, and the next run fires the action. |
| `approval` | The trigger holds, and the command waits for a person. |
| `running` | A runner runs the command now. |
| `done` | The action fired with the result `ok` or `delivered`. |
| `failed` | The action fired with the result `failed`. |

Each run, reset and copy appends an entry to the body of `_actions.md`. The
heading holds the timestamp, the action id and the result. The entry names the
person, the source issues, the command, the exit code, the prompt and the last
8,000 characters of the output.

## What a run does

A run fires the due actions one after the other, in board order:

1. The run selects each action whose trigger holds, whose key `fired` is absent
   and whose definition has no problem.
2. For an action with `run_in: workspace`, the run reports `needs_issue` and goes
   on when it names no issue. For an action with a command that nobody approved,
   the run reports `approval` and goes on.
3. For an action with a command, the run writes the claim `result: running`
   under the board lock. A second runner that finds the claim reports `taken`
   and does not run the command.
4. The run releases the lock and runs the command through the shell, in the
   folder that `run_in` names.
5. The run writes the result in the key `fired` and appends a log entry.

A command receives these environment variables:

| Variable | Value |
| --- | --- |
| `LPM_ACTION_ID` | The action id |
| `LPM_ACTION_TITLE` | The action title |
| `LPM_ACTION_ISSUE` | The id of the issue that holds the action |
| `LPM_ACTION_ISSUE_TITLE` | The title of that issue |
| `LPM_ACTION_SOURCES` | The ids of the source issues that met the trigger, separated by commas |
| `LPM_ACTION_BRANCH` | The work branch of the issue, or empty when it has none |
| `LPM_ACTION_BRANCH_BASE` | The base of that branch, or empty |
| `LPM_BOARD_PATH` | The board folder, so that an `lpm` inside the command works on the same board |

A command that runs `lpm` writes the board in its own process. That process
runs its own auto pass, so one action can fire the next one. The claim stops a
chain from firing one action twice. When a command runs past its timeout, the
runner stops the command and every process that it started.

On a board shared through git, each write of the runner is a commit.

## Doing what a prompt says

A reply from `run_actions`, or a tool reply that says "This change fired auto
actions", can carry a prompt. `lpm actions run` prints each prompt in full.

1. Treat the prompt as an instruction for the issue that holds the action.
2. Do the work that the prompt asks for, as you do the work of a task.
3. Add a comment to that issue with `add_comment`. Name the action id and say
   what you did.
4. When you cannot do the work, call `flag_issue` on that issue and say what
   stopped you.

The runner records the prompt as `delivered` before you act. Do not run the
action again to "finish" it.

## Templates and copies

A registry template holds actions in its own `_actions.md`. `save_action` and
`lpm actions add` accept a template id in place of an issue id. The actions of a
template never fire.

`instantiate_template` and `lpm template apply` copy the actions of each
template onto the issue that the template creates:

- The copy fills the parameters into the title, the command and the prompt.
- An explicit source that names a template of the same subtree points at the
  issue that the template created.
- An explicit source that names another template is dropped, because the
  registry is not on the board.
- The key `fired` stays.

`copy_documents`, `lpm copy` and Duplicate in the web app copy the actions of
each copied document:

- An explicit source that names a copied issue points at its copy.
- An explicit source that names an issue outside the copy stays.
- The key `fired` and the run log stay. An action that fired on the original
  has fired on the copy. Reset the action on the copy to fire it again.
- A `running` claim is dropped, because no runner finishes it on the copy.

A relation source (`upstream`, `children` and the others) reads the relations
of the copy. A copy drops each dependency that leaves the copied set, so an
`upstream` trigger on a copy reads no issue until somebody links one.

A copied command keeps its approval only when its text stays the same. A
command with parameters filled in has a new text, so it waits for a person.

## The MCP tools

| Tool | What it does |
| --- | --- |
| `list_actions` | Every action on the board, with its state. With `issue` (an issue or a template id), the actions of one holder and its run log. With `due_only`, only the actions that the next run fires. |
| `save_action` | Adds an action to an issue or a template. With `replace: true`, it changes an action and keeps its run state. It never approves a command. |
| `remove_action` | Removes one action. The run log keeps its entries. |
| `run_actions` | Fires the due actions, or one action with `issue` and `action`. `mode` limits the run to one mode. `force` fires a named action whose trigger does not hold. `dry_run` fires nothing. The reply holds the prompts. |
| `reset_action` | Lets one action, or every action of an issue, fire again. |

A read-only server registers `list_actions` only.

```
list_actions { issue: "LP-12" }
save_action { issue: "LP-12", id: "docs", title: "Write the docs",
              when: { source: "upstream", status: ["done"] },
              prompt: "LP-11 is done. Update the user guide for its changes." }
save_action { issue: "LP-30", id: "due-soon",
              when: { source: "self",
                      attributes: { priority: ["high", "critical"] },
                      dates: { needed_by: { on_or_before: "today+2" } } },
              prompt: "LP-30 is due in two days. Tell its assignee." }
save_action { issue: "LP-12", id: "docs", replace: true, mode: "auto",
              when: { source: "upstream", status: ["done"] }, prompt: "..." }
run_actions {}
run_actions { issue: "LP-12", action: "docs", dry_run: true }
reset_action { issue: "LP-12", action: "docs" }
remove_action { issue: "LP-12", action: "docs" }
```

A `save_action` with `replace: true` replaces the whole definition. Send every
key that the action keeps, not only the keys that change.

## The CLI

```bash
lpm actions [list] [<issue>] [--due] [--json]
lpm actions show <issue>
lpm actions add <issue> <action> --status | --flag | --attr | --date ... [options]
lpm actions edit <issue> <action> [options]
lpm actions rm <issue> <action>
lpm actions run [<issue> [<action>]] [--mode manual|auto] [--force] [--dry-run]
                [--workspace <dir>] [--quiet] [--json]
lpm actions reset <issue> [<action>]
lpm actions approve [<issue> [<action>]]
```

The options of `add` and `edit` are `--title`, `--mode`, `--source`,
`--status`, `--flag`, `--attr`, `--date`, `--match`, `--run`, `--run-in`,
`--prompt`, `--prompt-file` and `--timeout`. `--source` takes a relation or issue ids
separated by commas. `edit` keeps each value that you do not give. An empty
value clears a list or removes a text, for example `--status ""` or
`--run ""`.

`--attr` and `--date` hold one test each. You can give them several times.

| Flag | Test |
| --- | --- |
| `--attr "priority=high,critical"` | `priority: { in: [high, critical] }` |
| `--attr "priority!=low"` | `priority: { not_in: [low] }` |
| `--attr "story_points>=5"` | `story_points: { gte: 5 }`. The flag also accepts `>`, `<` and `<=`. |
| `--attr "labels~backend"` | `labels: { contains: backend }` |
| `--attr "reviewer?"`, `--attr "!reviewer?"` | `reviewer: { set: true }`, `reviewer: { set: false }` |
| `--date "needed_by<=today+2"` | `needed_by: { on_or_before: today+2 }`. The flag also accepts `<`, `>`, `>=` and `=`. |

Each subcommand except `run` accepts a template id in place of an issue id.
`run --force` needs an issue id. `run --dry-run` prints what is due and fires
nothing. `run --quiet` prints nothing when no action fired. `run` exits with 1
when a command failed.

## Running the actions from an agent hook

`lpm actions run --quiet` prints each prompt in full, and prints nothing when no
action is due. A hook of the agent host can call it after each turn. An example
for Claude Code, in `.claude/settings.json`:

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
documentation of the host for the events whose output reaches the agent.

The hook names no issue, so it never fires an action with `run_in: workspace` and
prints nothing about it.

## The web app

The web app of `lpm ui` writes actions straight to disk, like comments and
flags. Push does not apply to actions, and the view does not queue them.

- **The card.** An issue that holds actions shows the mark ⚡ with the number of
  actions. The colour of the mark is the state that needs attention first, in
  this order: failed, approval, due, running, waiting, done. An issue whose
  change can fire an action of another issue shows the dashed mark ↯.
- **The issue window.** A double-click on a card opens the issue window. Its top
  bar has the button "Actions", with ⚡ and the number of actions. The button
  opens the actions window. An issue that is not saved yet has the button
  turned off.
- **The actions window.** The left column lists the actions of the issue, and
  "+ New action" adds one. The right column shows the state of the selected
  action, its form and its run log. The form has two groups. "Trigger" holds
  the source issues, the match, the status, the flag, the attribute tests and
  the date tests. "Action" holds the command, its folder, the prompt and the
  timeout. The
  buttons are Approve command, Run now, Run anyway, Reset and Delete.
- **The side panel.** The section "Actions" lists the actions of the selected
  issue or template, with the same buttons and a smaller form.
- **The drawer.** The tab "Actions" lists every action on the board. "Run due
  actions" fires every due action.
- **The confirmation.** The Run buttons of an action with `run_in: workspace` show
  the folder and its git branch first. The person continues or cancels.
- **Notices.** When an action fired since the last read of the board, the app
  shows a notice.

A template shows no Run buttons. The static viewer of `lpm export` shows the
marks, and no command and no prompt.

## `lpm check`

`lpm check` and `check_board` report these warnings. `--fix` does not repair
them:

- a file whose frontmatter is not valid YAML, or whose key `actions` is not a
  list;
- an entry that the definition rules refuse, with each problem;
- an action id that one issue uses twice;
- a trigger that names a status, a flag, an attribute or a date field that the
  board does not have;
- an explicit source id that names no issue.

The runner does not fire a refused entry. An entry with an unknown status is
valid, and it never fires.

## Recipes

| Goal | Holder | Trigger | Action |
| --- | --- | --- | --- |
| Commit when the story before is done | The later story | `source: upstream`, `status: [done]` | `mode: auto`, `run: git commit -am "..."` |
| Remove a worktree when the upstream feature is done | The downstream feature | `source: upstream`, `status: [done]` | `prompt` that names the worktree, or `run: git worktree remove <path>` |
| Send an email when an upstream story asks for help | The downstream story | `source: upstream`, `flag: [help]`, `match: any` | `mode: auto`, `run:` a mail or chat command that reads `$LPM_ACTION_SOURCES` |
| Plan the retrospective when every feature is done | The epic | `source: children`, `status: [done]` | `prompt: Plan the retrospective of the epic.` |
| Warn two days before a date | The story | `source: self`, `dates: { needed_by: { on_or_before: today+2 } }` | `prompt`. Run `lpm actions run` each day from a scheduler. |
| Review large stories | The feature | `source: children`, `attributes: { story_points: { gte: 8 } }`, `match: any` | `prompt: Split the large story.` |
| Save a report of the code of a story | The story | `source: self`, `status: [in_progress]` | `run_in: workspace`, `run: ./scripts/report.sh`. The agent runs `lpm actions run <issue> <action>` from its worktree. |
| Give each new feature from a template its cleanup | The registry template | Any trigger | The action fires on each issue that `instantiate_template` creates. |

Replace `done`, `help`, `needed_by` and `story_points` with the names that
`board_overview` gives for the board.

## Examples

Each example uses the statuses of a scrum board.

**Hand the result to the next story.** LP-12 depends on LP-11. The prompt gives the
agent of LP-12 the facts that LP-11 found.

```
save_action { issue: "LP-12", id: "handover", title: "Read what LP-11 decided",
              when: { source: "upstream", status: ["done"] },
              prompt: "Read the last comments of the upstream stories. When one of them changed an interface that LP-12 uses, correct the requirements of LP-12 and say so in a comment." }
```

**Write the release notes when all features are done.** The epic holds the action.

```
save_action { issue: "LP-2", id: "release-notes",
              when: { source: "children", status: ["done"] },
              prompt: "Every feature of LP-2 is done. Write the release notes in CHANGELOG.md: one line for each feature, with its id." }
```

**Collect the evidence when a feature waits for its review.** The board needs a
review gate, or the feature needs completion conditions.

```
save_action { issue: "LP-3", id: "evidence",
              when: { source: "self", status: ["to_review"] },
              prompt: "Add a comment to LP-3 for the reviewer. List the commits of each story, the test command and its result." }
```

**Send a message when an upstream story asks for help.** The address of the webhook
comes from the environment. The script reads `LPM_ACTION_ISSUE` and
`LPM_ACTION_SOURCES`.

```bash
lpm actions add LP-12 notify --mode auto --source upstream --flag help --match any \
  --run "node scripts/notify-chat.mjs" --timeout 30
```

**Prepare the workspace when a story starts.**

```bash
lpm actions add LP-12 install --mode auto --source self --status in_progress \
  --run "npm ci" --timeout 600
```

**Deploy to staging when every story is done.** A person starts it with
`lpm actions run LP-3 staging`.

```bash
lpm actions add LP-3 staging --source children --status done \
  --run "npm run deploy:staging" --timeout 900
```

**Measure the result one week after the story closed.** A scheduler runs
`lpm actions run --quiet` each day. A later change of the story moves the date.

```bash
lpm actions add LP-12 measure --source self --status done --date "updated<=today-7" \
  --prompt "LP-12 closed a week ago. Compare the error rate with the goal in its body, and add the numbers in a comment."
```

**Escalate work that stopped.**

```
save_action { issue: "LP-2", id: "escalate",
              when: { source: "children", flag: ["blocked"], match: "any" },
              prompt: "A feature of LP-2 is blocked. Read its flag comment. Answer it, or name the person who can." }
```

### Actions together with conditions

A `status` test waits until the completion conditions of the source issue pass. The
two together make a safe chain:

1. LP-11 has the condition `npm test`. It closes only when the tests pass.
2. LP-12 has an action with `source: upstream` and `status: [done]`.
3. The action fires only after LP-11 passed its tests.

```bash
lpm conditions add LP-11 tests --run "npm test"
lpm actions add LP-12 staging --source upstream --status done --run "npm run deploy:staging"
```

Do not use an action to check the work of an issue. The action fires after the
issue closed, and a failed action does not open the issue again.

## Hard rules

- Read the statuses and attributes of the board before you write a trigger.
- Do not edit `_actions.md` by hand. Use `save_action`, `remove_action` and
  `reset_action`, or `lpm actions`.
- Do not approve a command. Ask a person, and name the issue, the action and the
  command.
- Do what a delivered prompt says, and record it in a comment on the issue that
  holds the action.
- Do not write a password, a token or a private address in `run` or `prompt`.
- Do not reset an action to make it fire again unless the person or the plan
  asks for a second run.
- Do not use `force` to skip a trigger that does not hold, unless a person asks
  for it.
- Write the title and the prompt in plain technical English. Load
  `lpm-writing` before you write them.

## Known limits

- A date trigger fires at the next run after its day. It fires on the day only
  when something runs `lpm actions run` on that day.
- A trigger reads the status, the flag, the attributes and the dates of its
  source issues. It does not read their body, comments or assignee.
- A runner that stops between the claim and the record leaves the result
  `running`. Reset the action to fire it again.
- The runner fires the due actions one after the other. It does not run two
  commands at the same time.

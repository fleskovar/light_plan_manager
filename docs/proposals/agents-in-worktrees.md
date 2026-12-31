# Proposal: support for agents that work in git worktrees

Status of parts 1 and 2: accepted on 2026-12-31 with the decisions below, and
implemented after `lpm` 0.1.16. The references are [actions.md](../actions.md) and
[work-branch.md](../work-branch.md).
Status of part 3: accepted on 2026-12-31, and implemented after `lpm` 0.1.16.
`lpm queue agent` and `lpm queue simulate` get the option in a later change.
The tests and the names of files are for `lpm` 0.1.16.

This document describes three additions to `lpm`. They do not depend on each other,
and each one is a separate change. The terms are in
[GLOSSARY.md](../../GLOSSARY.md).

| Part | Request | New key |
| --- | --- | --- |
| [1](#part-1-run-the-command-of-an-action-in-the-workspace) | An action can say that its command runs in the workspace, as a condition does | `run_in` on an action |
| [2](#part-2-return-the-branch-of-an-issue) | A board says which git branch belongs to an issue, and `lpm` returns its name | `branch` on an issue type |
| [3](#part-3-filter-the-queue-by-status) | A caller can ask the queue for the work of some statuses only | None. `next_tasks` gets the parameter `status` |

A board that uses neither key keeps its behaviour, with one exception in part 1. An action
with an unknown key stops firing until a person corrects it.

## Decisions of the review

The text below already contains these decisions. They are for parts 1 and 2. The
review did not include part 3.

| Subject | Decision |
| --- | --- |
| Scope | Both parts are accepted, as two separate changes |
| Name of the key | `run_in: project` or `run_in: workspace` |
| A run without an issue id | It never fires an action with `run_in: workspace` |
| How an agent learns about its action | The brief lists the actions that must run in the workspace |
| Unknown keys on an action | They are a problem, as they are on a condition |
| The Run button of the web app | It shows the folder and its git branch, and asks for a confirmation |
| MCP tool `run_actions` | It returns the folder of each command. It gets no `workspace` parameter in this version |
| Name for the branch of an issue | "Work branch" in the text, and `branch` in the config |
| Storage of the work branch | `lpm` calculates it and never stores it. See [ADR 0001](../adr/0001-calculate-the-work-branch.md) |
| Where the work branch appears | Also in a new command, `lpm branch`, and in the issue panel of the web app |
| `base` | One constant name. It cannot name the branch of an ancestor in this version |
| Layouts of a board | `lpm` adds the line of the work branch when a layout does not use the value |
| Commands of conditions | They get no variables for the branch. They can call `lpm branch` |

## Who needs this

Some projects run several agents on one board at the same time:

- The board is in the main checkout, which stays on the branch `main`.
- Each agent has its own git worktree. `lpm worktree link` connects it to the
  board.
- The agents work on a feature in turn. For example, one agent writes the failing
  tests, and the next agent makes them pass. All stories of a feature use one
  branch.
- When the feature is approved, a command merges its branch into `main`.

The program that starts the agents can be `lpm queue agent`, a script or a
different tool. The proposal does not depend on it.

Three things are difficult in this situation. The command of an action runs in the
wrong checkout (part 1). Nothing on the board says which branch a story uses
(part 2). The program that starts the agents cannot ask for released work only
(part 3). Part 3 is also useful without worktrees.

# Part 1: run the command of an action in the workspace

## The problem

The workspace is the folder where the files change. For an agent, this is its
worktree. `lpm` treats two kinds of command differently:

| Command of | Folder | Code |
| --- | --- | --- |
| A condition | The workspace | `defaultWorkspace` in `src/core/operations/conditions.ts` |
| An action | The project folder of the board, which is the main checkout | `fire` in `src/core/operations/action-runner.ts` uses `board.paths.root` |

An example is an action that saves a report of the code when a story is ready to
close. The action reads the code of `main`, and not the code that the agent
wrote. It also writes the report in the main checkout. The command can end with
exit code 0, so nobody sees the mistake.

## How to see it

Run these commands in an empty folder:

```sh
mkdir shop && cd shop
git init --quiet --initial-branch=main
git commit --quiet --allow-empty -m "start"
lpm init --template kanban --prefix SH --local --no-git
echo ".lpm/" > .gitignore && git add .gitignore && git commit --quiet -m "ignore the board"

lpm new epic "Refunds"
lpm new story "Refund a part of an order" --parent SH-1 --status ready
lpm actions add SH-2 where --title "Show the folder" --status ready --run 'pwd; git branch --show-current'
lpm conditions add SH-2 where --title "Show the folder" --run 'pwd; git branch --show-current; exit 1'

git worktree add -b agent ../shop-agent
cd ../shop-agent
lpm worktree link
lpm actions run SH-2
lpm conditions check SH-2
```

The condition ends with `exit 1` only because `lpm` then prints its output. The
last two commands run in the same worktree, and give different folders:

| Command | Output of `pwd` | Output of `git branch --show-current` |
| --- | --- | --- |
| `lpm actions run SH-2` | `…/shop` | `main` |
| `lpm conditions check SH-2` | `…/shop-agent` | `agent` |

## The behaviour

A definition of an action gets one optional key, `run_in`:

```yaml
actions:
  - id: report
    title: Save a report of the code after this story
    run_in: workspace
    when:
      source: self
      status: [in_progress]
    run: ./scripts/report.sh "$LPM_ACTION_ISSUE"
```

| Value | The folder of the command |
| --- | --- |
| `project` | The project folder of the board. This is the default, and the behaviour of today |
| `workspace` | The folder that `defaultWorkspace` returns. The same rule selects the folder of a condition |

These rules apply:

- **An action without the key does not change.** An example is an action that
  removes the worktree of a finished feature. It must continue to run in the main
  checkout.
- **`run_in: workspace` needs `mode: manual`.** `lpm` refuses it with
  `mode: auto`. The next write of any person or agent fires an auto action, so
  its folder would depend on who made that write.
- **`run_in` needs `run`.** `lpm` refuses the key on an action that has only a
  prompt.
- **An action with `run_in: workspace` fires only when the run names its issue.**
  `lpm actions run` without an issue id reports the action with the outcome
  `needs_issue`, and prints the command that names the issue. The same rule applies
  to `run_actions` and to the button of the web app that runs all due actions.
  The next section gives the reason.
- **`lpm actions run --quiet` without an issue id prints nothing about these
  actions.** An agent hook uses this command, and each agent would otherwise see
  the actions of all other agents.
- **The brief lists these actions.** For each action of the issue with
  `run_in: workspace` that did not fire, it prints the title, the trigger and the
  command, for example `lpm actions run LP-15 report`. If the layout does not use
  the value, `lpm` adds the section at the end, as it does for conditions.
- **`lpm actions run <issue> --workspace <dir>` names a different folder.** The
  option has the same meaning as on `lpm conditions check`. It needs an issue id.
  It has no effect on an action with `run_in: project`.
- **The run log and the result name the folder.** Each log entry with a command
  gets the line `Folder: <path>`. The JSON of the CLI and the reply of
  `run_actions` contain the folder also.
- **An unknown key on an action is a problem.** `lpm` names the key and does not
  fire the action. Without this rule, `run_im: workspace` runs the command in the
  main checkout, and the command can end with exit code 0. The rule covers the
  keys of the action itself, and not the keys inside `when`.
- **The approval does not change.** It covers the text of the command. Conditions
  and actions share the list `approved_commands` today, so an approved text can
  already run in a workspace.

### Why the run must name the issue

`docs/actions.md` recommends a hook that runs
`lpm actions run --quiet --mode manual` after each turn of an agent. The command
names no issue, so it fires the due actions of the full board.

With several agents, the hook of one agent can thus fire the action of a story
that a different agent has. The command would run in the wrong worktree. An action
fires one time, so this run also uses the only run of the action. This is the
same problem that excludes `mode: auto`.

### The web app and the MCP server

The web app and `lpm mcp` run in one folder for their full life. For them,
`defaultWorkspace` uses the folder where the process started, as it does for
conditions.

- **The web app.** `lpm ui` usually runs in the main checkout. Before the Run
  button fires an action with `run_in: workspace`, the web app shows the folder
  and its current git branch. The person then continues or cancels.
- **The MCP server.** Start one server for each worktree. `lpm mcp setup` in a
  linked worktree already writes this configuration. A `workspace` parameter is a
  later change, for `run_actions` and `check_conditions` together.

### Older versions

An `lpm` without this change ignores `run_in` and runs the command in the project
folder. All people and agents of a board must thus update `lpm` before the board
uses the key. The documentation must say this.

## The changes

| Part | Change |
| --- | --- |
| `src/shared/actions.ts` | Read, check and write `run_in`. Refuse an unknown key. Add the outcome `needs_issue`, and the folder in `ActionRunDto` |
| `src/core/operations/action-runner.ts` | Add `workspace` to `RunActionsOptions`. Select the folder in `fire`. Write the folder in the log. Do not fire a workspace action when the run names no issue |
| `src/core/operations/conditions.ts` | Move `defaultWorkspace` to a file that both runners import |
| `src/core/instructions/` | Give the workspace actions to the context templates. Add the section to a brief whose layout does not use the value |
| `src/cli/commands/actions.ts` | Add `--run-in` to `add` and `edit`, and `--workspace` to `run`. `show` prints the value |
| `src/mcp/tools/actions.ts` | Add `run_in` to `save_action`. Describe `needs_issue` in `run_actions` |
| `src/server/routes/actions.ts` | Return the folder and its git branch for the confirmation |
| `web/src/features/actions/` | Add the field to the form of an action. Ask for the confirmation |
| `docs/actions.md`, `assets/skills/lpm-actions.md` | Describe the key, the hook and the older versions |
| `docs/context-templates.md` | Describe the new value of the brief |
| `CHANGELOG.md` | Say that an action with an unknown key does not fire |

## Acceptance criteria

1. From a worktree, `lpm actions run <issue>` runs a command with
   `run_in: workspace` in the worktree.
2. From the same worktree, a command without `run_in` runs in the main checkout.
3. From the main checkout, both commands run in the main checkout.
4. When the project is a subfolder of the repository, the command runs in the
   same subfolder of the worktree.
5. `lpm actions add` refuses `run_in: workspace` with `mode: auto`, and says why.
6. `lpm actions run --workspace <dir>` refuses a path that is not a folder.
7. `lpm template apply` and `lpm copy` keep the key.
8. The run log and the JSON result name the folder of each command.
9. `lpm actions run` without an issue id does not fire an action with
   `run_in: workspace`. It reports `needs_issue`, and the action stays due.
10. With `--quiet`, the same command prints nothing about that action.
11. `lpm actions run --workspace <dir>` without an issue id fails, and says why.
12. The brief of an issue lists its workspace actions that did not fire, also with
    a layout that does not use the value.
13. `lpm check` reports an unknown key on an action, and the action does not fire.
14. The Run button of the web app shows the folder and the branch before it fires a
    workspace action. When the person cancels, the action does not fire.

## Rejected alternatives

- **Run all actions in the workspace.** This changes the actions of today without
  a warning. An action that removes a worktree would run inside that worktree.
- **Give the workspace to the command in an environment variable.** Each command
  must then start with `cd`. A command that forgets it reads the wrong branch and
  can still end with exit code 0.
- **Use a condition.** A condition can run many times, and a check must not change
  anything. A report is a side effect that must occur one time.
- **Name the key `workspace: true`.** It is shorter, but it does not name the
  default.
- **Fire a workspace action from a run without an issue id, and only document the
  risk.** The recommended hook would then fire it in the wrong worktree.
- **Fire it only when the worktree is on the work branch of the issue.** Part 1
  would then depend on part 2.
- **Refuse the Run button of the web app.** This stops a person who works on a
  branch in the main checkout, where the folder is correct.

# Part 2: return the branch of an issue

## The problem

The **work branch** of an issue is the git branch that holds its commits. All
stories of a feature use one work branch, for example `feature/LP-12`. `lpm` has
no place for this rule, so each tool that uses the board must contain it:

- The program that starts the agents reads the parent of the story, then the
  parent of that issue, until it finds a feature. It then makes the name of the
  branch.
- The command that merges an approved feature contains the same name again, and
  the name of the branch that gets the merge.
- A person who opens a story does not see where its commits are.

When two of these places disagree, the agent commits to one branch and the
command merges a different one.

## The behaviour

An issue type gets one optional key, `branch`:

```yaml
issue_types:
  feature:
    label: Feature
    branch:
      name: feature/{id}
      base: main
```

| Key | Meaning |
| --- | --- |
| `name` | The name of the branch. `{id}` becomes the id of the issue that has this type |
| `base` | The branch from which it starts, and which gets the merge |

These rules apply:

- **An issue has the branch of the nearest issue with the key.** `lpm` looks at
  the issue first, then at its ancestors. A story, a bug and a sub-task of the
  feature `LP-12` thus all have the branch `feature/LP-12`.
- **An issue can have no branch.** An epic above the feature is an example. The
  value is then `null`.
- **`lpm` creates, selects and merges no branch.** It only returns the name. The
  tool that has the worktree runs `git`.
- **The name does not depend on git.** `lpm` returns it also when the branch does
  not exist, or when the project is not a git repository.
- **`lpm` never stores the name.** When a story moves to a different feature, its
  work branch changes at once, and its commits stay on the old branch. When a
  person changes `name`, each open issue gets a new name. The documentation must
  describe both cases.
- **`base` is a constant name.** It cannot name the branch of an ancestor. When
  `feature` and `user_story` both have the key, a story with `base: main` does not
  use the branch of its feature. The documentation must say this.
- **A template of the registry has no work branch.** Its value is `null`.
- **`lpm check` refuses a wrong value.** `name` must contain `{id}`, because two
  features must not share a branch. `name` and `base` must be names that git
  accepts for a branch. The expression `GIT_NAME_RE` is not sufficient, because it
  accepts `a..b` and `x.lock`.

`lpm` gives the branch in five places:

1. **`get_document`** returns it for an issue:

   ```json
   { "id": "LP-15", "type": "user_story", "branch": { "name": "feature/LP-12", "base": "main" } }
   ```

2. **The brief** of `get_instructions` and `lpm instructions` gets one line, for
   example ``Branch: `feature/LP-12`, from `main` ``. When a layout of the board
   does not use the value, `lpm` adds the line.
3. **The command of an action** gets `LPM_ACTION_BRANCH` and
   `LPM_ACTION_BRANCH_BASE`. Both are empty for an issue without a branch.
4. **`lpm branch <issue>`** prints the name, so that a script can read it. With
   `--json` it prints the name and the base.
5. **The issue panel of the web app** shows the name and the base.

For an issue without a work branch, `lpm branch` prints nothing on stdout. It
gives the reason on stderr and ends with exit code 1, so that a script does not
continue with an empty name. With `--json`, it prints `null` and ends with exit
code 0.

The command of a condition gets no variables for the branch. It can call
`lpm branch "$LPM_CONDITION_ISSUE"`.

## The changes

| Part | Change |
| --- | --- |
| `src/core/config/schema.ts` | Read and check `branch` on an issue type. Refuse it on the other kinds of type |
| `src/core/config/lookup.ts` | Return the `branch` of a type |
| `src/shared/work-branch.ts`, `src/core/board/work-branch.ts` | Add one function that finds the branch of an issue. All the parts below use it, and the web app also |
| `src/mcp/tools/read.ts` | Add `branch` to the reply of `get_document` for an issue |
| `src/core/instructions/context.ts`, `templates/context/` | Give the branch to the context templates, and print the line |
| `src/core/operations/action-runner.ts` | Set the two variables |
| `src/cli/commands/branch.ts`, `src/cli/index.ts` | Add the command `lpm branch` |
| `src/server/`, `web/src/` | Give the branch to the issue panel, and show it |
| `docs/work-branch.md`, `docs/architecture.md`, `docs/context-templates.md`, `assets/skills/lpm-board-setup.md` | Describe the key, the command and the value of the brief |

## Acceptance criteria

The board of these criteria has the key on the type `feature`, as in the example.

1. A story in the feature `LP-12` returns the branch `feature/LP-12` and the base
   `main`.
2. The feature `LP-12` returns the same branch.
3. An issue two levels below the feature returns the same branch.
4. An epic above the feature returns `null`.
5. When the types `feature` and `user_story` both have the key, a story returns
   its own branch.
6. A story that moves to a different feature returns the branch of that feature.
7. `lpm check` refuses a `name` without `{id}`, and says why. It also refuses a
   `name` or a `base` that git does not accept, such as `a..{id}`.
8. On a board without the key, the brief does not change.
9. `lpm` runs no `git` command for this key.
10. `lpm branch` prints `feature/LP-12` for a story in that feature. With `--json`,
    it prints the name and the base.
11. For the epic, `lpm branch` prints nothing on stdout and ends with exit code 1.
    With `--json`, it prints `null` and ends with exit code 0.
12. A brief with a layout that does not use the value contains the line of the
    branch.
13. The issue panel of the web app shows the branch of a story.
14. A template of the registry returns `null`.

## Rejected alternatives

- **An attribute `branch` on each issue.** A person or an agent must write it on
  each new story. A wrong value sends the commits to a wrong branch, and no check
  finds it.
- **`lpm` creates and selects the branch.** `lpm` can run in the main checkout
  while the agent works in a worktree. It would thus change the files of the wrong
  folder.
- **Each tool keeps its own rule.** This is the situation of today.
- **`lpm` stores the name on the issue when the work starts.** The name survives a
  move of the story. But two stories of one feature can then have different names.

## Later changes

`base` could accept the branch of an ancestor, so that the branch of a story can
start from the branch of its feature. A form such as `base: "{parent}"` does not
break a board, because this version refuses braces in `base`.

# Part 3: filter the queue by status

## The problem

The template `kanban` has the statuses `backlog` and `ready`. A team can use them
as a gate: a person moves a story to `ready` when an agent can start it. The queue
does not know this gate. It offers each issue that is not active, not finished and
not blocked, so it also offers the stories in `backlog`.

A program that starts agents must thus filter the reply of `next_tasks` itself.
This filter is not reliable, because `next_tasks` returns 50 issues or fewer:

- The queue compares the priority before the status. A story in `backlog` with the
  priority `high` comes before a story in `ready` with the priority `medium`.
- When the first 50 issues are all in `backlog`, the reply contains no story that
  can start. The program cannot ask for the issues after them.
- The agents then stop, although the board has work for them.

`lpm task next --limit` has no maximum, so a person can see the full queue. Only
the MCP tool has this limit.

## How to see it

Run these commands in an empty folder:

```sh
mkdir queue && cd queue
lpm init --template kanban --prefix SH --local --no-git
lpm new person "Agent" && lpm me "Agent"
lpm new epic "Refunds"
for n in $(seq 50); do
  lpm new story "Idea $n" --parent SH-1 --assignee Agent --set priority=high
done
lpm new story "Refund an order" --parent SH-1 --assignee Agent --status ready --set priority=medium

lpm task next --limit 50 | grep -c "Refund an order"
lpm task next --limit 51 | grep -c "Refund an order"
```

The first count is `0` and the second count is `1`. The only story that is ready
has position 51. `next_tasks` with `limit: 50` returns 50 stories in `backlog`, and
it refuses `limit: 51`.

## The behaviour

`next_tasks` gets one optional parameter, `status`. It is a list of status ids:

```json
{ "assignee": "RS-1", "status": ["ready"], "limit": 1 }
```

`lpm task next` and `lpm task start` get the same filter as an option. A person can
repeat it:

```sh
lpm task next --status ready
```

These rules apply:

- **A call without the filter does not change.** The queue offers the same issues in
  the same order as today.
- **`lpm` applies the filter before the limit.** In the example, the call with
  `limit: 1` returns the story that is ready.
- **The filter does not change the order.** It only removes issues.
- **The filter applies to work, and not to reviews.** An item with the stage
  `review` stays in the reply. Its status is `awaiting_review` in the template
  `kanban`, so `status: ["ready"]` would hide each review without a warning.
- **The filter only removes issues that the queue offers.** The queue never offers
  an active or a finished issue, so `status: ["in_progress"]` returns no work.
- **An unknown status is an error.** The message names the statuses of the board. An
  empty reply would look like a board without work. An empty list is also an error.
- **`lpm task start <id>` refuses the filter.** The person already named the issue.
- **An empty result names the filter.** `lpm task next` says that the filter
  `--status` is active, as it does for the scope of a profile.

### Older versions

`next_tasks` of `lpm` 0.1.16 ignores an unknown parameter. It returns the full
queue, with no error. A program that must work with older versions must continue to
check the status of each issue in the reply. The documentation must say this.

## The changes

| Part | Change |
| --- | --- |
| `src/core/board/tasks/ranking.ts` | Add `statuses` to `TaskOptions`. Apply it in `candidatesFor`, and only to the stage `work` |
| `src/mcp/tools/work.ts` | Add `status` to `next_tasks`. Refuse an unknown status |
| `src/cli/commands/task.ts` | Add `--status` to `next` and `start`. Name the filter in the output |
| `test/tasks.test.ts`, `test/mcp.test.ts` | Test the criteria below |
| `README.md`, `assets/skills/lpm.md`, `assets/skills/lpm-delivery.md` | Describe the parameter and the option |

## Acceptance criteria

The board of these criteria is the board of the example. The numbers are for the
assignee `RS-1`.

1. `next_tasks` with `status: ["ready"]` and `limit: 1` returns the story "Refund an
   order".
2. `next_tasks` without `status` returns the same issues in the same order as
   before.
3. `next_tasks` with `status: ["backlog", "ready"]` and `limit: 50` returns the same
   issues as a call without `status`.
4. When all stories of an epic are finished and the epic waits for its review,
   `next_tasks` with `status: ["ready"]` returns the epic to its assignee, with the
   stage `review`.
5. A blocked story in `ready` is not in the reply.
6. `next_tasks` with `status: ["redy"]` returns an error that names the statuses of
   the board. An empty list returns an error also.
7. `lpm task next --status ready` prints only the story that is ready.
8. `lpm task start --status ready` claims that story.
9. `lpm task start SH-2 --status ready` fails, and says why.

## Rejected alternatives

- **Increase the maximum of 50.** The problem comes back on a larger board, and each
  call returns more text that the caller does not use.
- **Return the queue in pages.** A caller must then read many pages to find one
  story. Another agent can change the queue between two pages.
- **Never offer an issue in the default status.** This changes the queue of each
  board that has no gate. On such a board, the agents take their work from
  `backlog`.
- **Add the stories in `backlog` to `queue_excluded`.** The key lists issue ids. A
  person must then add each new story, and remove it when it is ready.
- **Use `list_documents` with `status`.** It has this filter, but it does not have
  the order of the queue, and it does not say if an issue is blocked.
- **Apply the filter to reviews also.** A caller must then know the status of the
  review gate on each board. If it does not, the reviews stop without a warning.

## Later changes

`lpm queue agent` and `lpm queue simulate` do not get the option in this change. The
two commands must agree, and the simulator also needs a new reason for an issue that
the filter removes. With `statuses` in `TaskOptions`, that change is small.

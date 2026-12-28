# Proposal: completion conditions

Status: accepted on 2026-12-28 with the changes below, and implemented. The
reference is [../conditions.md](../conditions.md).

## Decisions of the review

The rest of this document is the original proposal. Where it disagrees with this
table, the table is correct.

| Subject | Decision |
| --- | --- |
| The central rule | The record in `_conditions.md` is the source of truth. An issue in the first end state with conditions and without a record is unverified, whatever path closed it |
| Closing paths | No path refuses the write except `lpm task done` and `finish_task`. The other paths write, run the conditions and move the issue back on a failure |
| Unverified | It counts as open for dependents and for the roll-up |
| Protection | The conditions find mistakes only. There is no digest and no `lpm conditions accept` |
| End states | Only the first end state needs the conditions |
| Handover | A later claim keeps the baseline. `lpm conditions begin --replace` makes a new one |
| Changes that exist at the start | The baseline holds a digest of each file that differs from the commit, so the work of an earlier task does not count |
| Authoring | The CLI and the MCP tools. The MCP tools refuse a change after the start |
| Approval | A start with an unapproved command is refused before the claim |
| Parents | A parent with conditions uses the review gate, also without `rollup: review`. The first claim inside it makes its baseline |
| `lpm queue agent` | On a failure it flags the issue `help`, adds the report, commits nothing and continues |
| Slow checks in MCP | The tool replies `running` after about 45 seconds. The next call returns the result |
| Remote pull | It runs the conditions and prints the report. It does not move the issue back |
| Name | "conditions" for this feature, and "trigger" for actions |

Not in this release: conditions for an issue type, conditions in templates,
copies of conditions, an editor in the web app, and the change in `asm`.

## The request

Let an issue say what must be true before it closes, and let `lpm` check it.
When a condition fails, `lpm` refuses to close the issue and says why. The check
uses files, commands and numbers, and no model.

Examples of conditions:

- At least one document in `docs/` changes.
- The file `docs/guide.md` changes.
- No file in `src/` changes.
- The project has at least 3 more tests than at the start of the work.
- The command `npm test` passes.

## The problem

An agent decides alone that its work is complete. `lpm` does not compare this
decision with the result.

Each of these paths closes an issue without a look at the project:

| Path | Code |
| --- | --- |
| `lpm task done` | `src/cli/commands/task.ts` |
| The MCP tool `finish_task` | `src/mcp/tools/work.ts` |
| `lpm queue agent` | `src/runner/loop.ts`, after `outcome.completed` |
| `lpm move --status` and a push of the web app | `moveNode` in `src/core/operations/move.ts`, `src/sync/patch.ts` |

The first two call `assertReviewClosable`, which only looks for open issues
inside a review.

A test of agentic-session-manager (`asm`) on 2026-12-27 showed the effect. `asm`
is a tool that gives the tickets of a board to agents. The agent ended with the
text "Which one do you want, A or B?" and changed no file. The ticket closed, so
the issues that depend on it could start. `asm` now plans to make the agent
declare a result, but an agent can still declare a wrong one.

The existing functions do not solve this:

- **Acceptance criteria** are text in the body. Only a person or a model can
  judge them.
- **Actions** fire after a change of the board (`docs/actions.md`). They cannot
  refuse the change.
- **Review gates** apply to a parent. They find a wrong story late, and they need
  a reviewer for each defect that a command can find.

## The behaviour

### A condition on an issue

The file `_conditions.md` is in the folder of the issue, beside `_issue.md`. This
is the same method as `_actions.md`, so a board without conditions loads as it
does today.

```yaml
---
conditions:
  - id: tests-pass
    use: tests-pass              # defined in .lpm/config.yml
  - id: new-tests
    title: At least 3 new tests
    use: test-count
    increases_by: 3
  - id: guide
    title: The user guide changes
    kind: files
    changed: [docs/guide.md]
---
```

There are three kinds:

| Kind | Keys | Passes when |
| --- | --- | --- |
| `files` | `changed`: globs. `at_least`: a number, default 1 | At least this number of matching files is new, modified or renamed |
| `files` | `unchanged`: globs | No matching file is new, modified, renamed or deleted |
| `command` | `run`, `timeout` | The command ends with exit code 0 |
| `measure` | `run`, `timeout`, and one or more of `increases_by`, `at_least`, `at_most` | The command prints one number, and the number meets each limit |

- `changed: ["**"]` means "any file". `unchanged: ["**"]` means "no file", for
  example for a research issue.
- `increases_by: 0` means "the number does not decrease".
- `lpm` ignores the files of the board itself.

### Conditions that the board defines

A team writes a command one time in `.lpm/config.yml`, and an issue names it with
`use`. A key in the issue replaces the same key of the definition. An issue
cannot replace `run`.

```yaml
conditions:
  tests-pass:
    title: All tests pass
    kind: command
    run: npm test
    timeout: 900
  test-count:
    title: Number of tests
    kind: measure
    run: npx vitest list --json | jq length

issue_types:
  user_story:
    conditions: [tests-pass]     # each user story has this condition
```

A planner can then write "at least 3 new tests" and does not have to know the
test tool.

### The start of the work

`increases_by` and `files` compare the result with the start. The **baseline** is
the git commit and the numbers of the `measure` conditions at that moment.

- `lpm conditions begin <issue>` writes the baseline in `_conditions.md`.
- `lpm task start` and `start_task` run it after the claim, when the issue has
  conditions that need a baseline.
- A program that prepares the folder after the claim, such as `asm`, runs `begin`
  itself. It must do this after it updates the branch, or the files of other
  people count as changes.
- `begin` refuses a second baseline for the same claim. Without this rule, an
  agent can move the start. A new claim deletes the baseline.

A file counts as changed when it is different from the commit of the baseline,
committed or not. Thus the result is the same if the agent commits or not.

### The attempt to close

One new operation, `attemptCompletion`, checks all conditions of an issue. If all
of them pass, it closes the issue with `moveNode`. If not, it changes nothing.

| Path | Use of the operation |
| --- | --- |
| `lpm task done`, `finish_task`, `lpm queue agent` | They call it in place of `moveNode` |
| `lpm move --status done`, a push of the web app | They refuse an issue that has conditions, and name the command to use |
| The status roll-up of a parent | A parent with conditions waits for a person or a review and does not close alone |
| `lpm conditions check <issue>` | Runs the same check and never closes the issue. An agent uses it during the work |

All conditions run, also after one fails, so the agent gets the full list one
time:

```text
$ lpm task done LP-12
LP-12 is not complete. 2 of 3 conditions passed.

  passed  tests-pass   All tests pass
  FAILED  new-tests    At least 3 new tests: 141 at the start, 142 now, 144 needed
  passed  guide        The user guide changes: docs/guide.md
```

The exit code is 1. With `--json`, and in the reply of `finish_task`, the result
has this form:

```json
{
  "issue": "LP-12",
  "complete": false,
  "conditions": [
    { "id": "new-tests", "title": "At least 3 new tests", "result": "failed",
      "reason": "141 at the start, 142 now, 144 needed" }
  ]
}
```

| Result | Meaning | Closes the issue |
| --- | --- | --- |
| `passed` | The condition is true | Yes, if all others pass |
| `failed` | The condition is false. For a command, `reason` has the last part of its output | No |
| `approval` | Nobody on this computer approved the command | No |
| `error` | There is no answer: no baseline, a timeout, or an output that is not a number | No |

### An override by a person

`lpm task done LP-12 --override new-tests --comment "The tests moved to LP-15"`
closes the issue with a failed condition. The command needs the comment. The activity
section of the issue records the person, the condition and the comment.

The MCP tools have no override. An agent that cannot meet a condition uses
`flag_issue`.

## The brief

`lpm instructions` lists the conditions with their titles and their limits, so
that the agent knows them before it starts. It also names
`lpm conditions check`.

## Security

- **Commands need an approval.** A command arrives with `lpm git pull`, from an
  agent or from an edit by hand. The rule of actions applies: a person approves
  the text of the command on each computer. The two features can share
  `approved_commands` in `.lpm/local.json`.
- **An agent must not weaken its own conditions.** The baseline stores a digest of
  the conditions. If they are different at the attempt, the result is `failed`
  until a person runs `lpm conditions accept <issue>`.
- **This is not a sandbox.** An agent with shell access can edit a test, a script
  or the files of the board. The conditions find mistakes and early endings, and
  do not stop an attack.

## The library and the folder

A worker can have its board and its work in different folders, for example with
git worktrees. Each operation thus needs two folders: the board, and the
workspace where the files change and the commands run.

`asm` uses `light-plan` as a library. It needs these functions in
`src/core/index.ts`:

```ts
beginConditions(board, issue, { workspace }): Promise<Baseline>
checkConditions(board, issue, { workspace }): Promise<ConditionReport>
attemptCompletion(board, issue, { workspace, comment }): Promise<CompletionResult>
```

They run commands, so they must not hold the lock of the board during a command.
`attemptCompletion` reads the issue again under the lock before it closes it.

`asm` will use them in this way:

1. It claims a ticket, updates the branch and calls `beginConditions`.
2. The agent calls the tool `complete_ticket` of `asm`.
3. `asm` calls `checkConditions`. If a condition fails, the agent gets the report
   and continues to work.
4. After the limit of attempts, `asm` gives the ticket to the next agent or to a
   person, with the report.

## Templates and copies

- A registry template can have conditions. `lpm template apply` copies them and
  fills in the parameters, for example `increases_by: "{{tests}}"`.
- `lpm copy` copies the conditions and drops the baseline.
- A command with a parameter gets a new text, so it needs a new approval.

## Acceptance criteria

- [ ] An issue with `changed: [docs/guide.md]` does not close while this file is
      the same as in the baseline. It closes after the file changes, committed or
      not.
- [ ] An issue with `use: test-count` and `increases_by: 3` closes with 144 tests
      and not with 143, when the baseline is 141.
- [ ] An issue with a `command` condition does not close when the command ends
      with an exit code other than 0. The reply has the last part of the output.
- [ ] A refused attempt changes no file of the board.
- [ ] A command without an approval does not run, and the issue does not close.
- [ ] Each of the four paths of the section "The problem" obeys the conditions.
- [ ] The MCP tools cannot override a condition.
- [ ] An issue without conditions closes as it does in version 0.1.15.

## Rejected alternatives

| Alternative | Why not |
| --- | --- |
| Read the conditions from the text of the acceptance criteria | "Add some tests" has no exact meaning. A model must read it, and the result can change |
| Use the check boxes of the body | The agent that does the work also ticks the boxes |
| Add a trigger "before done" to actions | An action fires one time and does not refuse a change. A condition must run at each attempt and leave no run state |
| Put the check only in `asm` | People and other agents close issues with `lpm` directly. The planner also has to write the condition on the board |

## Delivery in steps

Each step is useful alone:

1. `files` and `command`, `lpm conditions check`, `lpm task done` and
   `finish_task`, with the approval of commands and the library functions.
2. `measure` with the baseline numbers.
3. Definitions in `.lpm/config.yml` and conditions for each issue type.
4. The brief, the templates, the skills `lpm-writing-items` and `lpm-delivery`,
   and the web app.

## Open questions

1. **Is the name correct?** `lpm check` already checks the board, so
   `lpm checks` would be easy to confuse. The proposal thus uses "conditions".
   Actions use the word "condition" for a trigger in the documentation.
   Recommendation: keep "conditions" for this feature and "trigger" for actions.
2. **Must a remote tracker obey the conditions?** An issue can close in Jira or
   GitHub, and the sync then closes it on the board. Recommendation: accept the
   change, and let `lpm check` report the issue. The board cannot refuse a change
   that already happened.
3. **Must a parent with conditions close alone when they pass?** The roll-up runs
   in each write, and a command can take minutes. Recommendation: no, as in the
   table above.

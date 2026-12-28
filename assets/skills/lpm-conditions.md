---
name: lpm-conditions
description: "How to give an issue on a light-plan board completion conditions: files that must change, commands that must pass and numbers that must be in a limit before the issue closes. Load this before you plan work whose result a file, a command or a number can prove, before you add, change or remove a condition, when `finish_task` or `lpm task done` refuses to close an issue, when `start_task` refuses because a command waits for an approval, when an issue is \"unverified\", when you see a file `_conditions.md`, or when a task involves `lpm conditions` or the MCP tools save_condition, remove_condition or check_conditions. It gives when to use a condition and when not to, examples for each type of work, the three kinds, shared definitions in .lpm/config.yml, the baseline, the approval of commands, and what to do when a condition fails."
roles:
  - developer
  - pm
---

# Completion conditions: what must be true before an issue closes

A **completion condition** is a test that `lpm` runs when an issue closes. It
reads files, commands and numbers. No model takes part. `finish_task` and
`lpm task done` close the issue only when all of its conditions pass. Examples:

- The file `docs/guide.md` changes.
- No file in `src/generated/` changes.
- The command `npm test` passes.
- The project has at least 3 more tests than at the start of the work.

Conditions find mistakes and work that ended too early. They are not a sandbox.
They do not replace a review.

## Choose the correct tool

| You want | Use |
| --- | --- |
| Stop an issue from closing before a result exists | A condition |
| Start work after something changes on the board | An action (`lpm-actions`) |
| Make one issue wait for another issue | A dependency (`link_issues`) |
| Make a person judge the parts of a feature together | A review gate (`lpm-review-gates`) |
| State a result that only a person can judge | An acceptance criterion in the body |

A condition and an action work well together. The condition proves that LP-11 is
complete. The action on LP-12 then starts the next work. A trigger on the end
status of LP-11 does not fire while the conditions of LP-11 have not passed.

## When to use a condition

Add a condition when all of these facts are true:

- The issue needs the result. Without the result, the issue is not complete.
- A file, an exit code or one number can prove the result.
- The proof gives the same answer each time.
- The check ends in a few minutes.

These cases give the most value:

- An agent works without a person who watches, for example in `lpm queue agent`.
- People often forget the result: the tests, the documentation, the changelog.
- A limit must hold while other work goes on: the coverage, the bundle size.
- A folder must stay as it is: generated code, a public contract, a lock file.

Do not add a condition in these cases:

- A person must judge the result, for example "the text is clear".
- The command depends on a service that is often not available.
- The result does not belong to this issue. A wrong condition stops correct work.
- The condition repeats another one. `npm test` includes the test of one module.

### Recommendations

1. **Use one to four conditions on an issue.** Each one has a cost: a run, an
   approval and a possible false alarm.
2. **Combine a command with a change.** `npm test` often passes before the work
   starts, so it proves only that nothing broke. Add `changed: ["test/**"]` or a
   number that must grow, to prove that the work exists.
3. **Put fast checks on a story and slow checks on its feature.** A story can run
   the tests of one module. The feature can run the full suite.
4. **Name the smallest pattern that proves the result.** `docs/refunds.md` is
   better than `docs/**`, and `docs/**` is better than `**`.
5. **Put a command that many issues use in `.lpm/config.yml`.** See
   [Shared definitions](#shared-definitions).
6. **Write the conditions before the work starts.** The MCP tools refuse a change
   after the first claim.
7. **Write the same result in the acceptance criteria.** The person who reads the
   story must know the goal without the file `_conditions.md`.
8. **Set `timeout` for a slow command.** The default is 300 seconds.
9. **Tell the person which commands wait for an approval.** The issue cannot start
   until then.

## The three kinds

| Kind | Keys | Passes when |
| --- | --- | --- |
| `files` | `changed`, `at_least` (default 1) | At least this number of matching files is new, changed or renamed |
| `files` | `unchanged` | No matching file is new, changed, renamed or deleted |
| `command` | `run`, `timeout` | The command ends with exit code 0 |
| `measure` | `run`, `timeout`, and one or more of `increases_by`, `at_least`, `at_most` | The command prints one number, and the number meets each limit |

Each condition also has an `id` and an optional `title`. One condition cannot have
both `changed` and `unchanged`. Write two conditions.

### `files`: a file changes, or stays the same

```
save_condition { issue: "LP-12", id: "guide", kind: "files",
                 title: "The guide describes refunds", changed: ["docs/refunds.md"] }
save_condition { issue: "LP-12", id: "tests-added", kind: "files",
                 changed: ["test/**", "src/**/*.test.ts"], at_least: 2 }
save_condition { issue: "LP-12", id: "contract", kind: "files",
                 title: "The public API stays the same", unchanged: ["api/openapi.yml"] }
```

- A pattern is relative to the project folder. `**` matches folders of any depth.
- `lpm` compares the files with the start of the work. A change counts when it is
  committed, and also when it is not committed.
- `lpm` reads the changes from git. A file that git ignores never counts, for
  example `dist/` or `coverage/`.
- The folder of the board never counts.

### `command`: a check passes

```
save_condition { issue: "LP-12", id: "tests", kind: "command", run: "npm test", timeout: 900 }
save_condition { issue: "LP-12", id: "types", kind: "command", run: "npx tsc --noEmit" }
save_condition { issue: "LP-12", id: "refund-test", kind: "command",
                 run: "npx vitest run test/refund.test.ts" }
save_condition { issue: "LP-12", id: "no-debug", kind: "command",
                 title: "No debug output stays in the code", run: "! grep -rn 'console.debug' src" }
save_condition { issue: "LP-12", id: "documented", kind: "command",
                 run: "grep -q -- '--refund' docs/cli.md" }
```

- Use a command that only reads and tests. It can run many times.
- Use a command that needs no input and no open terminal.
- `lpm` starts the command through the shell of the computer. `grep`, `!` and
  pipes do not work in `cmd.exe`. For a team that uses Windows, write the check as a script
  of the project, for example `node scripts/check-docs.mjs`.

### `measure`: a number is in a limit

The command must print one number on stdout, and nothing else. It must also end
with exit code 0. `lpm` ignores the text on stderr. `85.3` is a number, and
`85.3%` is not.

| Limit | The number must | Example of use |
| --- | --- | --- |
| `increases_by: 3` | Be at least 3 larger than at the start | The story adds 3 tests |
| `increases_by: 0` | Not decrease from the start | The coverage does not decrease |
| `at_least: 80` | Be 80 or more | The coverage is at least 80 percent |
| `at_most: 250000` | Be 250000 or less | The bundle stays below 250 kB |

```
save_condition { issue: "LP-12", id: "new-tests", kind: "measure", increases_by: 3,
                 run: "grep -rhE '^ *(it|test)[(]' test | wc -l" }
save_condition { issue: "LP-12", id: "coverage", kind: "measure", increases_by: 0, at_least: 80,
                 run: "npm run --silent coverage >&2 && node -p \"require('./coverage/coverage-summary.json').total.lines.pct\"" }
save_condition { issue: "LP-12", id: "bundle", kind: "measure", at_most: 250000,
                 run: "npm run --silent build >&2 && wc -c < dist/app.js" }
save_condition { issue: "LP-12", id: "old-api", kind: "measure", at_most: 12,
                 title: "At most 12 calls of the old API stay", run: "grep -rho 'legacyFetch(' src | wc -l" }
```

- Send the other output of a command to stderr with `>&2`, as the examples do.
- To make a number go down, use `at_most` with the target. There is no key for
  "decreases by".
- `grep -c` ends with exit code 1 when it finds nothing, and the result is then
  `error`. `grep … | wc -l` prints `0` and ends with 0.
- Run the command by hand before you save it. Make sure that it prints one number.

## Recipes for each type of work

| Work | Conditions |
| --- | --- |
| A user story | `command`: the tests of the module. `files`: `changed` for the page of the user guide |
| A bug | `files`: `changed: ["test/**"]`, for the regression test. `command`: that test passes |
| A refactor | `files`: `unchanged` for the existing tests. `command`: the tests pass |
| A build story after a `test` issue | `files`: `unchanged` for the tests of that issue. `command`: they pass. The person who writes the code then cannot change the tests to pass |
| A documentation task | `files`: `changed` for the page. `command`: the link check or the build of the site |
| A research task | `files`: `changed: ["docs/research/**"]`, for the report. The library of the board is in the board folder, so it does not count |
| A database migration | `files`: `changed: ["migrations/**"]`. `files`: `unchanged` for the released migrations. `command`: the migration test |
| A dependency upgrade | `files`: `changed: ["package-lock.json"]`. `command`: the build and the tests. `measure`: `at_most` for the bundle size |
| The removal of an old API | `measure`: `at_most: 0` for the number of calls |
| A feature | `command`: the end-to-end tests. `files`: `changed: ["CHANGELOG.md"]` |

An example for a bug, with the CLI:

```bash
lpm conditions add LP-31 regression-test --changed "test/webhook/**"
lpm conditions add LP-31 webhook-tests --run "npx vitest run test/webhook"
lpm conditions list LP-31
```

An example for a build story that must not change its tests:

```bash
lpm conditions add LP-42 tests-fixed --unchanged "test/refund/**"
lpm conditions add LP-42 refund-tests --run "npx vitest run test/refund"
```

## Shared definitions

A team can write a condition one time, under the key `conditions` of
`.lpm/config.yml`. An issue then takes it with `use`:

```yaml
conditions:
  tests:
    title: All tests pass
    kind: command
    run: npm test
    timeout: 900
  test-count:
    title: Number of tests
    kind: measure
    run: node scripts/count-tests.mjs
```

```
save_condition { issue: "LP-12", id: "tests", use: "tests" }
save_condition { issue: "LP-12", id: "new-tests", use: "test-count", increases_by: 3 }
```

- A key of the issue replaces the same key of the definition. An issue cannot
  replace `run` or `kind`.
- One approval covers all issues that use the same command.
- A corrected command is correct for all issues at the same time.
- A definition does nothing alone. Each issue must name it.

Ask the person before you change `.lpm/config.yml`, because the team shares it.
Good candidates are the test suite, the type check, the linter, the number of
tests and the coverage.

## The start of the work

`files` and `increases_by` compare the result with the start of the work. The
first claim writes this **baseline**: the git commit, the files that already
differ from it, and the numbers.

- A later claim keeps the baseline, so the work of the first person still counts
  after a handover.
- The first claim inside a parent also writes the baseline of the parent.
- After a merge or a rebase, the changes of other people count. A person can take
  a new baseline with `lpm conditions begin <issue> --replace`. The changes until
  then do not count.
- Two agents in one folder count the changes of each other. Give each agent its
  own git worktree.
- An auto action that changes files when an issue starts can change the result.
  Do not combine it with a `files` condition on the same files.

## The approval of a command

A command runs only after a person approved its text on that computer. Actions use
the same list of approvals.

| Who saves the condition | Is the command approved? |
| --- | --- |
| `lpm conditions add` and `lpm conditions edit` | Yes. The person typed the command |
| The MCP tool `save_condition` | No. A person must approve it |
| A hand edit, git or a change of `.lpm/config.yml` | No. A person must approve it |

`start_task` refuses an issue with a command that nobody approved. The person
runs `lpm conditions approve <issue>`, which prints each command. Each computer
needs its own approval.

**An agent never approves a command.** Do not run `lpm conditions approve`, `add`
or `edit` to get an approval. Tell the person the issue, the condition and the
command.

## Work on an issue that has conditions

1. Read the section "What must pass before … closes" of the brief.
2. Call `start_task`. When it replies `running: true`, change no file. Call it
   again until it returns the result.
3. Call `check_conditions` during the work. It closes nothing.
4. Call `finish_task`. When the reply has `complete: false`, the issue did not
   close and nothing changed.

| Result of a condition | What to do |
| --- | --- |
| `passed` | Nothing |
| `failed` | Read `reason` and `output`. Do the work that is left |
| `approval` | Ask a person to run `lpm conditions approve <issue>` |
| `error` | There is no answer: a timeout, no baseline, or output that is not a number. Read `reason`. Call `flag_issue` when you cannot correct the cause in your own work |

`running: true` in a reply means that the check needs more time. Call the same
tool again.

When a condition is wrong or cannot pass, call `flag_issue` with
`reason: "help"`. Name the condition and say why. A person can change the
condition, or close the issue with
`lpm task done LP-12 --override new-tests --comment "The tests moved to LP-15"`.

## Unverified issues

An issue is **unverified** when it is in the first end status and has conditions,
but they did not pass. This happens when somebody closes it with a hand edit, a
git merge or a remote tracker. An unverified issue counts as open:

- Its dependents stay blocked.
- Its parent does not close.
- An action that waits for its end status does not fire.

`get_document` returns `unverified: true`, and `lpm check` reports the issue.
`lpm check --fix` runs the conditions. When one fails, the issue goes back and
gets a comment with the report. `lpm move` and `update_document` run the
conditions after the change, and move the issue back in the same way.

Other end statuses, such as `cancelled`, need no conditions.

## Parents and templates

- A feature or an epic can have conditions. When the last issue inside it
  finishes, it moves to the waiting status, and its assignee closes it. The board
  needs the two review statuses. `lpm board update` adds them.
- Give a parent with conditions an assignee. Without one, the queue offers the
  review to nobody.
- A template of the registry holds no conditions, and `copy_documents` does not
  copy them. Add them after `instantiate_template`.
- To make a condition easy to repeat, use a shared definition.

## The tools

| MCP tool | Does |
| --- | --- |
| `save_condition` | Adds a condition. With `replace: true`, it replaces the whole condition, so send each key that it keeps |
| `remove_condition` | Removes a condition: `{ issue, condition }` |
| `check_conditions` | Runs the conditions and closes nothing: `{ id }` |

```bash
lpm conditions [list] [<issue>] [--json]
lpm conditions add <issue> <condition> [options]
lpm conditions edit <issue> <condition> [options]   # keeps the options that you do not give
lpm conditions rm <issue> <condition>
lpm conditions approve [<issue> [<condition>]]
lpm conditions begin <issue> [--replace]
lpm conditions check <issue> [--json]
```

The options are `--title`, `--use`, `--kind`, `--changed`, `--unchanged`, `--run`,
`--timeout`, `--increases-by`, `--at-least` and `--at-most`. You can give
`--changed` and `--unchanged` several times. The other options give the kind, so
`--kind` is optional. The web app shows "unverified" on a card, and has no
editor for conditions.

## Hard rules

- Do not edit `_conditions.md` by hand. A record that you write there says that
  tests passed, although nobody ran them.
- Do not approve a command, and do not override a condition. A person does that.
- Do not weaken a test, add an empty test or change a file only to pass a
  condition.
- Do not remove a condition because the work is difficult. Call `flag_issue`.
- Do not add a condition to an issue that somebody else works on.

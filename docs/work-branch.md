# The work branch of an issue

The work branch of an issue is the git branch that holds its commits. A board can
say how `lpm` makes the name of this branch. Each person, agent and script then
gets the same name from `lpm`.

`lpm` only returns the name. It creates, selects and merges no branch, and it runs
no `git` command for this feature.

## The key `branch`

An issue type in `.lpm/config.yml` gets the optional key `branch`:

```yaml
issue_types:
  feature:
    label: Feature
    branch:
      name: feature/{id}
      base: main
```

| Key | Values | Meaning |
| --- | --- | --- |
| `branch.name` | A branch name that contains `{id}` | The name of the branch. `{id}` becomes the id of the issue that has this type. |
| `branch.base` | A branch name without `{id}` | The branch from which the work branch starts, and which gets its merge. |

Both keys are necessary. Only issue types can have `branch`. Without the key, the
board has no work branches, and nothing changes.

`lpm check` refuses these values:

- A `name` without `{id}`, because two issues must not share a branch.
- A name with a character that is not a letter, a digit, `.`, `_`, `-` or `/`.
- A name that git does not accept, for example `a..{id}` or `{id}.lock`.

The second rule is stricter than git. It keeps the name safe in a shell command.

## Which branch an issue has

An issue has the branch of the nearest issue with the key. `lpm` looks at the issue
first, then at its parent, and then at each ancestor above it. With the example
above and the feature `LP-12`:

| Issue | Work branch |
| --- | --- |
| The feature `LP-12` | `feature/LP-12` |
| A story or a bug in `LP-12` | `feature/LP-12` |
| A sub-task of that story | `feature/LP-12` |
| The epic above `LP-12` | None |
| A template of the registry | None |

`lpm` calculates the name each time and stores it in no document. Two cases need
attention:

- **A story moves to a different feature.** Its work branch changes at once. The
  commits that it already has stay on the old branch. Move them with git.
- **A person changes `name` in the config.** Each issue gets a new name at once,
  also an issue with work in progress. Rename the branches in git at the same time.

`base` is a constant name. It cannot name the branch of an ancestor. When `feature`
and `user_story` both have the key, a story with `base: main` starts from `main`. It
does not use the branch of its feature.

[ADR 0001](adr/0001-calculate-the-work-branch.md) gives the reasons for the
calculation.

## Where `lpm` returns the branch

| Place | What it gives |
| --- | --- |
| `lpm branch <issue>` | The name on stdout. With `--json`, an object with `name` and `base` |
| The MCP tool `get_document` | `branch` in the reply for an issue: an object with `name` and `base`, or `null` |
| The brief (`lpm instructions`, `get_instructions`) | One line, for example ``Branch: `feature/LP-12`, from `main` `` |
| The command of an action | The variables `LPM_ACTION_BRANCH` and `LPM_ACTION_BRANCH_BASE`. Both are empty for an issue without a branch |
| The issue panel of the web app | The row "Branch" |

A layout of the brief can use the value `work_branch`
([context-templates.md](context-templates.md)). When a layout does not use it, `lpm`
adds the line at the end of the brief.

The command of a condition gets no variable. It can call
`lpm branch "$LPM_CONDITION_ISSUE"`.

## `lpm branch`

```sh
lpm branch LP-15           # feature/LP-12
lpm branch LP-15 --json    # {"name":"feature/LP-12","base":"main"}
```

| Issue | stdout | Exit code |
| --- | --- | --- |
| With a work branch | The name | 0 |
| Without a work branch | Nothing. The reason is on stderr | 1 |
| Without a work branch, with `--json` | `null` | 0 |

A script can thus stop when an issue has no branch:

```sh
branch=$(lpm branch "$issue") || exit 1
git switch "$branch"
```

## Code

| File | Responsibility |
| --- | --- |
| `src/shared/work-branch.ts` | The rule: `workBranch` finds the branch, and `branchNameProblem` checks a name |
| `src/core/config/schema.ts` | `checkBranchKey` checks the key |
| `src/core/board/work-branch.ts` | `workBranchOf` applies the rule to a loaded board |
| `web/src/lib/board/work-branch.ts` | `workBranchIn` applies the rule to the board in the browser |
| `src/cli/commands/branch.ts` | `lpm branch` |

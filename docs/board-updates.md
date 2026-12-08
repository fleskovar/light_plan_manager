# Board updates: `lpm board update`

`lpm board update` brings the changes of a built-in board template to a board
that was created from an older version of the template. This document is the
guide for a person who runs the command, and the design record for a person
who changes a built-in template.

## Why a board needs an update

`lpm init` copies two things from a built-in template in `templates/`:

| Copy | Source in the package | Copy on the board |
| --- | --- | --- |
| The config | `templates/<name>.yml` | `.lpm/config.yml` |
| The starter layouts of the working briefs | `templates/context/*.md`, `templates/review/*.md` | `.lpm/templates/context/`, `.lpm/templates/review/` |

After `lpm init`, the board never reads the template again. When a new
light-plan version changes a template, for example with the review gate of
0.1.12, a board created before the change does not have it. `lpm upgrade`
installs the new package and changes no board. `lpm board update` changes the
board.

## Running the command

```bash
lpm board update --check            # show the plan, write nothing
lpm board update                    # show the plan, ask, then write
lpm board update --yes              # write without the question
lpm board update --template kanban  # compare the board with this template
```

The command prints a plan in up to six parts, then asks `Update the board?`. The
default answer is no.

| Part of the plan | Content |
| --- | --- |
| Header | The template and how the command chose it, the version that the board records, and the link to `CHANGELOG.md` on GitHub. |
| Record | The key `board_template` before and after the update, when the update changes it. |
| Config | Each change with its id and version, and one line for each step. A change that does not fit the board is marked `skipped`, with the reason. |
| Remotes | The drafted mapping of each new status in each remote, and each status that has no draft. |
| Starter layouts | `+` for a new starter, `~` for a replaced starter, `=` for a starter that a person edited and that the update keeps. |
| After the update | Each parent that `lpm check --fix` moves after the update, with a warning when the parent has no assignee. |

Without a terminal on stdin and stdout, the command cannot ask. It prints the
plan, writes nothing, and exits with the status 1, unless you pass `--yes`.
`lpm remote push` follows the same rule.

When the board has every change and records the installed version, the
command prints `Up to date`. When the board has every change but the key
`board_template` is missing or holds an older version, the plan shows the new
record. The command asks before it writes the record, and the rules for
`--check`, `--yes` and a run without a terminal apply as for any change.

## The key `board_template`

| Item | Value |
| --- | --- |
| File | `.lpm/config.yml` |
| Key | `board_template`, with the keys `name` and `version` |
| `name` | `scrum`, `kanban` or `blank` |
| `version` | The light-plan version that wrote or last updated the board, for example `0.1.12` |
| Default | Absent. A board created before 0.1.12, or from a saved template or a file, has no key. |
| Written by | `lpm init` for a built-in template. `lpm board update` after each update. |
| Read by | `lpm board update`, to choose the template. |

`lpm init` writes the key before the block that `lpm planning queue` appends.
So `lpm planning` adds and removes its block at the end of the file, as
before. A saved template (**Save as a template** in the web app) does not hold
the key, because the key describes one board. `boardTemplateText` removes it.

The command chooses the template in this order:

1. The option `--template <name>`.
2. The name in the key `board_template`, when it names a built-in template.
3. The built-in template whose issue types the board has. A template matches
   when the board has at least two thirds of its issue types. When several
   templates match, the one with the most matching types wins.

When no template matches, the command changes no config. It still adds and
replaces the starter layouts, because a starter depends on the issue types,
not on the template.

The version in the key does not decide which changes apply. Each change
checks the config itself. A board whose config a person already changed by
hand gets nothing, and a second run changes nothing. The version tells the
reader which release notes are new to the board.

## The config changes

`src/core/operations/board-migrations.ts` lists the changes in
`BOARD_MIGRATIONS`, oldest first. Each change has an id, the version that
shipped it, the templates that have it, a summary and a function `apply`.

| Id | Version | Templates | What it does |
| --- | --- | --- | --- |
| `consultation-type` | 0.1.12 | `scrum` | Adds the issue type `consultation`, copied from `templates/scrum.yml` with its comments, and adds it to the hierarchy level of `user_story`. |
| `review-gate` | 0.1.12 | `scrum`, `kanban` | Adds the waiting status after the status that comes before it in the template, marks the reviewing status with `review: true`, and copies the key `rollup: review` with its comment to each gated type. See [reviews.md](reviews.md). |

`planBoardUpdate` in `src/core/operations/board-update.ts` runs each change on
a copy of the yaml document. Then it parses the copy with `parseConfigText`.
It keeps the copy only when the copy is valid. So a change is applied whole or
not at all. `apply` decides three outcomes:

| Outcome | When | Result |
| --- | --- | --- |
| Steps | The board needs the change and has what the change needs. | The plan lists the steps. |
| No steps | The board has the change already. | The plan does not list the change. |
| `MigrationSkipped` | The board lacks something that the change needs. | The plan lists the change as skipped, with the reason. |

`review-gate` returns no steps when the board has any status with
`review: true` or any issue type with the key `rollup`. Such a gate was set up
by a person, and the update leaves it alone. `review-gate` is skipped when the
board lacks the status before the waiting status (`in_progress`), when an
existing status with the id of a review status has other flags, or when the
board has none of the gated types.

The yaml document keeps the comments and the order of the keys. When a change
applies, the whole file is written from the document. Flow lists keep the
spaces inside their brackets when most flow lists of the file have them.

## Remotes

A remote refuses to open while a board status has no entry under
`remotes.<name>.mapping.statuses`. So a change that adds a status also drafts
the status in each remote under `remotes` and `remotes_off`.

The engine does not know the trackers. The CLI passes `draftRemoteStatus`
from `src/remote/board-update.ts` to `planBoardUpdate`. The drafter calls
`scaffoldMapping` over the updated config, with the provider's capabilities
and standard vocabulary, and takes the entry of the new status. This is the
value that `lpm remote add` would draft. For `to_review`, Jira gets
`{ remote: To Do, closed: false }`.

When the provider is unknown, or the draft is a `TODO:` marker, the plan lists
the status as a gap. Map it by hand before the next sync.

## The starter layouts

The update compares each starter that the board must have with the starter in
the package. `starterFilesFor` in `src/core/instructions/instructions.ts`
lists them, and `lpm init` reads the same list.

| The board's copy | The update |
| --- | --- |
| Missing | Adds the starter. |
| Equal to the starter in the package | Nothing. |
| Equal to an older starter of the package | Replaces the copy with the new starter. |
| Anything else | Keeps the copy. A person edited it. |

The update recognizes an older starter by its hash.
`src/core/instructions/starter-history.ts` lists the hash of each version of
each starter, as `STARTER_HISTORY`. The hash is the first 16 hex digits of the
SHA-256 of the text with LF line endings. `node scripts/starter-history.mjs`
writes the file from every version that git holds and from the working tree.
`test/board-update.test.ts` fails when a starter in `templates/` has no hash in
the list.

The update does not merge an edited copy with a new starter. Compare the copy
with the starter in the package by hand.

## The parents that move

A change of the roll-up rules can make a parent out of step. For example, a
feature in `in_progress` whose stories are all `done` moves to `to_review`
under the review gate. The update does not move an issue. The plan lists each
parent that `boardRollups` moves on the updated config. Run `lpm check --fix`
after the update to move them.

A parent without an assignee is marked in the plan. The queue offers its
review to nobody until somebody assigns the parent.

## Writing the update

`applyBoardUpdate` takes the board lock through `withBoardWrite`. It plans the
update again under the lock and compares the config text, the template and the
starter list with the plan that the person saw. When they differ, it writes
nothing and asks for a new run. On a board shared through git, the same call
commits the config and the starters in one commit.

## Adding a change to a built-in template

1. Change the template in `templates/`.
2. If the change is in the config, add a `BoardMigration` to
   `BOARD_MIGRATIONS`. Copy nodes from the shipped document with `clone()`, so
   that the comments come with them. Throw `MigrationSkipped` with a reason
   when the board lacks a precondition.
3. If the change is in a starter layout, run `node scripts/starter-history.mjs`.
4. Add a heading `## <version>` to `CHANGELOG.md` with the change. A test fails
   when a migration has no heading for its version.
5. Copy the templates of the previous version into
   `test/fixtures/board-update/`, and extend `test/board-update.test.ts`. The
   main test creates a board from the old template, runs the update, and
   compares the parsed config and the starters with a board from the current
   template.

## Release notes

`CHANGELOG.md` in the repository root lists the changes of each version.
`package.json` ships the file in the package. `releaseNotesUrl` builds the
link from the key `repository` of `package.json`:
`https://github.com/<owner>/<repo>/blob/main/CHANGELOG.md`. The link points to
the file on the branch `main`, without an anchor for a version.

## Known limits

- A saved template is not a built-in template. The update matches a board
  from a saved template by its issue types.
- The update does not change the comments of the template header.
- The version that the package declares is the version that the board
  records. A board updated from a clone between two releases records the last
  released version.
- The migrations of 0.1.12 were written while `package.json` declared 0.1.11.
  A board updated before the release therefore records 0.1.11.

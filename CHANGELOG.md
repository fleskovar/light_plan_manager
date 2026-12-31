# Changes in light-plan

This file lists the changes of each light-plan version, newest first. Each
heading is a version number. `lpm board update` prints a link to this file.

A change marked **Board update** changes a built-in template in `templates/`.
A board created from an older template gets the change with
`lpm board update`. See [docs/board-updates.md](docs/board-updates.md).

## Unreleased

- The command of an action can run in the git worktree of the person or agent that
  fires it. Set `run_in: workspace` on the action, or use `--run-in workspace` with
  `lpm actions add`. Such an action fires only when the run names its issue, and the
  brief of the issue lists it. The web app shows the folder and its git branch before
  it fires the action. Update `lpm` for each person and agent of the board before you
  use the key, because an older `lpm` ignores it. See [docs/actions.md](docs/actions.md).
- **An action with an unknown key no longer fires.** `lpm check` names the key.
  Earlier versions ignored it. Run `lpm check` after the update, and correct each
  action that it reports.
- The run log, `lpm actions run --json` and the MCP tool `run_actions` give the folder
  of each command.
- An issue type can name the git branch of its issues with the key `branch`. The new
  command `lpm branch <issue>` prints the name. The brief, `get_document`, the issue
  panel of the web app and the commands of actions get it also. `lpm` creates and
  merges no branch. See [docs/work-branch.md](docs/work-branch.md).
- The queue can offer the work of some statuses only. `next_tasks` has the parameter
  `status`, and `lpm task next` and `lpm task start` have the option `--status`. The
  filter applies before the limit and does not hide a review. An older `lpm` ignores
  the parameter and returns the full queue.
- **Board update:** the starter layouts of the briefs print the line of the work
  branch. On a board without the key `branch`, the briefs do not change.
- An issue can have completion conditions: files that must change, commands that
  must pass, and numbers that must grow. `lpm task done`, `finish_task` and
  `lpm queue agent` close the issue only when all of them pass. See
  [docs/conditions.md](docs/conditions.md).
- The command `lpm conditions` adds, lists, approves and checks conditions. The
  MCP server has `save_condition`, `remove_condition` and `check_conditions`.
- An issue that closes on another path without its conditions is unverified and
  counts as open. `lpm check` reports it, and `lpm check --fix` runs the
  conditions and moves the issue back when one fails.
- A parent with conditions waits for a review, also when its type has no
  `rollup: review`.
- The optional key `conditions` of `.lpm/config.yml` holds conditions that many
  issues can use.
- **Removed:** `lpm hcm` and the hcm bundle. Use `lpm apm install` or `lpm agent`.
  In each project that has the hcm bundle, run `hcm uninstall light-plan` before
  you install the files the new way. Run `hcm registry remove light-plan` one time
  on each computer. See [docs/apm.md](docs/apm.md).
- The new skill `lpm-conditions` ships in `lpm agent` and the APM package. It says when to use a condition, and has examples for each type of
  work. The skill `lpm-actions` now says when to use an action, and has more
  examples. Run `lpm apm install` or `lpm agent` again to get
  them.

## 0.1.15

- apm manages the light-plan package completely. `lpm apm install` runs
  `apm install` on the package that ships with lpm, and `apm.yml` records its
  path. `apm install` updates the package, and `apm uninstall <path>` removes it
  without lpm. See [docs/apm.md](docs/apm.md).
- Run `lpm apm install` one time in each project where lpm 0.1.14 installed the
  package. It replaces the bundle, which apm cannot uninstall.
- For a team, run `npm install -D light-plan`, so that the path in `apm.yml` is
  the same in every clone.

## 0.1.14

- `lpm apm install` leaves no package in the project. It renders the package in a
  temporary folder, installs it with apm and deletes the folder. The folders
  `.lpm-apm/`, `apm_modules/` and `.apm-local/` no longer appear, unless another
  apm package or a target such as `codex` needs the last two. The next
  `lpm apm install` removes the `.lpm-apm/` of an earlier version.
- Commit the installed files, for example `.claude/` and `.mcp.json`. A plain
  `apm install` no longer creates them in another clone.
- `lpm apm install` keeps each installed file that you edited, and prints its
  name. It has no option `--dir` any more. `lpm apm build --dir` still renders
  the packages. See [docs/apm.md](docs/apm.md).
- Ticket windows of the web app no longer hang or load in part when many windows
  are open. Requests that wait at the same time share one load of the board. A
  window sends one poll at a time, and the server answers it without the board
  while nothing changed.
- The comment list shows when it is loading. When the comments cannot be loaded,
  it shows an error and the button **Try again**, not "No comments yet."

## 0.1.13

- The web app has a command bar. Press <kbd>Space</kbd> and type the name of a
  command, or part of the id or the title of a ticket. <kbd>Enter</kbd> runs the
  command, or selects the ticket and moves the canvas to it.
  <kbd>Ctrl</kbd>+<kbd>Enter</kbd> opens the issue window. <kbd>Space</kbd> no
  longer pans the canvas. A drag on the empty canvas and <kbd>Ctrl</kbd>+drag
  still do.
- A bare number in the quick search and in the command bar finds the ticket with
  that number first.
- The ghost of a hidden issue is on top of every node that it overlaps, and it is
  no longer transparent. The card of a new item is on top too.
- The queue editor (**Edit** in the queue panel) folds its rows, has a filter,
  and lists the open stories and tasks. You can offer one feature or one story
  of an excluded epic, and the rest of the epic stays out.
- The new key `queue_included` in `.lpm/config.yml` stores these exceptions.
  `lpm queue include <id>` adds an id to it when an ancestor of the issue is
  excluded. An existing board needs no update.

## 0.1.12

### Board update

- **Review gate.** The key `rollup` on an issue type holds `close` or
  `review`. With `review`, a parent whose children are all finished moves to a
  waiting status instead of closing, and the queue offers the parent to its
  assignee for review. The key `review: true` on a status marks the waiting
  status and the reviewing status. In `scrum.yml`, `feature` and `epic` wait
  for review, and the new status `to_review` comes after `in_progress`. In
  `kanban.yml`, `epic` waits for review, and the new status `awaiting_review`
  comes before `review`. See [docs/reviews.md](docs/reviews.md).
- **Review brief.** A review gets its own brief from
  `.lpm/templates/review/default.md`, which lists each child with its handover
  comments. `lpm board update` adds the starter to a gated board.
- **Consultation type.** In `scrum.yml`, the issue type `consultation` holds
  questions for a senior developer, with options, a recommendation and an
  answer. See [docs/consultations.md](docs/consultations.md).

### Other changes

- `lpm apm install` installs the agents, skills, instructions and MCP server
  with Microsoft's apm (Agent Package Manager). It renders an APM package into
  `.lpm-apm/` of the project and runs `apm install` on it. `lpm apm uninstall`
  removes it, and `lpm apm build --dir` renders the packages for publishing.
  See [docs/apm.md](docs/apm.md).
- The skill `lpm-upgrade` ships in `lpm agent`, the hcm bundle and the APM
  package. It tells an agent how to upgrade lpm, refresh the agent files,
  update the board, adopt new issue types and body templates, and turn on the
  features that fit the project. The hcm bundle and the APM package also carry
  the context file `30-keep-current.md`, which tells the agent when to load
  the skill.
- `lpm board update` shows the template changes since the board's version,
  asks, and writes them. `lpm init` records the template and the version in
  the key `board_template`.
- Review agents and skills. `lpm agent --type developer` and the hcm flavor
  `developer` install the agents `lpm-reviewer` and `lpm-review-evidence` and
  the skill `lpm-reviewing`. They tell an agent how to find the commits and
  diffs of each child, check the parent, and approve it or request changes.
  The flavor `pm` installs the skill `lpm-review-gates`, which sets the gate
  up. Run `hcm update light-plan` or `lpm agent` again to get them.
- Actions: a file `_actions.md` beside an issue holds commands and prompts
  that fire once when a condition on the board holds. See
  [docs/actions.md](docs/actions.md).
- The web canvas has a quick search field. Press <kbd>/</kbd>, type part of
  an id or a title, and pick one of up to 8 matches. The pick selects the item
  and centres the canvas on it.
- The canvas menu of a node has **Reveal parent** and **Reveal children**. The
  table has the filters *In view* and *Displayed*, and sorts by the column
  **View**.
- The table of the drawer has one toolbar row: the search field, the menus
  **Show**, **Filters**, **Fold** and **Columns**, and the count. A second row
  shows each active filter as a chip with a remove button. The text of the
  drawer keeps one size at every height of the drawer.
- **⧉** in the toolbar of the table opens the table in a window of its own.
  The list window selects, edits and adds to the view through the window that
  shows the canvas of the same view.
- A right-click on a row of the table offers **Expand in table**, which adds
  the row and every row under it to the rows of the search and the filters.
- A click on a row whose issue the canvas does not draw shows a ghost of the
  issue on the canvas, beside its nearest drawn ancestor. The ghost goes away
  when the selection changes.
- A click on a row of the table moves the camera close to the item, so the
  item takes up to 80% of the width or the height of the canvas.

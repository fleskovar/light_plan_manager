# Changes in light-plan

This file lists the changes of each light-plan version, newest first. Each
heading is a version number. `lpm board update` prints a link to this file.

A change marked **Board update** changes a built-in template in `templates/`.
A board created from an older template gets the change with
`lpm board update`. See [docs/board-updates.md](docs/board-updates.md).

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

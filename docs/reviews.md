# Review gates

A review gate stops a parent issue from closing when every issue inside it is
finished. The parent waits for review instead. The queue offers the parent to
its assignee, and the reviewer approves the work or adds issues to it.

This guide covers the two configuration keys, the status roll-up of a gated
parent, how the queue offers a review, the review brief, the agent runner, and
the effect on dependencies. The last section records the design decisions.

## Why a team uses it

On a board without a gate, the last finished story closes its feature at once.
Work that depends on the feature unblocks at the same moment, and nobody checks
the stories as a whole.

With a gate, a senior developer reviews the feature before it closes. The team
can then route stories to junior developers or to agents with a low effort
level, and route features and epics to senior developers or to agents with a
high effort level. The review of a senior developer unblocks the next work of
the junior developers.

## The configuration

Both keys are in `.lpm/config.yml`. `src/core/config/schema.ts` validates them.
A person writes them by hand, or `lpm init` writes them from a template.

| Key | Values | Default | Read by |
| --- | --- | --- | --- |
| `issue_types.<type>.rollup` | `close`, `review` | `close` | The status roll-up, the queue, the dependency check, the claim and the brief |
| `statuses[].review` | `true`, `false` | `false` | The status roll-up, the claim and the brief |

A type with `rollup: review` is a **gated type**. An issue of a gated type is a
**gated parent** when it has children.

A parent that has completion conditions is also a gated parent, whatever its type
says. Its reviewer can close it only when the conditions pass. See
[conditions.md](conditions.md).

The key `review` on statuses defines two statuses:

- The **waiting status** is the first status with `review: true` that is
  neither active nor terminal. A gated parent waits for review in it.
- The **reviewing status** is the first status with `review: true` and
  `active: true`. A reviewer works on the parent in it.

The **work status** is the first active status without `review: true`.
`lpm task start` moves an issue to it, and the roll-up reopens a parent to it.

`parseConfigText` refuses these configurations:

- A status with `review: true` and `terminal: true`.
- The key `rollup` on a period type, a resource type or a squad type.
- A type with `rollup: review` and `atomic: true`. The queue already offers an
  atomic type whole.
- A gated type on a board that declares no waiting status or no reviewing
  status.

### The templates

| Template | Gated types | Waiting status | Reviewing status |
| --- | --- | --- | --- |
| `templates/scrum.yml` | `feature`, `epic` | `to_review` | `in_review` |
| `templates/kanban.yml` | `epic` | `awaiting_review` | `review` |
| `templates/blank.yml` | none | none | none |

In `scrum.yml`, the type `program` keeps `rollup: close`.

`lpm remote add` drafts a status mapping from the flags `active` and
`terminal`. A waiting status has neither flag. The draft therefore maps
`to_review` to "To Do" on Jira and to "Todo" on Linear. Change the draft if
your workflow has a better state.

### Turn the gate on for an existing board

For a board created from `scrum.yml` or `kanban.yml` of an older version, run
`lpm board update`. It applies the steps below and drafts the remote
mappings. See [board-updates.md](board-updates.md). For any other board, or
to choose other statuses, follow these steps by hand:

1. Add a waiting status, for example
   `{ id: to_review, label: To review, review: true }`, after the work status.
2. Add `review: true` to an active status that is not the first active status,
   for example `in_review`.
3. Add `rollup: review` to each issue type that must wait for review.
4. If the board mirrors a remote tracker, map the new status under
   `remotes.<name>.mapping.statuses`. A remote refuses to open while a board
   status has no mapping (`src/remote/remotes.ts`).
5. Run `lpm check --fix`. It moves each gated parent whose children are all
   terminal to the waiting status.
6. Run `lpm instructions --init` to write the review starter
   `.lpm/templates/review/default.md`.

## The status roll-up of a gated parent

`rolledUpStatus` in `src/shared/rollup.ts` decides the status of a parent. The
engine, `lpm check` and the web app call it. For a gated parent, it applies
this table:

| Children | Current status of the parent | New status |
| --- | --- | --- |
| All terminal | Terminal | No change |
| All terminal | A review status | No change |
| All terminal | Any other status, active statuses included | The waiting status |
| At least one open | A review status | The work status if a child is active or terminal, else the default status |
| At least one open | Any other status | The same rule as for a parent that is not gated |

The row "All terminal, active status" is the one case where the roll-up moves a
parent back from an active status. The case occurs when the last story of a
feature in `in_progress` finishes.

The roll-up runs in these places:

- `moveNode` runs it after a change of status, and after a change of parent.
  A change of parent rolls up the parent that the issue left and the parent
  that it joined.
- `createIssue` runs it for the new parent.
- `lpm check` reports a parent out of step, and `lpm check --fix` writes it.
- The web app applies it to the working copy before a push.

Each roll-up writes a line in the activity section of the parent:

| Transition | Text |
| --- | --- |
| To the waiting status | Every issue inside it is finished. It waits for review. |
| From a review status to the work status | New work was added to it during review. |

## How the queue offers a review

A **review unit** is a gated parent that meets all of these conditions:

- Its status has `review: true`.
- It has at least one child.
- Every child is terminal.

`reviewUnits` in `src/core/board/query.ts` lists the review units.
`candidatesFor` and `resumableTasks` in `src/core/board/tasks/ranking.ts` offer
them with the same rules as other work: routing, scope, flags, periods,
`queue_excluded` with `queue_included`, and blockers.

- **Routing.** The queue offers a review to the assignee of the parent, or to
  the people who cover the pool the parent is assigned to. Children do not
  inherit the assignee. Assign a feature to a senior developer or to a senior
  pool, and assign its stories to a junior pool.
- **Stage.** Each candidate carries `stage`, with the value `work` or `review`.
  `lpm task next` and `lpm queue simulate` print "review" beside a review. The
  MCP tools `next_tasks`, `start_task` and `get_instructions` return `stage`.
- **Ranking.** After the schedule and the priority, a review comes before new
  work. Closing the reviewed parent unblocks the work that waits on it. The
  priority of a review is the priority of the parent. When the parent type
  declares no attribute named by `priority_attribute`, the review ranks after
  all work that has a priority. In `templates/scrum.yml`, `feature` and `epic`
  declare `priority`. In `templates/kanban.yml`, `epic` does not, so an epic
  review ranks after the prioritized stories of the same schedule.
- **Claim.** `claimIssue` moves a review unit to the reviewing status. The
  roll-up and `lpm check` leave the reviewing status alone.
- **Unassigned.** `lpm check` warns about a review unit with no assignee. The
  queue offers it only to a reader who asks for unassigned work.

A claim replaces a pool assignee with the person who claims. After a request
for changes, the next review of the same parent therefore goes to that person,
not to the pool.

The load report (`team_load`), the period effort and the cohesion rule read
`workUnits`, not `reviewUnits`. A review adds no effort to them.

### The queue panel of the web app

`buildQueue` in `web/src/features/queue/queue.ts` gives a card to each review
unit. `reviewUnitsOf` in `web/src/lib/board/selectors.ts` finds the review
units with the same rule as `reviewUnits`. A claimed review is in
"In progress". An offered review is in "Up next".

`lpm queue simulate` also numbers future reviews. A future review belongs to a
gated parent whose children are still open. The panel gives such a parent a
card in "Waiting" only when the sequence from `GET /api/queue` numbers it. The
card waits on the open children. The numbered cards of the panel are therefore
the lines that `lpm queue simulate` prints. The case
`test/cases/queue-order/review-gate/` checks this for four readers. The
workload of the panel counts the work units only.

## Finishing a review

The reviewer chooses one of two outcomes.

- **Approve.** `lpm task done <id>` or the MCP tool `finish_task` moves the
  parent to the terminal status. The roll-up continues to the grandparent. A
  gated grandparent whose children are now all terminal moves to its waiting
  status.
- **Request changes.** The reviewer creates one child issue for each change,
  for example with `lpm new bug "Receipt total wrong" --parent LP-3`. The new
  open child moves the parent back to the work status. The queue offers the
  review again when the new children are terminal.

`assertReviewClosable` in `src/core/operations/review.ts` refuses to finish a
gated parent while a child is open. `finish_task`, `lpm task done` and
`lpm queue agent` call it. `finish_task` calls it before it writes the comment,
so a refused finish leaves no comment. A child whose conditions did not pass
counts as open. `lpm move --status` does not call it, so
a planner can still cancel a gated parent with open children.

## Dependencies

`hasOpenWork` in `src/shared/blocking.ts` answers "is there work left in this
issue?". For a container that is not gated, the answer comes from the work
inside it. For a gated container, the answer is yes until the status of the
container itself is terminal.

As a result, a `depends_on` edge on a gated feature is met only when a reviewer
closes the feature. Stories inside a feature inherit the dependencies of the
feature, so they wait for the same review.

`openWorkUnits` reports a gated container whose children are all finished as
the open work, because its review is the work that is left.

## The review brief

`buildInstructions` in `src/core/instructions/instructions.ts` decides the
stage of a brief with `stageOf`. The stage is `review` for a review unit, else
`work`. The CLI, MCP and `lpm queue agent` call the same function, so they hand
out the same brief.

A review brief takes its layout from the first file that exists:

1. The `--template` override. The name is looked up in
   `.lpm/templates/review/`, then in `.lpm/templates/context/`, then as a path.
2. `.lpm/templates/review/<type>.md`.
3. `.lpm/templates/review/default.md`.
4. `BUILTIN_REVIEW_TEMPLATE` in `src/core/instructions/builtin.ts`.

The folder `review/` is a sibling of `context/`. The layout of an issue type
named `review` (`.lpm/templates/context/review.md`) therefore does not clash
with it.

A review brief differs from a work brief in two values:

- The root value `stage` holds `review`.
- Each descendant carries its `comments`, read from its `_comments.md`. These
  comments hold the handover notes that `finish_task` writes.

`lpm instructions --init` writes `.lpm/templates/review/default.md` on a board
with a gated type. `lpm instructions --audit` checks the review layouts too.
`docs/context-templates.md` lists every value and helper.

## The agent runner

`lpm queue agent` handles a review as follows:

1. It claims the review without a status, so `claimIssue` moves it to the
   reviewing status.
2. It passes `stage: 'review'` to the runner. The pi runner adds a review
   instruction to the brief. The instruction names the two outcomes and the
   `lpm new` command that creates a child.
3. After the run, it reloads the board.
   - If the parent has an open child, the reviewer requested changes. The
     runner adds the comment "Review: changes requested." and does not close
     or flag the parent.
   - Else, if the agent reported the work as completed, the runner moves the
     parent to the terminal status.
   - Else, the runner flags the parent, as for any other task.

`lpm queue agent --commit parent` commits when every work unit under a parent
is finished. With a gate, that commit happens when the last story finishes,
before the review closes the parent.

## The simulation

`simulateQueue` in `src/core/board/simulate.ts` applies the status roll-up to
its in-memory board after each step, on a board that declares a gated type.
The last simulated story of a gated feature therefore puts the feature in the
waiting status, and a later step can offer the review. A board without a gated
type skips this roll-up, so its sequence does not change.

A review step adds no effort to the total, because the effort of a feature
estimates its stories.

## Agents and skills

The agent assets in `assets/` teach the gate to agents. `lpm agent` and
`lpm apm install` install them.

| Asset | Role | Contents |
| --- | --- | --- |
| `skills/lpm-review-gates.md` | `pm` | The configuration, `lpm board update`, routing of reviews and work, the review brief, remote mappings and the agent runner. |
| `skills/lpm-reviewing.md` | `developer` | How to claim a review, find the commits and diffs of each child, check the parent, and approve or request changes. |
| `agents/lpm-reviewer.md` | `developer` | A reviewer that decides and records the decision. It has no tool that edits files. |
| `agents/lpm-review-evidence.md` | `developer` | A collector that reads the evidence of one issue and returns a report. It has no tool that writes to the board. |

The skills find the commits of an issue in four sources, in this order: the
SHAs in the handover note or in an attribute such as `commit`, the commit
messages that `lpm queue agent --commit` writes (`<id>: <title>`), the history
of the files in `related_files`, and the time window from the claim in the
activity log to the handover note. The activity log records the claim but not
the finish. A run file in `runs/<id>/` of the board folder holds no SHA.

Update these four assets when the gate, the review brief or the runner changes.

## Design decisions

- **The parent itself is gated.** A board can also express a review as an
  issue of the type `review` with `depends_on` edges. A gate on the parent shows
  the waiting state on the feature, repeats at each level without new issues,
  and holds the dependents of the feature until the review.
- **Two statuses, not one.** With one waiting status, a claimed review in the
  work status would look the same as a feature whose last story just finished.
  `lpm check` could not tell them apart. The reviewing status keeps the roll-up
  a function of the current statuses only.
- **Reviews are not work units.** `workUnits` stays as it was, so the load
  report, the period effort and the cohesion rule do not count a review.
- **Routing uses the assignee.** No new key routes a review. The existing
  assignee and pool rules route features and stories to different people.

## Known issues

- `lpm move <id> --status <terminal>` closes a gated parent over open issues,
  because it skips `assertReviewClosable`. The roll-up can then move a gated
  grandparent to the waiting status while issues deep inside it are open.
  `lpm check` then reports the grandparent twice: as a parent to reopen, and as
  a review without an assignee. `lpm check --fix` reopens both parents.
- `retypeNode` does not run the roll-up. A parent that changes to a gated type
  keeps its status until a child changes or `lpm check --fix` runs.
- The action trigger `when: { source: self, status: [done] }` on a gated
  feature fires after the review, not after the last story (`docs/actions.md`).

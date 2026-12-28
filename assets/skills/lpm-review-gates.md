---
name: lpm-review-gates
description: Set a light-plan board up so that features, epics and other parent issues wait for a review before they close. Load this to turn the review gate on (the key `rollup` on an issue type and the key `review` on a status in `.lpm/config.yml`), to bring an older board up to date with `lpm board update`, to route reviews to senior people or agents and the work inside to junior ones, to write the review brief in `.lpm/templates/review/`, to map the new statuses to a remote tracker, or to answer "why did my feature not close" and "why is nobody offered this review".
roles:
  - pm
---

# Setting up review gates on a light-plan board

A review gate stops a parent issue from closing when every issue inside it is
finished. The parent waits for review. The queue offers the review to the
assignee of the parent, and the reviewer approves the work or adds issues to
it. Work that depends on the parent stays blocked until the review closes it.

Load `lpm-board-setup` for the rest of `.lpm/config.yml`. The reviewer follows
`lpm-reviewing`. The full reference is `docs/reviews.md` in the light-plan
repository.

## When to gate a type

Gate a type when a person or an agent must check the parts together before the
work that depends on them starts. Typical cases:

- Junior developers or agents with a low effort level do the stories, and a
  senior developer checks each feature.
- A feature changes a shared interface, and the next feature builds on it.
- An epic delivers a release, and a person signs it off.

A gate covers each parent of a type. For one parent only, add a completion
condition to it, for example the end-to-end tests. That parent then also waits for
a review. Load `lpm-conditions`.

Do not gate a type whose parts nobody checks together. Each gate adds one
queue step and holds the dependents of the parent until the step finishes.

## The configuration

Both keys are in `.lpm/config.yml`. `lpm check` validates them.

| Key | Values | Default | Effect |
| --- | --- | --- | --- |
| `issue_types.<type>.rollup` | `close`, `review` | `close` | With `review`, a parent of this type waits for review when every issue inside it is finished. |
| `statuses[].review` | `true`, `false` | `false` | Marks the waiting status and the reviewing status. |

A board with a gated type must declare two statuses with `review: true`:

- The **waiting status** is neither active nor terminal. The roll-up moves a
  finished parent to it, and the queue offers the parent from it.
- The **reviewing status** has `active: true`. A claim moves the parent to it.

The first active status without `review: true` is the **work status**. A new
open issue under a parent in review moves the parent back to it.

The scrum template of light-plan writes this configuration:

```yaml
statuses:
  - { id: backlog,     label: Backlog }
  - { id: ready,       label: Ready }
  - { id: in_progress, label: In progress, active: true }
  - { id: to_review,   label: To review,   review: true }
  - { id: in_review,   label: In review,   active: true, review: true }
  - { id: done,        label: Done,        terminal: true }

issue_types:
  epic:
    rollup: review
    # ...
  feature:
    rollup: review
    # ...
```

| Template | Gated types | Waiting status | Reviewing status |
| --- | --- | --- | --- |
| `scrum` | `feature`, `epic` | `to_review` | `in_review` |
| `kanban` | `epic` | `awaiting_review` | `review` |
| `blank` | none | none | none |

`lpm check` refuses these configurations:

- A status with `review: true` and `terminal: true`.
- The key `rollup` on a period type, a resource type or a squad type.
- `rollup: review` on a type with `atomic: true`. The queue already offers an
  atomic type whole.
- A gated type on a board without a waiting status or a reviewing status.

## Turn the gate on for an existing board

**A board from a built-in template.** A board that `lpm init` created from
`scrum` or `kanban` with light-plan 0.1.11 or older has no gate. `lpm board
update` adds it:

```bash
lpm board update --check   # print the plan and the link to the release notes
lpm board update --yes     # write the plan
lpm check --fix            # move each finished gated parent to the waiting status
```

Show the plan of `--check` to the person who owns the board, and write only
after the person agrees. The update changes the shared config. It also drafts
the status mappings of each remote and installs the review starter layout.

**Any other board.** Edit `.lpm/config.yml` by hand:

1. Add a waiting status after the work status, for example
   `{ id: to_review, label: To review, review: true }`.
2. Add `review: true` to an active status that is not the first active status,
   for example `in_review`. Add that status if the board has none.
3. Add `rollup: review` to each issue type that must wait for review.
4. Map the new statuses for each remote (see "Remote trackers" below).
5. Run `lpm check --fix`. It moves each gated parent whose issues are all
   finished to the waiting status.
6. Run `lpm instructions --init` to write `.lpm/templates/review/default.md`.

## Route reviews and work to different people

The queue offers a review to the assignee of the parent. The children do not
inherit that assignee. Assign the two levels separately:

| Issue | Assign to |
| --- | --- |
| A gated feature or epic | The reviewer: a senior person, a senior pool, or an agent with a high effort level |
| The stories, bugs and tasks inside it | The people who do the work, or a junior pool |

```bash
lpm new role -t "Sr. developer" --capacity 2        # -> RS-5, a senior pool
lpm new role -t "Jr. developer" --capacity 4        # -> RS-6, a junior pool
lpm link RS-1 --covers RS-5                         # Alice reviews
lpm move LP-12 --assignee RS-5                      # the feature: reviewed by the senior pool
lpm move LP-14 --assignee RS-6                      # a story: built by the junior pool
```

A profile can keep a senior person on reviews only. The key `types` in the
scope of the profile lists the issue types that the queue offers:

```yaml
# senior.yml
user: Alice Smith
scope:
  types: [feature, epic]
```

A claim replaces a pool assignee with the person who claims. After a request
for changes, the next review of the same parent goes to that person, not back
to the pool.

**Every gated parent needs an assignee.** `lpm check` warns about a review that
waits without one: "waits for review but has no assignee, so the queue offers
the review to nobody". Assign a reviewer with `lpm move <id> --assignee <id>`.

## How the queue ranks a review

After the schedule and the priority, the queue offers a review before new
work, because closing the parent unblocks the work that waits on it. A review
has the priority of its parent. When the parent type declares no priority
attribute, the review ranks after all work that has a priority. In the kanban
template, `epic` declares no priority. Add one if epic reviews must rank with
the stories.

A review adds no effort to `team_load`, to the effort of a period or to
`lpm queue simulate`. The effort of a feature estimates its stories.

## Dependencies on a gated parent

A `depends_on` edge on a gated parent is met only when the parent itself is
terminal. Without a gate, the edge is met when the work inside the parent is
finished. Plan for the review step: a feature that waits on a gated feature
starts after the review, not after the last story.

## The review brief

`lpm instructions <id>` and `get_instructions` give a reviewer a separate
brief. Its layout comes from the first file that exists:

1. `.lpm/templates/review/<type>.md`, for example `feature.md`.
2. `.lpm/templates/review/default.md`.
3. The built-in review layout of light-plan.

The brief receives the value `stage`, which holds `review`. Each descendant
carries its `comments`, so the brief can print every handover note. Copy
`default.md` to `<type>.md` to give one type its own checklist. Good additions:

- The test command of the project, and where its report is written.
- Where the commits are: the branch convention or the pull request host. The
  runner `lpm queue agent --commit task` writes the message `<id>: <title>`.
- The checks that the definition of done of the type requires, for example a
  migration review, a security check or a performance budget.

A layout is code that `lpm instructions` runs. Run `lpm instructions --audit`
after each change. `docs/context-templates.md` in the light-plan repository
lists every value and helper.

## Remote trackers

A remote refuses to open while a status of the board has no mapping. Map each
new status under `remotes.<name>.mapping.statuses` in `.lpm/config.yml`.
`lpm board update` drafts the mappings. The draft maps the waiting status to
the first open state of the tracker, for example "To Do" on Jira and "Todo" on
Linear. Change the draft when the tracker has a review state.

## Agents as reviewers

`lpm queue agent --user <reviewer>` drains the queue of one resource. On a
review, the runner claims the parent, gives the agent the review brief and
then reads the board:

- An open issue under the parent means that the agent requested changes. The
  runner adds the comment "Review: changes requested." The parent stays open
  and unflagged.
- Else, a completed run closes the parent.
- Else, the runner flags the parent.

Give the reviewer agent a stronger model or a higher `--effort` than the agents
that do the work. `--commit parent` commits when the last story under a parent
finishes, which is before the review closes the parent.

In an agent host, the sub-agents `lpm-reviewer` and `lpm-review-evidence`
conduct a review. `lpm agent --type developer` and
`hcm install light-plan --flavor developer` install them.

## Questions a team asks

- **"The last story is done, but the feature did not close."** The type of the
  feature sets `rollup: review`. The feature is in the waiting status, and the
  queue offers it to its assignee.
- **"Nobody is offered the review."** The parent has no assignee, or its pool
  has no member, or a profile scope excludes its type. Run `lpm check` and
  `lpm queue simulate --user <reviewer>`.
- **"The feature went back to in progress."** A new open issue was created
  under it during the review. That issue is a requested change.
- **"How do I cancel a gated feature?"** First close or delete each open issue
  inside it. The feature then moves to the waiting status. Then close the
  feature with `lpm move <id> --status <terminal status>` and add a comment
  that says why. `lpm move --status` skips the review guard. On a feature with
  open issues inside, it leaves a board that `lpm check` reports, and
  `lpm check --fix` reopens the feature.

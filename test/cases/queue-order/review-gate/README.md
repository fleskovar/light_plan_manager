# Case: the queue panel and `lpm queue simulate` agree on reviews

## What this case proves

For each reader of the board, `lpm queue simulate` and the queue panel of the
web app show the same reviews in the same order. A review is the step in which
the assignee of a gated feature approves the finished stories of the feature.
`docs/reviews.md` describes review gates.

The board is in queue mode, so the queue ignores sprints. The config is the
config of `../queue-mode/` with two changes:

- The statuses `to_review` (`review: true`) and `in_review` (`active: true`,
  `review: true`) are added.
- The issue type `feature` sets `rollup: review`.

**Units under test.**

| Side | Code |
| --- | --- |
| Terminal | `simulateQueue` in `src/core/board/simulate.ts`, `reviewUnits` in `src/core/board/query.ts`, `compareCandidates` in `src/core/board/tasks/ranking.ts` |
| Server | `GET /api/queue` in `src/server/routes/planning.ts` |
| Browser | `buildQueue` in `web/src/features/queue/queue.ts`, `reviewUnitsOf` in `web/src/lib/board/selectors.ts` |

**Runner.** `web/test/queue-cases.test.ts` runs every folder under
`test/cases/queue-order/`. `../REVIEW.md` explains how to run it.

## Inputs

| File | Content |
| --- | --- |
| `inputs/config.yml` | The board config: features with a review gate, stories, five statuses, three priorities, people and one pool. |
| `inputs/commands.txt` | The 12 `lpm` commands that build the board, in order. |
| `inputs/audiences.json` | The four readers. Each reader has the flags for `lpm queue simulate` and the value of "Queue for" in the panel. |

### The board

| Id | Document | Assignee | Priority | Status | Depends on |
| --- | --- | --- | --- | --- | --- |
| RS-1 | Juniors (a pool) | | | | |
| RS-2 | Jun (covers RS-1) | | | | |
| RS-3 | Sam | | | | |
| LP-1 | Feature: Checkout | Sam | | to_review | |
| LP-2 | Cart page (in LP-1) | Juniors | high | done | |
| LP-3 | Payment form (in LP-1) | Juniors | high | done | |
| LP-4 | Feature: Search | Sam | | todo | |
| LP-5 | Search box (in LP-4) | Juniors | high | todo | |
| LP-6 | Search results (in LP-4) | Juniors | medium | todo | |
| LP-7 | Feature: Refunds | Sam | | todo | |
| LP-8 | Refund flow (in LP-7) | Juniors | high | todo | LP-1 |

`lpm new story ... --status done` for LP-3 finishes the last story of LP-1. The
roll-up then moves LP-1 from `todo` to `to_review`.

### Why each document exists

| Document | The rule it demonstrates |
| --- | --- |
| LP-1 | A gated feature whose stories are all done is offered as a review to its assignee. |
| LP-4 | A gated feature with open stories is not offered. The simulation offers its review after the last story. |
| LP-7 | The review of a feature follows the story that the review waits on, also when that story waited on another review. |
| LP-8 | A dependency on a gated feature is met when the review closes the feature, not when its stories are done. |

## Expected outputs

| File | Content | Order |
| --- | --- | --- |
| `outputs/sequence.json` | For each reader, the ids in the order of the sequence. | The order of the sequence. |
| `outputs/panel.json` | For each reader, the cards in the three sections of the panel, with the number on each marker. `null` means that the marker shows no number. | The order on the screen, top to bottom. |

## Where the baseline comes from

`lpm queue simulate` printed `outputs/sequence.json` first. A person then
checked each line against the rules below. A person computed
`outputs/panel.json` by hand from rules P1 to P4 before the test ran. The test
passed without a change to either file.

## The rules

The rules of `../queue-mode/README.md` apply, with these additions:

- **G1.** A feature is offered as a review when its status is `to_review` and
  each of its stories is done. The review reaches the assignee of the feature.
- **G2.** When the simulation counts the last open story of a feature as done,
  the feature moves to `to_review`. Its review can be the next step.
- **G3.** A story that depends on a gated feature is ready only when the
  feature is done.
- **K1.** The rank compares priority first. A feature in this config has no
  priority attribute, so a review ranks after every story with a priority.
- **K1a.** At equal priority, a review ranks before a story.
- **Effort.** A review step adds no effort to the total.

The panel adds one rule to P1 to P3:

- **P4.** A gated feature with open stories has a card only when the sequence
  numbers its review. The card is in "Waiting", and it waits on the open
  stories.

## Walkthrough

### Sam (`--user Sam`, "Queue for" = Sam)

Only the features reach Sam. The stories reach the pool RS-1, which Sam does
not cover.

| Step | Ready | Taken | Reason |
| --- | --- | --- | --- |
| 1 | LP-1 (review) | LP-1 | G1. LP-4 and LP-7 have open stories. |
| 2 | none | | The stories of LP-4 and LP-7 are not in Sam's simulation, so neither feature reaches `to_review`. |

Panel: "Up next" holds LP-1 with the number 1. LP-4 and LP-7 have no card,
because the sequence does not number their reviews (P4).

### Jun (`--user Jun`) and Juniors (`--role Juniors`)

The stories reach both readers through the pool RS-1. The features do not.

| Step | Ready | Taken | Reason |
| --- | --- | --- | --- |
| 1 | LP-5, LP-6 | LP-5 | K1: `high` before `medium`. LP-8 waits on LP-1 (G3). |
| 2 | LP-6 | LP-6 | |
| 3 | none | | LP-1 is Sam's review, so LP-8 is never ready. |

Panel: "Up next" holds LP-5 (1) and LP-6 (2). "Waiting" holds LP-8 with no
number.

### Everyone (`--team`)

| Step | Ready | Taken | Reason |
| --- | --- | --- | --- |
| 1 | LP-1 (review), LP-5, LP-6 | LP-5 | K1: `high` first. The review has no priority. |
| 2 | LP-1 (review), LP-6 | LP-6 | K1: `medium` before no priority. LP-4 moves to `to_review` (G2). |
| 3 | LP-1 (review), LP-4 (review) | LP-1 | K4: LP-8 depends on LP-1, and nothing depends on LP-4. |
| 4 | LP-4 (review), LP-8 | LP-8 | G3: LP-1 is done, so LP-8 is ready. K1: `high` first. LP-7 moves to `to_review` (G2). |
| 5 | LP-4 (review), LP-7 (review) | LP-4 | K5: the lower id number. |
| 6 | LP-7 (review) | LP-7 | |

Panel: "Up next" holds LP-5 (1), LP-6 (2) and LP-1 (3). "Waiting" holds LP-8
(4), which waits on LP-1, and the cards of P4: LP-4 (5) and LP-7 (6).

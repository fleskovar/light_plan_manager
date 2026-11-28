---
name: lpm-consultations
description: "How to ask a senior developer or engineer a set of questions on a light-plan board with a consultation, and how to read the answers. Load this before you create or update an issue whose type sets `questions: true` (the Scrum template names it `consultation`), when you need a person to answer concrete questions before the work can continue, when you want feedback from a reviewer on several points, or when a task involves `lpm questions`. It gives the layout that the web app renders as options and an answer form, the rules for each part of a question, a complete example, and how to wait for and use the answers."
roles:
  - developer
  - pm
---

# Asking questions with a consultation

A consultation is an issue that asks a senior developer or engineer numbered
questions. Each question gives the reason, the exact answer that you need, the
way to collect the answer, what is still unknown, the options with their pros
and cons, and your recommendation. The person answers each question in the
light-plan web app or with `lpm questions answer`. The answers are written into
the body of the issue, so you read them from the board.

Load `lpm-writing` first. Its rules for sentences and words apply to every
part of a consultation. For a single approval of a finished change, use a
`review` issue and the skill `lpm-writing-reviews` instead.

## When to use a consultation

| Situation | Use |
| --- | --- |
| You need answers to concrete questions before you can continue: a design choice, a limit, a convention, the meaning of a requirement | A consultation |
| You want feedback from a reviewer on several separate points | A consultation, one question for each point |
| A person must approve or reject one finished change | A `review` issue (`lpm-writing-reviews`) |
| The work stopped for a reason that one sentence explains, for example missing access | `flag_issue` with the reason `help` |
| Nobody knows the answer, and somebody must measure or investigate | A `research` issue (`lpm-writing-items`) |

## How light-plan reads a consultation

The issue type sets the key `questions` to `true` in `.lpm/config.yml`. With
this flag, three parts of light-plan read the body with one parser
(`parseQuestionSet` in `src/shared/questions.ts`):

- **The web app** shows each question as a card. The options are buttons. The
  answer form has a comment field and a "Save answer" button.
- **`lpm questions <id>`** prints each question, its options, the recommended
  option and the answer. `--json` prints the same data as JSON.
- **`lpm check`** warns about a broken layout, and about a consultation in a
  finished status with a question that has no answer.

`board_overview` lists the types of the board. If no type sets
`questions: true`, see "A board without a consultation type" below.

## The layout

The parser finds the questions and their parts by their headings. Use these
headings exactly.

| Heading | Level | Content |
| --- | --- | --- |
| `## Request` | 2 | What you ask, who answers, the date, and the issues that wait |
| `## Context` | 2 | The situation that the reviewer must know. 120 words or fewer |
| `## Q1. <question>` | 2 | One question. Number the questions 1, 2, 3 in order |
| `### Why it matters` | 3 | What the answer decides, and what goes wrong without it |
| `### What must be answered` | 3 | The exact form of the answer: a choice, a number, yes or no |
| `### How to collect the answer` | 3 | Where the information is, and how to check it |
| `### Known unknowns` | 3 | What you do not know, and what you did not verify |
| `### Options` | 3 | The options, each under its own level-4 heading |
| `#### A. <option>` | 4 | One option: a capital letter, a period, a short name |
| `- Pro: <text>` | list item | One advantage of the option |
| `- Con: <text>` | list item | One disadvantage of the option |
| `### Recommendation` | 3 | Starts with `Option <letter>.`, then the justification |
| `### Answer` | 3 | Empty. The person who answers writes it |

Text before the first question, for example "Request" and "Context", is shown
as normal markdown. A level-3 heading with another name is shown as an extra
part of the question.

Rules for the layout:

- **The parser reads the recommended option from the first line.** Start the
  section "Recommendation" with "Option A." or "Option B.". A recommendation
  that names no option gets a warning from `lpm check`.
- **One letter for each option.** The letters are A, B, C in order. The answer
  refers to the letter, so do not change the letters after a person answered.
- **Each pro and each con on its own line.** A line that starts with two spaces
  continues the pro or the con above it.
- **Leave "Answer" empty.** Do not write in it, also when you know what the
  answer will be. The answer is the record of a person's decision.
- **Do not put a question heading inside a code block** if you mean it as a
  question. The parser ignores headings in fenced code blocks.

## The rules for each part

### 1. Put the request first

"Request" says, in 5 lines or fewer:

- the number of questions and what they decide
- who must answer, by name and resource id
- the date by which the waiting work needs the answers
- the ids of the issues that wait for the answers
- the reading time: "10 minutes to read and answer."

### 2. Ask one thing in each question

The heading of a question is one question, with a question mark. Write two
questions when the answer to one does not depend on the other. Write 1 to 7
questions in a consultation. Split a longer set into two consultations, one
for each reviewer or topic.

| Do not write | Write |
| --- | --- |
| `## Q1. Retry queue` | `## Q1. Which store holds the retry queue?` |
| `## Q2. Thoughts on the API and the migration?` | `## Q2. Can the migration drop the column "legacy_id"?` and `## Q3. Does the endpoint return 404 or 410 for a deleted event?` |

### 3. Say why the question matters

"Why it matters" names the decision that depends on the answer and the cost of
a wrong answer. Give a number or an issue id where you have one: "LP-87 cannot
start before this answer. A wrong store loses failed events: 212 in September."

### 4. Say exactly what must be answered

"What must be answered" gives the form of the answer, so that the reviewer
knows when the answer is complete: "One option, A or B. If you choose B, also
the retention in days." If the question has no options, say what the comment
must contain.

### 5. Say how to collect the answer

"How to collect the answer" tells the reviewer where the information is and
how to check a claim. Name the file and the lines, the command, the dashboard
or the person. Write "You do not need to run anything to answer" when that is
true.

### 6. Name the known unknowns

"Known unknowns" lists what you do not know and what you did not verify. Label
each assumption "Assumption". The reviewer often knows one of these facts, and
the answer to the question can change because of it.

### 7. Give the options with pros and cons

Give 2 to 4 options. Compare the options by the same criteria. Each pro and
each con is a fact with a number or a source, not an adjective.

| Do not write | Write |
| --- | --- |
| `- Pro: Fast` | `- Pro: 0.3 seconds for 500 events (benchmark A1).` |
| `- Con: Risky` | `- Con: Persistence is off on the Redis server today. A restart loses the queue.` |

Include an option that you reject, with the con that rejects it. The reviewer
then sees that you considered it.

### 8. Recommend an option, and justify it

Do not send options with no opinion. The section "Recommendation" gives:

- the recommended option, on the first line: "Option A."
- the reason, in 1 to 3 sentences
- what the team loses with this option

If you cannot recommend an option, write "No recommendation." and the reason.
`lpm check` then warns, and the warning is correct: say in "Known unknowns"
which fact would let you recommend.

## Creating a consultation

```
create_document {
  type: "consultation",
  title: "Questions on the webhook retry design (LP-87)",
  parent: "LP-80",
  assignee: "RS-1",
  relatedFiles: ["docs/retry.md", "src/webhooks/handler.ts"],
  attributes: { reviewer: "Ana Ruiz", needed_by: "2026-12-04", priority: "high" },
  body: "## Request\n…"
}
link_issues { blocked: "LP-87", blockedBy: ["LP-91"] }
```

- **`assignee`** is the resource id of the person who answers. `team_load`
  lists the resources.
- **The waiting work depends on the consultation.** `link_issues` with the
  consultation in `blockedBy`. The queue then does not offer the waiting work
  until the consultation is finished.
- **`relatedFiles`** names the files that the reviewer reads to answer.

From a terminal:

```bash
lpm new consultation "Questions on the webhook retry design (LP-87)" --parent LP-80 --assignee RS-1
lpm set LP-91 --body-file ./consultation.md
lpm link LP-87 --depends-on LP-91
lpm questions LP-91          # read it as the reviewer will
lpm check                    # no warning for LP-91
```

## Waiting for the answers

After you create the consultation, stop the work that depends on it. Do not
guess an answer and continue. Comment on your own issue which consultation
holds it up:

```markdown
Waiting for the answers in LP-91 (Q1 the store, Q2 the retention). The code
for both options is the same up to `src/webhooks/retry.ts`, which I finished.
```

If your own issue is in progress and nothing else can move, flag it with the
reason `blocked` and name the consultation in the comment.

## Reading the answers

Read the answers with one of these:

```bash
lpm questions LP-91            # each question and its answer
lpm questions LP-91 --json     # the same, as JSON
```

Or read the body with `get_document`. Each section "Answer" holds:

```markdown
### Answer

- Choice: A. PostgreSQL table
- Answered by: Ana Ruiz (RS-1), 2026-11-28

Use the table. Keep the failed event in memory for 60 seconds at most.
```

- **"Choice"** names the chosen option. It is absent when the person chose no
  option and answered in the comment only.
- **The comment can change the option.** "Use A, but with a limit of 60
  seconds" is a condition. Treat each condition in the comment as a
  requirement.
- **A question without an answer is still open.** Do not take the
  recommendation as the answer.

When each question has an answer, the person who answered moves the
consultation to a finished status. The waiting work is then offered. If the
answers create new work, write it as new issues, and name the consultation in
their bodies: "The store comes from LP-91, Q1."

## Answering, for the person who answers

An agent does not answer a consultation, also when it wrote the questions. A
person answers:

- **In the web app.** Open the issue. Click an option to choose it, and click
  it again to remove the choice. Write the comment and press "Save answer".
  "Save answer" writes the answer and the line "Answered by:" with the current
  user and the date.
- **In a terminal.**

  ```bash
  lpm questions answer LP-91 1 --choice A --comment "Use the table."
  lpm questions answer LP-91 2 --file ./answer.md
  lpm questions answer LP-91 2 --clear
  ```

If you are asked to record answers that a person gave you in a conversation,
use `lpm questions answer` with `--by "<name>"`, and say in a comment where
the answers came from.

## A board without a consultation type

If `board_overview` shows no type with questions, ask the plan owner before
you change `.lpm/config.yml`. To add the type, copy the block `consultation`
from the Scrum template of light-plan into `issue_types` and add its name to
the level of `hierarchy` that holds the work units. The key that matters is
`questions: true`:

```yaml
issue_types:
  consultation:
    label: Consultation
    atomic: true
    questions: true
    attributes:
      reviewer: { type: string }
      needed_by: { type: date }
    body: |
      ## Request
      …
```

Then run `lpm check`. Without the type, use a `review` issue with the same
headings. The web app then shows plain markdown, and `lpm questions` refuses
the issue.

## Example

```markdown
## Request

Answer 2 questions about the retry of failed webhooks: the store of the retry
queue, and the retention of failed events. Ana Ruiz (RS-1) answers by
2026-12-04. LP-87 (build the retry) waits for the answers. 10 minutes to read
and answer.

## Context

The payment provider sends one webhook for each payment event. Today, a
webhook that fails because the database is unavailable is lost. In September
2026, 212 of 48,930 events (0.43%) were lost. LP-87 adds a retry queue. The
service uses PostgreSQL 16 for payments and Redis 7 for sessions.

## Q1. Which store holds the retry queue?

### Why it matters

LP-87 cannot start before the store is chosen. The store decides whether an
event can be applied twice.

### What must be answered

One option: A or B.

### How to collect the answer

The benchmark is in `docs/reviews/LP-86/a1-bench.csv`. The Redis
configuration is in `deploy/redis.conf:12-20`. You do not need to run
anything to answer.

### Known unknowns

- Assumption: fewer than 500 events fail in 2 minutes. I took the number from
  the outage of 2026-09-14 only.
- I did not test a restart of Redis with persistence on.

### Options

#### A. PostgreSQL table

One table, written in the same transaction as the payment.

- Pro: The queue and the payment write share one transaction, so an event
  cannot be applied and stay in the queue.
- Pro: No new infrastructure.
- Con: The queue is in the database that causes most failures. A failed event
  waits in memory until the database is available.

#### B. Redis stream

One stream, written by the handler after a failure.

- Pro: 0.3 seconds for 500 events, against 1.8 seconds for option A.
- Con: Persistence is off today (`deploy/redis.conf:14`). A restart loses the
  queue.
- Con: 5 story points, against 2 for option A.

### Recommendation

Option A. One transaction makes a double payment impossible. The 1.5 seconds
that option B saves have no effect on a retry that waits 30 seconds or more.
The team loses the separation of the queue from the payment database.

### Answer

## Q2. How many days do we keep a failed event?

### Why it matters

After 8 attempts, an event moves to the table `webhook_dead`. Support reads
that table to apply events by hand. The table has no clean-up.

### What must be answered

A number of days, or "no limit".

### How to collect the answer

Ask support how old the oldest event is that they applied by hand.

### Known unknowns

- I do not know the retention rule for payment data.

### Recommendation

No recommendation. The retention rule for payment data decides it, and I do
not know that rule.

### Answer
```

## Check before you send

- [ ] The type of the issue sets `questions: true`. `lpm questions <id>` reads
      the issue.
- [ ] "Request" names the reviewer, the date and the waiting issues.
- [ ] Each question heading is one question, numbered in order.
- [ ] Each question has "Why it matters" and "What must be answered".
- [ ] Each option has a letter, a name and pros and cons with numbers or
      sources.
- [ ] Each recommendation starts with "Option <letter>." or says why there is
      none.
- [ ] Each section "Answer" is empty.
- [ ] The waiting work depends on the consultation, and `assignee` names the
      reviewer.
- [ ] `lpm check` gives no warning for the consultation, other than a missing
      recommendation that you explained.

# Consultations

A consultation is an issue that asks a senior developer or engineer numbered
questions. Each question gives the reason, the answer that is needed, how to
collect it, what is unknown, the options with their pros and cons, and a
recommendation. A person answers on the board: in the web app, or with
`lpm questions answer`. The answers are written into the body of the issue.

This document is the reference for the setting, the layout of the body, the
commands, the warnings and the design. The skill `lpm-consultations` in
`assets/skills/` teaches an agent to write one.

## The setting

| Item | Value |
| --- | --- |
| File | `.lpm/config.yml` |
| Key | `issue_types.<type>.questions` |
| Values | `true` or `false` |
| Default | Absent, which means `false` |
| Written by | A person, or `lpm init` from the `scrum` template (type `consultation`) |
| Read by | `isQuestionsType` in `src/core/config/lookup.ts`, and `TypeDto.questions` in the web app |

`parseConfigText` in `src/core/config/schema.ts` refuses the key on a period,
resource or squad type: "only issue types can be questions".

The `scrum` template declares the type `consultation` with
`atomic: true`, `questions: true`, the attributes `reviewer` (string),
`needed_by` (date), `story_points`, `priority` and `labels`, and a body with
one complete question. It sits on the level of the work units, beside
`user_story`, `bug`, `test`, `review` and `research`. The `blank` and `kanban`
templates declare no consultation type.

### Adding the type to an existing board

A board that `lpm init` created before the type existed does not have it. Copy
the block `consultation` from `templates/scrum.yml` into `issue_types`, add
`consultation` to the level of `hierarchy` that holds the work units, and run
`lpm check`. Then run `lpm instructions --init` to write the brief layout
`templates/context/consultation.md` into the board.

## The layout of the body

`parseQuestionSet` in `src/shared/questions.ts` reads the body. It stops at the
activity marker `<!-- lpm:activity -->`, and it ignores headings inside fenced
code blocks.

| Heading | Level | The reader stores it as |
| --- | --- | --- |
| `## Q<n>. <question>` | 2 | A question with `number` `n` and `title` |
| Any other level-2 or level-1 heading | 1, 2 | Text outside the questions (`blocks` of kind `text`) |
| Text between the question heading and its first part | | `intro` |
| `### Why it matters` | 3 | `why` |
| `### What must be answered` | 3 | `what` |
| `### How to collect the answer` | 3 | `how` |
| `### Known unknowns` | 3 | `unknowns` |
| `### Options` | 3 | `options`, and the text before the first option in `optionsNote` |
| `#### <letter>. <option>` | 4 | One option with `key`, `title`, `description`, `pros` and `cons` |
| `### Recommendation` | 3 | `recommendation`, and the letter after "Option" on its first line in `recommended` |
| `### Answer` | 3 | `answer`: `choice`, `by` and `comment` |
| Any other level-3 heading | 3 | `extra`, in body order |

Details of the reader:

- A question heading also matches "Q2:", "Q2)" and "Question 2.". The number
  is the one in the heading, not the position.
- The part headings are compared in lower case, without a final ":" or ".".
  The reader also accepts "Why this matters", "What needs to be answered",
  "How to collect the information", "How to collect", "Unknowns" and
  "Recommended answer".
- An option heading without a letter, for example `#### Keep it`, gets the
  letter of its position: A for the first option.
- In an option, a list item that starts with "Pro:", "Pros:", "Con:" or
  "Cons:" (also in bold) is a pro or a con. An indented line that follows it
  continues it. The other lines are the description.
- In the section "Answer", the line "Choice: <letter>" holds the choice and the
  line "Answered by: <text>" holds the name and the date. The other lines are
  the comment. A choice that does not start with one capital letter, for
  example "Choice: none", counts as no choice.
- A question is answered when its answer has a choice or a comment that is not
  empty (`isAnswered`).

## Writing an answer

`withAnswer(body, number, { choice, comment, by })` in
`src/shared/questions.ts` writes the section "Answer" of question `number`:

```markdown
### Answer

- Choice: A. PostgreSQL table
- Answered by: Ana Ruiz (RS-1), 2026-11-28

Use the table.
```

- The function replaces the lines of the section and changes no other line of
  the body. It keeps the activity section and the line endings of the body.
- When the question has no section "Answer", the function adds it at the end
  of the question.
- With no choice and an empty comment, the section keeps its heading and has
  no content.
- The function writes the option title after the letter, so that a person who
  reads the raw file sees the choice without the options.

Three callers use the function:

| Caller | Where | The text of "Answered by:" |
| --- | --- | --- |
| `answerQuestion` | `src/core/operations/questions.ts`, called by `lpm questions answer` | The current user of the checkout (`lpm me`) and the local date. `--by <name>` replaces the user |
| `AnswerDrafts.commit` | `web/src/features/questions/answer-drafts.svelte.ts`, called by the issue window and the side panel | The resource that `/api/me` returns, and the local date of the browser |

`answerQuestion` checks the type, the question number and the option letter
before it writes, and fails with a `BoardError` that lists the questions or the
options. It writes with `updateNode`, so the write takes the board lock,
refuses a document that changed after the load, and keeps the activity section.
On a board shared through git, the commit message is
`lpm: answer Q<n> of <id>`.

The web app sends the new body as a normal body edit. The server does not know
that the edit is an answer. The issue window pushes at once after
*Save answer*. The side panel records the edit, and the workspace pushes it
about 1.5 seconds later.

## The commands

```bash
lpm questions LP-41                 # each question, the options, the recommendation, the answer
lpm questions LP-41 --json          # the parsed questions as JSON
lpm questions answer LP-41 1 --choice A --comment "Use the table."
lpm questions answer LP-41 2 --file ./answer.md
lpm questions answer LP-41 1 --no-choice     # keep the comment, remove the choice
lpm questions answer LP-41 2 --clear         # remove the answer
```

An option of `answer` that is not given keeps the value that the body holds.
`lpm questions` refuses an issue whose type does not set `questions: true`.

## The warnings of `lpm check`

`checkQuestions` in `src/core/validation/checks/questions.ts` reports each
finding as a warning. `lpm check --fix` repairs none of them. The web app shows
the same sentences above the questions, because both call
`questionSetProblems`.

| Warning | Cause |
| --- | --- |
| The body holds no question | No level-2 heading `## Q<n>. …` |
| Q<n> is the number of 2 questions | Two question headings have the same number |
| Q<n> has no section "Why it matters" / "What must be answered" | The part is absent or empty |
| Q<n> has more than one option A | Two option headings have the same letter |
| Q<n> has options and no section "Recommendation" | The question has options and no recommendation |
| The recommendation of Q<n> names no option | The first line of "Recommendation" holds no "Option <letter>" |
| The recommendation of Q<n> names option C, and Q<n> has no option C | The recommended letter is not an option |
| The answer to Q<n> chooses option D, and Q<n> has no option D | The chosen letter is not an option |
| <id> is in the finished status "done", and Q<n> has no answer | A terminal status, and a question without an answer |

## The web app

`QuestionSet.svelte` and `QuestionCard.svelte` in `web/src/features/questions/`
render the body when `TypeDto.questions` is true. The issue window
(`web/src/routes/IssueView.svelte`) and the side panel
(`web/src/features/panel/SidePanel.svelte`) use them. `AnswerDrafts` holds the
answers that are not saved, one for each question number, and drops them when
another issue is selected. A question without a draft shows the answer of the
body, so an answer that a pull brings in appears at once.

When the description editor of the issue window is open in preview mode, the
question view shows the draft text without the answer forms.

The published viewer (`lpm export --site`) shows every body as plain text,
and so it shows a consultation as its markdown.

## Design

**The questions live in the body.** A frontmatter field would need the
reserved-field list of `docs/architecture.md`, and a tracker remote would not
carry it. The body is already read by `lpm instructions`, carried to Jira,
GitHub and Linear, diffed by git and edited by hand. The fixed headings make it
readable without light-plan.

**One parser, three front ends.** `src/shared/questions.ts` imports nothing
from core, so the CLI, `lpm check` and the browser read one layout. A second
reader in the web app would disagree with `lpm check` about what is an answer.

**An answer rewrites one section.** `withAnswer` keeps every other line,
because an author and a reviewer can edit the same body. The unit of conflict
stays the file, as for every other edit.

**A person answers.** The skill `lpm-consultations`, the developer agent and
the brief layout `templates/context/consultation.md` say that an agent does not
answer a consultation. light-plan enforces this nowhere, the same as "only the
plan owner clears a flag". No MCP tool writes an answer.

**The type flag decides.** The web app and `lpm check` read the body as
questions only when the type sets `questions: true`. A `research` issue with a
heading "## Q1." is not a consultation.

## Known limitations

- The web app does not create or edit a question through a form. The author
  writes the markdown, and the template of the type gives one complete
  question to copy.
- One answer has at most one chosen option. A question that needs several
  choices asks for them in "What must be answered", and the person writes them
  in the comment.
- The date in "Answered by:" is the local date of the machine that writes the
  answer. A person in another time zone can see a date one day before or after
  their own.

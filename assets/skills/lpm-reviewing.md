---
name: lpm-reviewing
description: Review a gated parent on a light-plan board — a feature, an epic or another issue whose type sets the key `rollup` to `review` and whose issues inside are all finished. Load this when `next_tasks` or `lpm task next` offers an item with the stage `review`, when asked to "review LP-12", "approve this feature" or "check the work of this epic", or before you approve or request changes on a parent. It covers how to collect the evidence (the brief, the handover notes, the commits, the diffs, the run logs, the tests), what to check, how to decide, and the comment that records the decision.
roles:
  - developer
---

# Reviewing a gated parent on a light-plan board

A gated parent closes only when a reviewer approves it. This skill tells the
reviewer how to collect the evidence, what to check and how to record the
decision. Load the `lpm` skill first for the tool map, and `lpm-writing` before
you write a comment.

Two agents apply this skill:

- `lpm-reviewer` conducts a review and records the decision.
- `lpm-review-evidence` collects the evidence for one child or one parent and
  returns a report. It writes nothing.

## What a review is

A board gates an issue type with the key `rollup` in `.lpm/config.yml`:

```yaml
issue_types:
  feature:
    rollup: review   # close (the default) or review
```

When every issue inside a gated parent is finished, the roll-up moves the
parent to the waiting status. This status has `review: true` and is neither
active nor terminal, for example `to_review`. The parent is then a **review
unit**. `next_tasks` and `lpm task next` offer it to the assignee of the parent
with `stage: "review"`.

Work that depends on the parent stays blocked until the review closes it. A
slow review therefore idles the people who wait on the parent. Start a review
before new work at the same priority. The queue already ranks it that way.

## The procedure

1. Claim the review.
2. Read the brief.
3. Collect the evidence for each child.
4. Check the work against the requirements.
5. Decide, and record the decision in one comment.

### 1. Claim the review

```
next_tasks { assignee: "<you>" }          # an item with stage: "review"
start_task { id: "LP-12", assignee: "<you>" }
```

```bash
lpm task next          # prints "review" beside a review
lpm task start LP-12
```

The claim moves the parent to the reviewing status, for example `in_review`.
This status has `review: true` and `active: true`. The roll-up leaves it alone.

### 2. Read the brief

```
get_instructions { id: "LP-12" }         # returns stage: "review"
```

```bash
lpm instructions LP-12
```

The review brief contains these parts:

- The requirements of the parent and of its ancestors.
- Each child, with its status, its assignee, its body, its files and its
  handover notes.
- The library documents that the parent or its ancestors reference.
- The issues that wait for this review.

The layout comes from `.lpm/templates/review/<type>.md`, then
`.lpm/templates/review/default.md`, then the built-in layout. A board can
therefore ask its reviewers for more than this skill lists. Follow the brief
where the two differ.

### 3. Collect the evidence for each child

A handover note says what the author thinks changed. The commits and the tests
show what changed. Read both, and compare them.

| Evidence | MCP | CLI or shell |
| --- | --- | --- |
| The child and its activity log | `get_document { id }` | the file `_issue.md` in the folder of the child |
| The comments and the handover note | `list_comments { id }` | `lpm comment <id> --list` |
| The files that the issue names | the field `relatedFiles` | the field `related_files` |
| A library document | `get_library_document { id }` | `lpm library show <id>` |
| The commits of the issue | none | `git log --grep "<id>:"` |
| The diff of a commit | none | `git show <sha>` |
| An agent run on the issue | none | `runs/<id>/*.json` in the board folder |

**Find the commits of a child.** Try these sources in this order:

1. **The handover note and the attribute `commit`.** Ask every author to name
   the commit SHAs or the branch in the note. Some types declare an attribute
   for the commit, for example `commit` on `user_story` in the scrum template.
   The frontmatter of the child holds its value.
2. **The message convention of the agent runner.** `lpm queue agent --commit
   task` writes the message `<id>: <title>` for each issue. `--commit parent`
   writes `<parent id>: complete <parent title>` when the last issue under the
   parent finishes. Search for both:

   ```bash
   git log --oneline --grep "LP-14:" --grep "LP-12:"
   ```

   A person rarely follows this convention. An empty result does not prove
   that no commit exists.
3. **The files of the issue.** `git log --oneline -- <path>` lists the commits
   that touched each file in `related_files`.
4. **The time window.** The activity section at the end of the body of the
   child records the claim with a timestamp. The finish is the timestamp of
   the handover note, or of the board commit that set the terminal status.
   Search the commits between the two:

   ```bash
   git log --oneline --since "2026-10-24T10:48" --until "2026-10-24T15:10"
   ```

**Read the change as one diff.** When the commits of the parent are
consecutive, diff the range from the parent of the first commit to the last
commit:

```bash
git diff --stat <first-sha>^..<last-sha>
git diff <first-sha>^..<last-sha> -- <path>
```

**Find the history of the board.** The board and the code are often in two
repositories. In this order:

- `.lpm/.git` exists: the board has its own repository. Run
  `git -C .lpm log --oneline -- board/` to see when each document changed.
- `.lpm/config.yml` contains only the key `store`: the board is in a central
  store. `lpm store` prints its folder. Run `git log` in that folder.
- Else, the project repository tracks `.lpm/`. Run `git log -- .lpm/`.

The commits of the code are never in the repository of the board.

**Read the agent runs.** `lpm queue agent` writes one JSON file for each run
to `runs/<issue id>/<timestamp>.json` in the board folder. The board folder is
`.lpm/`, or the folder that `lpm store` prints for a central store. The file holds `completed`,
`summary`, `details`, `error` and `stats` (model, duration, tokens, cost). It
holds no SHA and no diff. A run with `completed: false` or an `error` explains
a flag or a missing commit.

### 4. Check the work

Check the parent as a whole. Each child was already finished by its author, and
the review adds what no single author saw.

- [ ] Each requirement and each item of the definition of done of the parent
      has a child that delivers it. List any requirement without one.
- [ ] Each child meets its own acceptance criteria. Read the diff, not only the
      note.
- [ ] The children work together. Look for two children that changed the same
      function, two schemas for one record, or a call between two children
      that no test covers.
- [ ] The tests pass. Run the test command of the project yourself, and record
      the command and the result. Do not approve on a result that you did not
      see.
- [ ] The tests cover the requirements. A changed behaviour without a test is
      a finding.
- [ ] The follow-ups and assumptions in the handover notes are recorded as
      issues or answered. An assumption that changes behaviour needs a
      decision.
- [ ] No child changed more than its issue asked. A change outside the scope
      needs its own issue.
- [ ] No issue inside the parent is flagged. `flagged_issues` lists them.

For an **epic**, each feature inside it already passed its own review. Do not
repeat those reviews. Check the integration between the features, the
requirements of the epic, and the work that the epic unblocks.

### 5. Decide and record the decision

Choose one of three outcomes.

**Approve.** Every check passed. Finish the parent with the review comment in
the same call:

```
finish_task { id: "LP-12", comment: "<the review comment>" }
```

```bash
lpm comment LP-12 -f review.md && lpm task done LP-12
```

The parent closes and its dependents unblock. If the grandparent is gated and
all its children are now finished, the grandparent moves to review in turn.

**Request changes.** At least one check failed. Create one child issue under
the parent for each change. Give each change a body that a developer can work
without you: what is wrong, where, and how to verify the fix.

```
create_document { type: "bug", parent: "LP-12", title: "...", body: "...", relatedFiles: ["src/api/login.ts#L40-L58"] }
add_comment { id: "LP-12", body: "<the review comment, with the new ids>" }
```

Do not call `finish_task`. The new open issue moves the parent back to the
work status. The queue offers the review again when the new issues are
finished. `finish_task` refuses a gated parent while an issue inside it is
open.

Assign each new issue as the original child was assigned, unless the change
needs a more senior person. A claim replaced the pool assignee of the parent
with your name, so the next review of this parent comes to you.

**Flag.** You cannot decide, for example because a requirement has two
readings or you have no access to run the tests. Flag the parent with the
question:

```
flag_issue { id: "LP-12", reason: "help", comment: "<what stops the decision, and who can answer>" }
```

### The review comment

Write one comment for each review, in this structure:

```markdown
## Decision

Approved. | Changes requested: LP-31, LP-32.

## What I checked

- LP-14 Payment form: commits a1b2c3d..e4f5a6b, read the diff of
  `src/checkout/form.ts`. Meets the 4 acceptance criteria.
- LP-15 Gateway call: commit 9f8e7d6. Criterion 3 (timeout) has no test.
- Integration: LP-14 calls the client of LP-15 in `form.ts:88`. Covered by
  `test/checkout.test.ts:120`.

## How I verified it

`npm test` on 7d6c5b4: 412 passed, 0 failed.

## Findings

1. LP-15 has no test for the timeout of 10 s. Raised as LP-31.
2. ...

## Not checked

The load test in the definition of done. No environment was available.
```

Name each commit, each file and each command. A reviewer who wrote "looks
good" left no evidence for the next person. Load `lpm-writing-reviews` when you
must ask another person for a decision before you can finish.

## Running a review with sub-agents

The agent host can split a review into collection and decision:

1. The main session claims the review and reads the brief. A second claim by
   the same person changes nothing, so `lpm-reviewer` can claim again.
2. It starts one `lpm-review-evidence` agent for each child, in parallel. Each
   agent returns a report with the commits, the diff summary, the test result
   and the gaps between the note and the diff.
3. It gives the reports to `lpm-reviewer`, which checks the parent and records
   the decision.

Some hosts, Claude Code among them, do not let a sub-agent start another
sub-agent. `lpm-reviewer` therefore collects the evidence itself when it
receives no report.

## Hard rules

- **Do not approve with an open question.** Flag the parent, or request the
  change.
- **Do not close a gated parent with `lpm move --status`.** That command skips
  the guard that refuses a parent with open issues. Approve with `finish_task`
  or `lpm task done`.
- **Do not fix the code during a review.** A finding goes into a child issue,
  so the fix gets its own author, commits and handover note.
- **Do not reopen a finished child.** Create a new child issue for each change.
  A reopened child loses the record of what was finished and reviewed.
- **Record what you did not check.** A missing check that nobody wrote down
  looks like a passed check.

/**
 * The layout behind every board.
 *
 * It names no type, no status and no attribute, because it has to work on a
 * board whose hierarchy is `Program › Epic › Feature › Story › Sub-task` and on
 * one whose hierarchy is a single `task`. That is the whole point of it: a
 * board that has never heard of context templates still gets a brief, and it is
 * the brief the requirement asked for — the title and body of the issue's
 * parents, in order, then the issue itself, then the two directions along the
 * graph: what it was sequenced after (and what that work touched) and what is
 * sequenced after it.
 *
 * A board wanting more says so in `.lpm/templates/context/`, where it can name
 * its own types. `lpm instructions --init` writes starters to begin from; this
 * text and `templates/context/default.md` are deliberately the same layout, so
 * ejecting the starters changes nothing until somebody edits them.
 *
 * Note `.length` on the list guards: an empty array is truthy in JavaScript, so
 * `<% if (ancestors) { %>` would always be taken.
 */
export const BUILTIN_CONTEXT_TEMPLATE = `# Working brief: <%= issue.id %> — <%= issue.title %>

<%= issue.type_label %> · <%= issue.status_label %><% if (issue.period) { %> · scheduled in <%= issue.period.title %> (<%= issue.period.starts %> → <%= issue.period.ends %>)<% } %><% if (issue.assignee) { %> · assigned to <%= issue.assignee.title %><% } %>
<% if (work_branch) { %>

Branch: \`<%= work_branch.name %>\`, from \`<%= work_branch.base %>\`
<% } %>

<% if (issue.flag) { %>
> **This issue is flagged: <%= issue.flag_label %>.** Work on it has stopped and
> somebody is waiting on an answer. Read the work log at the bottom before doing
> anything — the flag is cleared by whoever is running the plan, not by picking
> the work back up.

<% } %>
<% if (ancestors.length) { %>
## Where this sits

Read down. Each level is the reason the next one exists.

<% for (const parent of ancestors) { %>
### <%= parent.type_label %>: <%= parent.title %> (<%= parent.id %>)

<%= heading(parent.body, 4) %>

<% } %>
<% } %>
## The work

### <%= issue.type_label %>: <%= issue.title %> (<%= issue.id %>)

<%= heading(issue.body, 4) %>

<% if (issue.attribute_list.length) { %>
### Fields

<% for (const field of issue.attribute_list) { %>
- **<%= field.label %>**: <%= def(field.value, "—") %>
<% } %>

<% } %>
<% if (project_files.length) { %>
### Files this is about

Open these first. A reference may name a line range, and it may name a file that
does not exist yet — that is usually the point of naming it.

<% for (const ref of project_files) { %>
- \`<%= ref %>\`
<% } %>

<% } %>
<% if (children.length) { %>
### Broken down into

<% for (const child of children) { %>
#### <%= child.title %> (<%= child.id %> · <%= child.status_label %>)

<%= heading(child.body, 5) %>

<% } %>
<% } %>
<% if (docs.length) { %>
## Library documents

The board library holds these documents, and this issue or the work above it
references them. They hold instructions, requirements or background for this
work. Read them before you start.

<% for (const doc of docs) { %>
<% if (doc.missing) { %>
### \`<%= doc.ref %>\` (not in the library)

<%= doc.referenced_by.id %> references this document, and the library does not
hold it. Ask whoever runs the plan where it went.

<% } else { %>
### <%= doc.title %> (\`<%= doc.ref %>\`, referenced by <%= doc.referenced_by.id %>)

<% if (doc.description) { %>
<%= doc.description %>

<% } %>
<%= heading(doc.body, 4) %>

<% } %>
<% } %>
<% } %>
<% if (blocked_by.length) { %>
## Where this comes from

The work this issue was sequenced after. A finished one is what you are building
on — read it rather than re-deriving it. An unfinished one is a reason to ask,
not a reason to guess.

<% for (const blocker of blocked_by) { %>
- **<%= blocker.id %>** <%= blocker.title %> — <%= blocker.status_label %><% if (blocker.done) { %> (done: build on this)<% } else { %> (**not finished**)<% } %>
<% } %>

<% } %>
<% if (upstream_files.length) { %>
### What that work touched

The files the issues above name. Where they overlap with the files this issue
names, that is the code you are about to change again.

<% for (const trail of upstream_files) { %>
- **<%= trail.issue.id %>**: <%= join(trail.files, ", ") %>
<% } %>

<% } %>
<% if (blocks.length) { %>
## Where this is going

The work sequenced after this one. It is what the thing you build has to be
usable *for* — a shortcut that closes this issue and blocks one of these has not
finished the job.

<% for (const waiting of blocks) { %>
### <%= waiting.title %> (<%= waiting.id %> · <%= waiting.status_label %>)

<%= heading(waiting.body, 4) %>
<% if (waiting.project_files.length) { %>
Expects to touch: <%= join(waiting.project_files, ", ") %>
<% } %>

<% } %>
<% } %>
<% if (comments.length) { %>
## Work log

Read this before you start: somebody may have tried this already, or a reviewer
may have left a requirement that never reached the body.

<% for (const note of comments) { %>
### <%= note.at %> — <%= note.author %>

<%= heading(note.body, 4) %>

<% } %>
<% } %>
`;

/**
 * The layout of a review brief, used when the board has no
 * `.lpm/templates/review/` layout for the type and no `default.md` there.
 *
 * A review brief is the brief of a gated parent (`rollup: review`) whose
 * children are all terminal. It names the two outcomes, approve or request
 * changes, and it prints each child with the handover notes left on it and on
 * everything inside it. `templates/review/default.md` holds the same layout
 * with a header comment. @see docs/reviews.md
 */
export const BUILTIN_REVIEW_TEMPLATE = `# Review brief: <%= issue.id %> — <%= issue.title %>

<%= issue.type_label %> · <%= issue.status_label %><% if (issue.assignee) { %> · assigned to <%= issue.assignee.title %><% } %>
<% if (work_branch) { %>

Branch: \`<%= work_branch.name %>\`, from \`<%= work_branch.base %>\`
<% } %>

Every issue inside <%= issue.id %> is finished, and the board asks you to review
that work before <%= issue.id %> closes. Work that depends on <%= issue.id %>
stays blocked until you finish this review.

## What you decide

1. **Approve.** The work inside meets the requirements below. Finish the review
   with \`lpm task done <%= issue.id %>\` or the MCP tool \`finish_task\`, and give a
   comment that says what you checked.
2. **Request changes.** The work is incomplete or wrong. Create one child issue
   for each change with \`lpm new <type> "<title>" --parent <%= issue.id %>\`, then
   stop. The new issues reopen <%= issue.id %>, and the board offers this review
   again when they are finished.

Do not approve while you have an open question. Flag the issue with
\`lpm flag <%= issue.id %> --comment "..."\` and say what you need to decide.

<% if (ancestors.length) { %>
## Where this sits

<% for (const ancestor of ancestors) { %>
### <%= ancestor.type_label %>: <%= ancestor.title %> (<%= ancestor.id %>)

<%= heading(ancestor.body, 4) %>

<% } %>
<% } %>
## The requirements

<%= heading(issue.body, 3) %>

<% if (project_files.length) { %>
## Where it lands

<% for (const ref of project_files) { %>
- \`<%= ref %>\`
<% } %>

<% } %>
## The work to review

<% for (const child of children) { %>
### <%= child.type_label %>: <%= child.title %> (<%= child.id %> · <%= child.status_label %>)

<% if (child.assignee) { %>
Done by <%= child.assignee.title %>.

<% } %>
<%= heading(child.body, 4) %>

<% if (child.project_files.length) { %>
Files: <%= join(child.project_files, ", ") %>

<% } %>
<% const notes = [child, ...child.descendants].filter((view) => view.comments.length) %>
<% if (notes.length) { %>
#### Handover notes

<% for (const view of notes) { %>
<% for (const note of view.comments) { %>
- **<%= view.id %>**, <%= note.at %>, <%= note.author %>:

<%= indent(note.body, 2) %>

<% } %>
<% } %>
<% } else { %>
No handover note was left on this issue. Ask its author what changed, or read
the commits.

<% } %>
<% } %>
<% if (docs.length) { %>
## Library documents

<% for (const doc of docs) { %>
<% if (!doc.missing) { %>
### <%= doc.title %> (\`<%= doc.ref %>\`)

<%= heading(doc.body, 4) %>

<% } %>
<% } %>
<% } %>
<% if (blocks.length) { %>
## What waits for this review

<% for (const waiting of blocks) { %>
- **<%= waiting.id %>** <%= waiting.title %> — <%= waiting.status_label %>
<% } %>

<% } %>
<% if (comments.length) { %>
## Work log

<% for (const note of comments) { %>
### <%= note.at %> — <%= note.author %>

<%= heading(note.body, 4) %>

<% } %>
<% } %>
`;

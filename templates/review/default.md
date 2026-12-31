<% /* ------------------------------------------------------------------------ */ %>
<% /* The review layout every gated type falls back to.                         */ %>
<% /*                                                                            */ %>
<% /* A gated type sets `rollup: review` in .lpm/config.yml. When every issue    */ %>
<% /* inside it is finished, the board offers it for review with this brief.    */ %>
<% /* Copy it to <type>.md in this folder to give one type its own review.      */ %>
<% /* `stage` is "review" here, and each descendant carries its `comments`.     */ %>
<% /* A template is compiled to JavaScript and run: this is code, not markup.   */ %>
<% /* ------------------------------------------------------------------------ */ %>
# Review brief: <%= issue.id %> — <%= issue.title %>

<%= issue.type_label %> · <%= issue.status_label %><% if (issue.assignee) { %> · assigned to <%= issue.assignee.title %><% } %>
<% if (work_branch) { %>

Branch: `<%= work_branch.name %>`, from `<%= work_branch.base %>`
<% } %>

Every issue inside <%= issue.id %> is finished, and the board asks you to review
that work before <%= issue.id %> closes. Work that depends on <%= issue.id %>
stays blocked until you finish this review.

## What you decide

1. **Approve.** The work inside meets the requirements below. Finish the review
   with `lpm task done <%= issue.id %>` or the MCP tool `finish_task`, and give a
   comment that says what you checked.
2. **Request changes.** The work is incomplete or wrong. Create one child issue
   for each change with `lpm new <type> "<title>" --parent <%= issue.id %>`, then
   stop. The new issues reopen <%= issue.id %>, and the board offers this review
   again when they are finished.

Do not approve while you have an open question. Flag the issue with
`lpm flag <%= issue.id %> --comment "..."` and say what you need to decide.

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
- `<%= ref %>`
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
### <%= doc.title %> (`<%= doc.ref %>`)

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

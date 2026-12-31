<% /* A consultation asks a person numbered questions. The body holds them.      */ %>
<% /* The questions use the layout of `src/shared/questions.ts`, so the web app  */ %>
<% /* can show their options as buttons. This layout prints the body unchanged. */ %>
# <%= issue.id %> — <%= issue.title %>

This issue is a **consultation** on the **<%= board.name %>** board. It asks
numbered questions, and the work under "What waits for the answers" cannot
continue until each question has an answer.

Status: <%= issue.status_label %><% if (issue.attributes.reviewer) { %> · reviewer <%= issue.attributes.reviewer %><% } %><% if (issue.attributes.needed_by) { %> · needed by <%= issue.attributes.needed_by %><% } %>
<% if (work_branch) { %>

Branch: `<%= work_branch.name %>`, from `<%= work_branch.base %>`
<% } %>

<% if (issue.flag) { %>
> **Flagged: <%= issue.flag_label %>.** The consultation stopped. The work log
> below says why. Deal with the flag before you answer.

<% } %>
<% if (feature) { %>
## What it belongs to: <%= feature.title %> (<%= feature.id %>)

<%= heading(feature.body, 3) %>

<% } %>
## The questions

<%= heading(issue.body, 3) %>

<% if (project_files.length) { %>
### Files to read

<% for (const ref of project_files) { %>
- `<%= ref %>`
<% } %>

<% } %>
<% if (blocks.length) { %>
## What waits for the answers

<% for (const waiting of blocks) { %>
- **<%= waiting.id %>** <%= waiting.title %> — <%= waiting.status_label %>
<% } %>

<% } %>
<% if (blocked_by.length) { %>
## The work that the questions are about

<% for (const item of blocked_by) { %>
### <%= item.type_label %>: <%= item.title %> (<%= item.id %> · <%= item.status_label %>)

<%= heading(item.body, 4) %>

<% } %>
<% } %>
<% if (docs.length) { %>
## Library documents

The board library holds these documents, and this issue or the work above it
references them.

<% for (const doc of docs) { %>
<% if (doc.missing) { %>
### `<%= doc.ref %>` (not in the library)

<%= doc.referenced_by.id %> references this document, and the library does not
hold it. Ask whoever runs the plan where it went.

<% } else { %>
### <%= doc.title %> (`<%= doc.ref %>`, referenced by <%= doc.referenced_by.id %>)

<% if (doc.description) { %>
<%= doc.description %>

<% } %>
<%= heading(doc.body, 4) %>

<% } %>
<% } %>
<% } %>
<% if (comments.length) { %>
## Work log

<% for (const note of comments) { %>
### <%= note.at %> — <%= note.author %>

<%= heading(note.body, 4) %>

<% } %>
<% } %>
## How to answer

- A person answers the questions. An agent does not answer the questions of a
  consultation, also when it wrote them.
- Answer in the web app: open the issue, choose an option for each question,
  write a comment and press "Save answer".
- Or answer from a terminal:
  `lpm questions answer <%= issue.id %> <number> --choice <letter> --comment "..."`.
- `lpm questions <%= issue.id %>` lists each question and its answer.
- When each question has an answer, move the issue to a finished status. The
  work that waits for the answers is then offered.
- If you cannot answer a question, write why in its comment, or flag the issue:
  `lpm flag <%= issue.id %> --reason help --comment "..."`.

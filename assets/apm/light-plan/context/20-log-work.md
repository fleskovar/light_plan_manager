## Log development work on the light-plan board

The light-plan board in `.lpm/` is the source of truth for the work of this project. Log each piece of development work on the board, even when the user does not ask for it.

### When to log

Log the work when the user asks for any of these:

- A new feature or an improvement to existing behavior.
- A bug fix, or a report of a defect.
- A refactor, a migration, a dependency upgrade or a performance change.
- A test, a documentation change or a research task that leads to a code change.

Do not log a question, an explanation, a code review without changes or a one-line edit that the user dictates.

### What to do

1. Call `board_overview` to read the types, statuses and hierarchy of this board. Do not assume that a type or a status exists.
2. Search the board with `list_documents` for an issue that already covers the work. When one exists, work on it and do not create a duplicate.
3. Call `list_templates`. When a template covers the work, call `instantiate_template`.
4. Otherwise, call `create_document` with the type that fits the work, for example `bug` for a defect. Place it under the parent that fits and link it to related issues with `link_issues`.
5. Write the title and the body with the `lpm-writing` and `lpm-writing-items` skills. State the problem or the goal, the requirements and the definition of done.
6. When a file, a command or a number can prove that the work is complete, add a condition with `save_condition`. Do it before the work starts. When a step must follow a change of the board, add an action with `save_action`. The skills `lpm-conditions` and `lpm-actions` say when each one helps.
7. Call `start_task` before you change code. Call `add_comment` when you learn something that the next reader needs.
8. Call `finish_task` with a handover note when the work is done. Call `flag_issue` when you cannot continue and say what would unblock you.

### Rules

- Log the issue before you start the work, not after it.
- When the user asks for several unrelated changes, create one issue for each change.
- When the work grows during implementation, create a new issue for the new scope and link it. Do not enlarge the first issue.
- When you find a defect or an improvement outside the request, log it as a new issue and tell the user. Do not fix it without being asked.
- When the board has no `.lpm/` folder, or the `light-plan` MCP server is not available, tell the user and ask before you continue. Do not create the board yourself.
- Never edit files under `.lpm/` by hand. Use the board tools.
- At the end of your reply, give the id of each issue that you created or updated.

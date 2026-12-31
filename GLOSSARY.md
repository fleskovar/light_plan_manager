# light-plan

light-plan keeps a plan as a board of documents, for the people and the agents
that do the work. This glossary fixes the terms that have more than one possible
reading.

## Language

### Folders

**Project Folder**:
The folder that a board belongs to. When several git worktrees use one board, it
is the folder in the main checkout.
_Avoid_: Root, board folder

**Workspace**:
The folder where the files of the work change. It can be the **Project Folder**
or a git worktree that uses the same board.
_Avoid_: Working directory, checkout

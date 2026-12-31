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

### Branches

**Work Branch**:
The git branch that holds the commits of an issue. The issue has its own, or the
one of its nearest ancestor that has one.
_Avoid_: Feature branch, issue branch

**Base Branch**:
The git branch from which a **Work Branch** starts, and which gets its merge.
_Avoid_: Target branch, parent branch

**Board Branch**:
The git branch that shares the board itself between people. It holds no work.
_Avoid_: Sync branch

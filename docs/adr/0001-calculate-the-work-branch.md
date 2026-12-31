# Calculate the work branch, and never store it

Several tools must agree on the git branch of an issue. `lpm` calculates the name
each time from the key `branch` of the issue type and from the position of the
issue on the board. It does not write the name on the issue, because a stored name
can disagree with the board, and no check finds the difference.

## Considered options

- **An attribute on each issue.** A person or an agent must write it on each new
  issue. A wrong value sends commits to the wrong branch.
- **Store the name when the work starts.** The name then survives a move of the
  issue. But two stories of one feature can hold different names.

## Consequences

- When a story moves to a different feature, its work branch changes at once. The
  commits stay on the old branch, and a person must move them.
- When a person changes `name` in the config, each open issue gets a new name. The
  branches in git keep their old names.

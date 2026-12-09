## Keep light-plan current

Load the skill `lpm-upgrade` when one of these happens:

- The user asks to upgrade lpm, to update the board, or to use the new features of light-plan.
- `lpm upgrade --check` reports a newer version of light-plan.
- `lpm board update --check` lists changes that the board does not have.
- The user asks whether the project uses light-plan well.

### Rules

- Run the check form of a command first and show its output: `lpm upgrade --check` and `lpm board update --check`.
- Do not run `lpm upgrade`, `lpm board update --yes` or `lpm experimental on` without the user's agreement. Each one changes files that the team shares.
- After an upgrade, refresh the agent files with the route that installed them (hcm, apm or `lpm agent`), then update the board.

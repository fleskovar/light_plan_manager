---
name: lpm-upgrade
description: Bring a project that uses light-plan up to the latest version, and use what the new version offers. Load this when asked to "upgrade lpm", "update the board", "get the new templates", "use the new issue types on this board", "are we using light-plan well", or when `lpm upgrade --check` or `lpm board update --check` reports a change. It covers the three parts that change separately (the lpm package, the agent files of the project and the board), `lpm board update`, how to adopt new issue types and body templates that the update does not copy, and a checklist of the features to turn on.
roles:
  - developer
  - pm
---

# Keeping a light-plan project current

Three parts of a project change separately, and each has its own update
command:

| Part | Where it is | Update command |
| --- | --- | --- |
| The lpm package | the npm install of `light-plan` | `lpm upgrade` |
| The agent files | `.claude/`, `.github/`, `.agents/` and `.mcp.json` of the project | `lpm agent` or `lpm apm install` |
| The board | `.lpm/config.yml` and `.lpm/templates/` | `lpm board update` |

Update them in this order. A newer package brings the newer templates, agent
files and migrations. The two later steps read them from the package.

Each step changes files that the team shares. Show the plan to the person who
owns the project, and write only after the person agrees.

## 1. Find out what is installed

| Question | Command | Answer |
| --- | --- | --- |
| Which lpm runs here? | `lpm --version` | The installed version, for example `0.1.12`. |
| Is a newer lpm published? | `lpm upgrade --check` | The installed version, the latest version and the npm command. |
| Which version wrote the board? | `lpm board update --check` | The key `board_template` in `.lpm/config.yml`, and the changes that the board does not have. |
| How were the agent files installed? | see the table in step 3 | apm or `lpm agent`. |
| Is the board valid? | `lpm check` | Errors and warnings. |

`lpm board update --check` prints a link to the release notes,
`CHANGELOG.md` in the light-plan repository. Read the sections of each version
after the version that the board records. They name each new feature and its
guide.

## 2. Upgrade the package

```bash
lpm upgrade --check   # compare, install nothing
lpm upgrade           # install the latest version
```

`lpm upgrade` runs `npm install -g light-plan@<latest>` for a global install,
and `npm install light-plan@<latest>` for a project install. For a clone or
an `npm link`, it runs nothing: pull the clone and build it. Ask before you
run it, because it changes the machine or the `package.json` of the project.

## 3. Refresh the agent files

The agent files are the agents, skills, instructions and MCP entry that the
agent host reads. Refresh them with the route that installed them:

| The project has | Route | Refresh command |
| --- | --- | --- |
| An `apm.lock.yaml` that names `light-plan` | apm | `lpm apm install` |
| No such entry | `lpm agent` | `lpm agent --target <harness> --project --force` |

light-plan no longer supports hcm. When the project has a folder `.hcm/` that names
`light-plan`, run `hcm uninstall light-plan` first. Then install the files with
`lpm apm install` or `lpm agent`.

Do not edit an installed file. `lpm agent --force` overwrites the edit. Change
the behavior with a skill of the project's own instead.

The refreshed files can add agents and skills. For example, 0.1.12 adds the
agents `lpm-reviewer` and `lpm-review-evidence` and the skills
`lpm-reviewing` and `lpm-review-gates`.

## 4. Update the board

```bash
lpm board update --check   # the plan, with the link to the release notes
lpm board update --yes     # write the plan, after the person agreed
lpm check --fix            # move the parents that the plan listed
lpm instructions --audit   # check the layouts of the briefs
```

`lpm board update` compares the board with the built-in template that the key
`board_template` names (`scrum`, `kanban` or `blank`). A board without the key
is matched by its issue types. `--template <name>` names the template when no
template matches.

| `lpm board update` changes | `lpm board update` does not change |
| --- | --- |
| Each config change of the template since the board's version, for example the issue type `consultation` and the review gate. A change applies whole or is skipped with a reason. | The `body` template, the attributes and the label of an existing issue type. |
| The status mapping of each remote, for a new status. | Any issue: no status, body or parent moves. |
| A missing starter layout in `.lpm/templates/`, and a starter that nobody edited. | A starter layout that a person edited. |
| The key `board_template`. | Settings outside the template, for example `planning`, `git_sync` and the roster. |

Commit the board after the update. `.lpm/` is usually a git repository of its
own: run `git -C .lpm status`. A board with git sync commits and pushes each
change itself.

## 5. Adopt what the update does not copy

### New issue types and body templates

An issue type in `.lpm/config.yml` holds a `body` template. `lpm new` and
`create_document` copy it into each new issue of the type. A newer template can
improve a body, for example the user story, and `lpm board update` keeps the
board's own body. Compare the board with a reference board of the current
template:

```bash
LPM_PROJECT_INDEX=off lpm init <scratch>/lpm-reference --template scrum --local --no-git
git diff --no-index .lpm/config.yml <scratch>/lpm-reference/.lpm/config.yml
```

`<scratch>` names a temporary folder outside the project.
`LPM_PROJECT_INDEX=off` keeps the reference board out of `lpm projects`.
Expect differences in the id prefix and the period ids. Copy each block that
the person wants into `.lpm/config.yml`, then run `lpm check`. Delete the
reference board after the comparison.

A new body template applies to new issues only. Existing issues keep their
bodies. Rewrite an open issue that a team member will still read with
`update_document`, and follow `lpm-writing-items`.

### Existing issues and the new types

A new type can fit work that the board already holds. Convert such an issue
with `lpm convert <id> <type>` (MCP: `convert_document`), for example an open
story that only asks questions into a `consultation`. Run `lpm convert` with
`--dry-run` first, because a type at another level moves the issue.

On a board that gained the review gate, assign each gated feature and epic to
its reviewer. `lpm check` warns about a review without an assignee. Load
`lpm-review-gates`.

### The layouts of the briefs

`lpm instructions --list` prints the layout that each issue type uses.
`lpm instructions --init` writes each missing starter layout and keeps the
existing files. Do not run `lpm instructions --init --force` on a board with
edited layouts, because it overwrites them.

### Reusable plans

`lpm template list` (MCP: `list_templates`) lists the reusable pieces of plan
in `.lpm/registry/`. Check it before you create a feature with its standard
stories. When a team repeats the same set of issues, save the set with
`lpm template new`. Load `lpm-templates`.

## 6. Use the features that fit the project

Suggest each feature that the project does not use, and turn it on only when
the person agrees. Each one changes the shared config or the way the team
works.

| Feature | How to see whether the board uses it | How to turn it on | Load |
| --- | --- | --- | --- |
| Review gates | The key `rollup` on an issue type in `.lpm/config.yml` | `lpm board update`, or edit the config | `lpm-review-gates` |
| Consultations | The key `questions` on an issue type | `lpm board update` on a scrum board, or edit the config | `lpm-consultations` |
| Reusable plans | `lpm template list` | `lpm template new` | `lpm-templates` |
| Actions | `lpm actions list` | `lpm actions add` | `lpm-actions` |
| Completion conditions | `lpm conditions list`, and the key `conditions` in `.lpm/config.yml` | `lpm conditions add` | `lpm-conditions` |
| The board library | `lpm library list` | `lpm library new <id>` | `lpm` (section on the library) |
| Brief layouts | `lpm instructions --list` | `lpm instructions --init` | `lpm-board-setup` |
| Profiles for scoped routing | `lpm profile` | `lpm profile --init <file>` | `lpm-board-setup` |
| Planning mode | `lpm planning` | `lpm planning queue` or `lpm planning periods` | `lpm-board-setup` |
| Sharing through git | `lpm git status` | `lpm git setup` | `lpm-board-setup` |
| Central store | `lpm store` | `lpm store move --to central` | `lpm-central-store` |
| The MCP server for agents | the entry `light-plan` in `.mcp.json` | `lpm mcp setup` | `lpm-board-setup` |
| Tracker remotes and `lpm queue agent` | `lpm experimental` | `lpm experimental on` | `lpm` |

Then check that the work reaches people. `lpm queue simulate --team --skipped`
lists the open work that no one is offered, with the reason. Load
`lpm-board-health` to fix it.

## Hard rules

- **Run the check form first.** `lpm upgrade --check` and
  `lpm board update --check` write nothing. Show their output before you
  write.
- **Ask before each write to shared files.** This includes `lpm upgrade`,
  `lpm board update --yes`, `lpm experimental on`, `lpm planning`,
  `lpm git setup` and `lpm store move`.
- **Map each new status of a remote.** A remote refuses to open while a
  status has no mapping. `lpm board update` drafts the mapping. Check the
  draft before the next sync.
- **Keep the edits of the team.** Do not overwrite an edited layout, body
  template or installed agent file without the person's agreement.
- **Commit the board after each step.** The config and the layouts are part
  of the board's history.

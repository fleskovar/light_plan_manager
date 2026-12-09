# APM: installing the agent assets with Microsoft's Agent Package Manager

`lpm apm install` installs the light-plan agents, skills, instructions and MCP
server into a project with [apm](https://github.com/microsoft/apm), the Agent
Package Manager of Microsoft. It renders an APM package from `assets/` into
the project, then runs `apm install` on that package. `lpm apm` is an
alternative to [`lpm hcm`](hcm.md) and to [`lpm agent`](../README.md#working-with-agents).

This page is the user guide (sections 1 to 6) and the design record
(sections 7 and 8). The code is in `src/cli/commands/apm/`.

## 1. Quick start

Install apm with the instructions in its repository. Then, in a project:

```bash
lpm apm install --target claude            # every role, for Claude Code
lpm apm install --target claude,copilot    # for two harnesses
lpm apm install --type developer           # the developer role only
lpm apm uninstall                          # remove the light-plan package
```

Commit `apm.yml`, `apm.lock.yaml` and the folder `.lpm-apm/`. A teammate then
runs `apm install`, and apm deploys the same files from the lockfile. Run
`lpm apm install` again after you upgrade light-plan.

The MCP server starts as `lpm mcp`. Each person who runs an agent needs `lpm`
on the PATH: `npm install -g light-plan`.

## 2. The commands

| Command | What it does |
| --- | --- |
| `lpm apm install` | Renders the package into `<project>/.lpm-apm/<package>`, then runs `apm install ./.lpm-apm/<package>` in the project. |
| `lpm apm uninstall` | Runs `apm uninstall <entry>` for each light-plan package that `apm.yml` lists, and deletes the rendered folder. |
| `lpm apm build --dir <path>` | Renders every package into `<path>/<package>` and installs nothing. Use it to publish the packages. |

The options:

| Option | Values | Default | Effect |
| --- | --- | --- | --- |
| `--type` | `developer`, `pm`, `all` | `all` | Selects the package: `light-plan`, `light-plan-developer` or `light-plan-pm`. |
| `--target` | apm target names, comma-separated, for example `claude,copilot` | none | Passed to `apm install --target`. Without it, apm reads the key `targets` in `apm.yml`, then detects the harnesses. |
| `--project` | a path | the working directory | The project that receives the package. |
| `--dir` | a path | `<project>/.lpm-apm` | The folder that `install` renders into. `build` requires it. |
| `--tools` | flag | off | Keeps the key `tools` of each agent. See section 5. |

`lpm apm install` passes the exit code of apm through. apm exits 2 when it
finds no target: no `--target`, no key `targets` in `apm.yml` and no harness
folder to detect.

## 3. What a package holds

`lpm apm` renders one package for each bundle in `assets/hcm/`. Today that is
the bundle `light-plan`. The package folder holds these files:

| Package file | Source | Where apm deploys it for Claude Code | Where apm deploys it for Copilot |
| --- | --- | --- | --- |
| `apm.yml` | generated: name, version, description, author, license, MCP server | `apm.yml` of the project lists the package | same |
| `.apm/agents/<name>.agent.md` | `assets/agents/<name>.md` | `.claude/agents/<name>.md` | `.github/agents/<name>.agent.md` |
| `.apm/skills/<name>/SKILL.md` | `assets/skills/<name>.md` | `.claude/skills/<name>/SKILL.md` | `.agents/skills/<name>/SKILL.md` |
| `.apm/instructions/10-light-plan.instructions.md` | generated: the list of the installed agents and skills | `.claude/rules/10-light-plan.md` | `.github/instructions/10-light-plan.instructions.md` |
| `.apm/instructions/20-log-work.instructions.md` | `assets/hcm/light-plan/context/20-log-work.md` | `.claude/rules/20-log-work.md` | `.github/instructions/20-log-work.instructions.md` |
| `.apm/instructions/30-keep-current.instructions.md` | `assets/hcm/light-plan/context/30-keep-current.md` | `.claude/rules/30-keep-current.md` | `.github/instructions/30-keep-current.instructions.md` |

The deployed paths are the ones that apm 0.39.1 wrote in a test project. The
other targets of apm have their own paths. `apm targets` and the targets matrix
of the apm documentation list them.

The `apm.yml` of the package declares the MCP server as a self-defined stdio
server. `lpm apm` reads it from `assets/hcm/light-plan/mcp/light-plan.json`:

```yaml
dependencies:
  mcp:
    - name: light-plan
      registry: false
      transport: stdio
      command: lpm
      args:
        - mcp
```

apm writes the server to `.mcp.json` for Claude Code and Copilot.

Each instruction file has `applyTo: "**"`, so it applies to every file of the
project. Claude Code receives it as a rule in `.claude/rules/`. apm writes
`AGENTS.md` and `CLAUDE.md` only in `apm compile`. `lpm apm` does not run
`apm compile`, because that command rewrites those two files of the project.

## 4. The roles

hcm installs one bundle with a flavor. apm has no flavors. `lpm apm` therefore
renders three packages from the bundle `light-plan`:

| Package | Roles | Agents |
| --- | --- | --- |
| `light-plan` | `developer`, `pm` | all four |
| `light-plan-developer` | `developer` | `lpm-developer`, `lpm-reviewer`, `lpm-review-evidence` |
| `light-plan-pm` | `pm` | `lpm-planner` |

The key `roles` in the frontmatter of each asset decides the packages that
carry it, as for `lpm agent --type`. A project holds one of the three
packages. `lpm apm install --type <role>` uninstalls another light-plan
package of the project before it installs the new one.

## 5. The tools of the agents

apm copies the frontmatter of an agent to every target without a change. The
assets name Claude Code tools in the key `tools`, for example `Read` and
`mcp__light-plan__finish_task`. Other hosts do not know these names. The
Copilot mapping of `lpm agent` leaves the key out for that reason
(`assets/harnesses/copilot.yml`).

`lpm apm install` keeps the key `tools` only when every target is `claude`, or
when you pass `--tools`. The targets come from `--target`. Without the option,
they come from the key `targets` in the project's `apm.yml`, which apm writes
at the first install with `--target`. An upgrade with a plain
`lpm apm install` therefore keeps the decision of the first install. Without the key, each agent gets the
default tools of its harness. For example, `lpm-reviewer` then has the tools
that edit files. Its prompt still tells it not to change code.

`lpm apm build` leaves the key out unless you pass `--tools`.

## 6. Where the package lives

apm records the package in `apm.yml` of the project as the path that it was
given. `lpm apm install` gives a path relative to the project, for example
`./.lpm-apm/light-plan`, so every clone of the project resolves it. The apm
documentation calls a local path dependency "development only". The
project-relative path works with `apm install` in each clone, because the
rendered package is in the repository.

`--dir` renders the package elsewhere. `lpm apm install` then records a path
that starts with `~/` when the folder is under the home folder, and an absolute
path otherwise. Other clones resolve these paths only where the same folder
exists. The command prints a warning.

To publish the packages instead, run `lpm apm build --dir <folder>`, commit the
folder in a git repository and tag it. A project then installs one package with
`apm install <owner>/<repo>/<package>#<tag>`. This repository does not publish
the packages, and this git form is not tested.

**Updates.** `lpm apm install` renders the package again and runs `apm
install`. apm compares the files and deploys the changed ones. It also deletes
a file that the new package no longer holds.

**Uninstall.** `lpm apm uninstall` passes the entry of `apm.yml` to `apm
uninstall`. apm removes the deployed files and the MCP server. Do not run
`apm uninstall light-plan`: apm reads `light-plan` as the name of the MCP
server and refuses.

## 7. Design decisions

- **The package is rendered from `assets/`.** `assets/` stays the only copy of
  the agents and skills, as for the hcm bundle. `lpm apm` reads the bundle
  definitions in `assets/hcm/<name>.yml`: the name, the description, the
  context name and the `files` rules that select the assets. The place of each
  asset in the package is fixed by APM, so `src/cli/commands/apm/package.ts`
  sets it by the kind of the asset. A kind or a shipped file without an APM
  place stops the render with an error.
- **The package is rendered into the project.** `apm.yml` is a committed file.
  A path into a per-user folder differs between Windows, macOS and Linux and
  does not exist on a CI machine. A copy in the project costs the size of the
  assets, 425 KB for the package `light-plan`, and lets `apm install --frozen` work in CI.
- **One package per role.** A project selects a role by the package that it
  installs. Two light-plan packages in one project are allowed by apm, but
  `lpm apm install` keeps one, so `--type` switches the role. It installs the
  new package first and then uninstalls the old one, so a failed install
  leaves the old package in place.
- **A folder outside the project is never deleted.** With `--dir`, several
  projects can use one rendered folder. `lpm apm uninstall` then runs
  `apm uninstall` only and leaves the folder.
- **The MCP server is a dependency of the package.** apm configures a
  self-defined server of a direct dependency. It holds back the server of a
  transitive dependency until the consumer trusts it. A project that depends
  on another package that depends on light-plan must therefore declare the
  server itself, or pass `--trust-transitive-mcp`.
- **apm is a command.** `lpm apm` runs `apm` as a subprocess and never writes
  `apm.yml` or `apm.lock.yaml` itself. It starts `apm` without a shell, because
  the pipx install of apm is an executable. It falls back to a shell on
  Windows only when the executable is not found.

## 8. Verification and sources

Verified with apm 0.39.1 on Windows on 2026-12-09, in test projects:

- A local package installs agents, skills, instructions and the MCP server.
- A plain `apm install` deploys a changed local package and deletes the stale
  files.
- `apm uninstall <path>` removes the files and the MCP server.
- Uninstalling one of two packages that share a skill keeps the shared skill.
- apm records `./…` and `~/…` paths as given.

`test/apm.test.ts` checks the render on every run. Its last case installs and
uninstalls with apm, and it runs only on a machine where `apm` is on the PATH.

Sources:

- https://github.com/microsoft/apm (README)
- https://microsoft.github.io/apm/producer/create-a-package/
- https://microsoft.github.io/apm/producer/write-primitives/
- https://microsoft.github.io/apm/reference/manifest-schema/
- https://microsoft.github.io/apm/reference/cli/install/
- https://microsoft.github.io/apm/consumer/install-mcp-servers/
- https://microsoft.github.io/apm/reference/cli/compile/
- https://microsoft.github.io/apm/reference/cli/uninstall/

Not verified: the targets other than `claude` and `copilot`, the install of a
package from a git repository, and apm 0.40.0. `lpm apm` does not offer
`apm install --global`.

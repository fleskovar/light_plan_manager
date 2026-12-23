# APM: installing the agent assets with Microsoft's Agent Package Manager

`lpm apm install` installs the light-plan agents, skills, instructions and MCP
server into a project with [apm](https://github.com/microsoft/apm), the Agent
Package Manager of Microsoft. It renders an APM package from `assets/` into
a temporary folder, installs the package with apm, and deletes the folder.
`lpm apm` is an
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

Commit `apm.yml`, `apm.lock.yaml` and the installed files, for example
`.claude/` and `.mcp.json`. A teammate gets the files from git. A plain
`apm install` does not create them in another clone. Run `lpm apm install`
again after you upgrade light-plan.

The MCP server starts as `lpm mcp`. Each person who runs an agent needs `lpm`
on the PATH: `npm install -g light-plan`.

## 2. The commands

| Command | What it does |
| --- | --- |
| `lpm apm install` | Renders the package in a temporary folder, packs it with `apm pack`, runs `apm install <bundle>` in the project, and deletes the temporary folder. |
| `lpm apm uninstall` | Deletes the installed files and the MCP server, and removes their rows from `apm.lock.yaml`. |
| `lpm apm build --dir <path>` | Renders every package into `<path>/<package>` and installs nothing. Use it to publish the packages. |

The options:

| Option | Values | Default | Effect |
| --- | --- | --- | --- |
| `--type` | `developer`, `pm`, `all` | `all` | Selects the package: `light-plan`, `light-plan-developer` or `light-plan-pm`. |
| `--target` | apm target names, comma-separated, for example `claude,copilot` | see below | The harnesses that receive the files. |
| `--project` | a path | the working directory | The project that receives the package. |
| `--dir` | a path | none | `build` only: the folder that receives the packages. `build` requires it, and `install` refuses it. |
| `--tools` | flag | off | Keeps the key `tools` of each agent. See section 5. |

Without `--target`, `lpm apm install` uses the first of these sources that
names a target:

1. The targets of the last light-plan install, which `apm.lock.yaml` records.
2. The key `targets` in `apm.yml` of the project.
3. The harnesses that `apm targets` detects in the project.

When no source names a target, the command stops with an error and changes
nothing. `lpm apm install` passes the exit code of `apm install` through.

After an install, `lpm` writes the targets to the key `targets` in `apm.yml` when
the file has no such key. Without the key, a plain `apm install` stops in a
project where it detects two harnesses.

## 3. What a package holds

`lpm apm` renders one package for each bundle in `assets/hcm/`. Today that is
the bundle `light-plan`. The package folder holds these files:

| Package file | Source | Where apm deploys it for Claude Code | Where apm deploys it for Copilot |
| --- | --- | --- | --- |
| `apm.yml` | generated: name, version, description, author, license, MCP server | not deployed | not deployed |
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
package of the project.

## 5. The tools of the agents

apm copies the frontmatter of an agent to every target without a change. The
assets name Claude Code tools in the key `tools`, for example `Read` and
`mcp__light-plan__finish_task`. Other hosts do not know these names. The
Copilot mapping of `lpm agent` leaves the key out for that reason
(`assets/harnesses/copilot.yml`).

`lpm apm install` keeps the key `tools` only when every target is `claude`, or
when you pass `--tools`. Section 2 lists the sources of the targets. An
upgrade with a plain `lpm apm install` therefore keeps the decision of the
first install. Without the key, each agent gets the default tools of its
harness. For example, `lpm-reviewer` then has the tools that edit files. Its
prompt still tells it not to change code.

`lpm apm build` leaves the key out unless you pass `--tools`.

## 6. What stays in the project

`lpm apm install` leaves these files in the project:

| File | Written by | Contents |
| --- | --- | --- |
| `.claude/`, `.github/`, `.agents/` and the folders of other targets | apm | The agents, skills and instructions. |
| `.mcp.json` or the config file of another host | apm | The MCP server `light-plan`. |
| `apm.lock.yaml` | apm and lpm | The path and the hash of each installed file. |
| `apm.yml` | apm and lpm | The apm manifest of the project. apm creates it when it does not exist. It does not list light-plan. `lpm apm uninstall` keeps this file. |

The command leaves no copy of the package. Two folders of apm remain only in
these cases:

- `.apm-local/` holds an id of the checkout that apm uses for its cleanup.
  `lpm apm` deletes this folder when light-plan is all that apm manages in the
  project. A project with other apm packages keeps it. The next update then
  prints the apm message "Set aside MCP write evidence". The message is
  expected, and the update still completes.
- `apm_modules/` holds the sources of other apm packages. For the targets
  `codex`, `cursor` and `gemini`, apm also writes three instruction files of
  light-plan to `apm_modules/<package>/`. `apm compile` reads them there.

To publish the packages instead, run `lpm apm build --dir <folder>`, commit the
folder in a git repository and tag it. A project then installs one package with
`apm install <owner>/<repo>/<package>#<tag>`. This repository does not publish
the packages, and this git form is not tested.

**Updates.** `lpm apm install` deletes the files of the last install and then
installs the new package. A file that the new package does not hold is gone
after the update. `lpm` first runs `apm install <bundle> --dry-run` and stops
when apm refuses, for example for an unknown target. When the install itself
fails, `lpm` restores the deleted files and `apm.lock.yaml`.

**Edited files.** `lpm` compares each file with its hash in `apm.lock.yaml`.
It keeps a file that you edited, and prints its name. To get the light-plan
version, delete the file and run `lpm apm install`.

**Uninstall.** Use `lpm apm uninstall`. `apm uninstall` cannot remove the files
of a bundle in apm 0.39.1. `lpm` removes the MCP server from `.mcp.json` and
`.cursor/mcp.json`. For another host, it prints the name of the target, and you
remove the server from the config of that host.

**Projects from lpm 0.1.13 and earlier.** These versions wrote the package to
`.lpm-apm/` and listed it in `apm.yml`. `lpm apm install` and
`lpm apm uninstall` first uninstall that package and delete its folder. They
also delete `apm_modules/` when it is empty. The line `apm_modules/` that apm
added to `.gitignore` stays. When someone already deleted `.lpm-apm/`, `lpm`
passes `--trust-lockfile` to `apm uninstall`. In a fresh clone, apm 0.39.1 keeps
the files in that case. `lpm` then deletes each file that matches its hash in
`apm.lock.yaml` and that no other package records. If the install of the new package fails
after this step, run `lpm apm install` again.

## 7. Design decisions

- **The package is rendered from `assets/`.** `assets/` stays the only copy of
  the agents and skills, as for the hcm bundle. `lpm apm` reads the bundle
  definitions in `assets/hcm/<name>.yml`: the name, the description, the
  context name and the `files` rules that select the assets. The place of each
  asset in the package is fixed by APM, so `src/cli/commands/apm/package.ts`
  sets it by the kind of the asset. A kind or a shipped file without an APM
  place stops the render with an error.
- **The package is installed as a bundle from a temporary folder.** apm has two
  forms for a local package. A path dependency is listed in `apm.yml`, and each
  later `apm install` reads the folder again. When the folder is gone, apm
  0.39.1 exits 1. A bundle from `apm pack` is copied once and is not listed in
  `apm.yml`, so `lpm` can delete the folder. The cost is that `apm install`
  does not create the files in a new clone, so the project commits them.
- **`lpm` edits `apm.lock.yaml` for its own files.** apm 0.39.1 skips a changed
  file when it installs a bundle again, keeps a retired file, and cannot
  uninstall. `src/cli/commands/apm/bundle-state.ts` deletes the files and their
  rows before an install and at an uninstall. `apm install --frozen` and
  `apm audit --ci` accept the result. `lpm` does not use
  `apm install --force`, because that option also overwrites files that the
  user wrote.
- **The name decides which files are light-plan's.** apm records the owner
  `local-bundle` for the files of every bundle. `lpm` removes a file only when
  its agent, skill or instruction has a name that light-plan ships, or the name
  `lpm` or a name that starts with `lpm-`. The file must also match its hash.
- **One package per role.** A project selects a role by the package that it
  installs. `lpm apm install` keeps one package, so `--type` switches the role.
  apm refuses an MCP server that a bundle with another name supplied, so `lpm`
  writes the new package name to the key `mcp_config_provenance` in
  `apm.lock.yaml` first.
- **The MCP server is a dependency of the package.** `apm pack` writes it to the
  `.mcp.json` of the bundle, and apm configures it for each target. A project
  that installs a published package gets the server of a direct dependency.
  apm holds back the server of a transitive dependency until the project
  declares it or passes `--trust-transitive-mcp`.
- **apm is a command.** `lpm apm` runs `apm` as a subprocess. It
  starts `apm` without a shell, because the pipx install of apm is an
  executable. It falls back to a shell on Windows only when the executable is
  not found.

## 8. Verification and sources

Verified with apm 0.39.1 on Windows on 2026-12-22, in test projects:

- A bundle installs agents, skills, instructions and the MCP server, and
  `apm.yml` does not list it.
- A path dependency with a deleted folder makes `apm install` exit 1.
- `apm uninstall` refuses the name of a bundle.
- `apm install --frozen` and `apm audit --ci` exit 0 after `lpm` removed its
  rows from `apm.lock.yaml`.
- Another path dependency and another bundle stay installed through an update
  and an uninstall of light-plan.

`test/apm.test.ts` checks the render on every run. Its last two cases install and
uninstall with apm, and they run only on a machine where `apm` is on the PATH.

Sources:

- https://github.com/microsoft/apm (README)
- https://microsoft.github.io/apm/producer/create-a-package/
- https://microsoft.github.io/apm/producer/write-primitives/
- https://microsoft.github.io/apm/reference/manifest-schema/
- https://microsoft.github.io/apm/reference/cli/install/
- https://microsoft.github.io/apm/reference/cli/pack/
- https://microsoft.github.io/apm/reference/lockfile-spec/
- https://microsoft.github.io/apm/consumer/install-mcp-servers/
- https://microsoft.github.io/apm/reference/cli/compile/
- https://microsoft.github.io/apm/reference/cli/uninstall/

Not verified: the targets other than `claude`, `copilot`, `codex`, `cursor` and
`gemini`, the install of a package from a git repository, and apm 1.0.0.
`lpm apm` does not offer `apm install --global`.

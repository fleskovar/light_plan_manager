# APM: installing the agent assets with Microsoft's Agent Package Manager

`lpm apm install` installs the light-plan agents, skills, instructions and MCP
server into a project with [apm](https://github.com/microsoft/apm), the Agent
Package Manager of Microsoft. The npm package `light-plan` ships the rendered
APM packages. `lpm apm install` runs `apm install` on the package in the folder
where `lpm` is installed, and copies no package into the project itself.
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
apm uninstall <path from apm.yml>          # remove light-plan, without lpm
```

Commit `apm.yml` and `apm.lock.yaml`. After you upgrade light-plan, run
`lpm apm install` again. A plain `apm install` also works while the path in
`apm.yml` stays the same.

The MCP server starts as `lpm mcp`. Each person who runs an agent needs `lpm`
on the PATH: `npm install -g light-plan`.

## 2. The commands

| Command | What it does |
| --- | --- |
| `lpm apm install` | Removes the package of an older lpm or of another role, then runs `apm install <path>` on the shipped package. |
| `lpm apm uninstall` | Runs `apm uninstall <path>` for each light-plan package that `apm.yml` lists. |
| `lpm apm build --dir <path>` | Renders every package into `<path>/<package>` and installs nothing. Use it to publish the packages. |

The options:

| Option | Values | Default | Effect |
| --- | --- | --- | --- |
| `--type` | `developer`, `pm`, `all` | `all` | Selects the package: `light-plan`, `light-plan-developer` or `light-plan-pm`. |
| `--target` | apm target names, comma-separated, for example `claude,copilot` | see below | The harnesses that receive the files. |
| `--project` | a path | the working directory | The project that receives the package. |
| `--dir` | a path | none | `build` only: the folder that receives the packages. `build` requires it, and `install` refuses it. |
| `--tools` | flag | off | Keeps the key `tools` of each agent. See section 5. |

`lpm apm install` installs for the targets of `--target` and for the targets that
the key `targets` in `apm.yml` lists. Without both, it uses the harnesses that
`apm targets` detects in the project. When no source names a target, the command
stops with an error and changes nothing.

After an install, `lpm` adds the installed targets to the key `targets` in
`apm.yml`. A plain `apm install` reads that key, so it deploys to the same
harnesses. The key applies to every apm package of the project. To drop a
harness, remove it from the key and run `lpm apm install`.

`lpm apm install` passes the exit code of `apm install` through.

## 3. What a package holds

`lpm apm` renders one package for each bundle in `assets/hcm/`. Today that is
the bundle `light-plan`. `npm run build` renders each package two times, with
`scripts/apm-packages.mjs`: into `dist/apm/any/` without the tools of the agents,
and into `dist/apm/claude/` with them. Section 5 describes the difference. A
package folder holds these files:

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

`lpm apm install` selects `dist/apm/claude/` when it keeps the key, and
`dist/apm/any/` when it does not. `lpm apm build` leaves the key out unless you
pass `--tools`.

## 6. What stays in the project

`lpm apm install` leaves the same files as each apm package from a path:

| File | In git | Contents |
| --- | --- | --- |
| `apm.yml` | yes | The path of the light-plan package, and the key `targets`. |
| `apm.lock.yaml` | yes | The path and the hash of each installed file. |
| `.claude/`, `.github/` and the folders of other targets | your choice | The agents, skills and instructions. |
| `.mcp.json` or the config file of another host | your choice | The MCP server `light-plan`. |
| `apm_modules/` | no, apm adds it to `.gitignore` | A copy of each installed package. |
| `.apm-local/` | no, it has its own `.gitignore` | The id that apm uses to prove which files it wrote. |

Do not delete `.apm-local/`. Without it, apm refuses to replace a file that
differs from the package. apm 1.0 also writes a marking to `.gitattributes`, and
removes it at the uninstall.

**The path in `apm.yml`.** apm reads the package from this path at each install:

| Where light-plan is installed | Path | Valid for |
| --- | --- | --- |
| `node_modules/` of the project (`npm install -D light-plan`) | `./node_modules/light-plan/dist/apm/...` | Each clone, after `npm install`. |
| Globally, under the home folder | `~/...` | Each machine with the same npm folder under the home folder. |
| Globally, elsewhere | An absolute path | Each machine with the same folder. |

When the path does not exist on a machine, `apm install` exits 1 there, also for
the other packages of the project. `lpm apm install` writes the correct path. A
team with different operating systems therefore needs the first row. When the
project has light-plan in its `node_modules/`, a global `lpm` uses that package. `lpm apm
install` refuses to run from the cache of `npx`, because npm can delete it.

**Updates.** `lpm apm install` first runs `apm install --dry-run` and stops when
apm refuses, for example for an unknown target. apm replaces changed files,
deletes retired files and keeps a file that you edited.

**Clones, copies and renamed projects.** apm records which files it wrote for one
folder on one machine. In a fresh clone with committed files, or in a project
that someone copied or renamed, apm refuses an installed file that differs from
the package. The file is from an older version, or the checkout changed its line
endings to CRLF. `lpm apm install` and `lpm apm uninstall` then move the installed
files aside and run apm one more time. The hash in `apm.lock.yaml` shows which
files someone edited, and `lpm` puts those files back. Plain `apm` stops instead
and prints the files to delete. A project that does not commit the installed
files does not have this problem in a fresh clone.

**Uninstall.** Run `apm uninstall <path>` with the path that `apm.yml` lists, or
`lpm apm uninstall`. Both remove the installed files, the MCP server and the
entry. apm does not need `lpm` for this, also when light-plan is no longer
installed on the machine. In a clone, a copy or a renamed project, plain `apm`
can ask for `--trust-lockfile` or for the deletion of the listed files. `lpm apm
uninstall` does that work. Do not run `apm uninstall light-plan`: apm reads
`light-plan` as the name of the MCP server and refuses.

**Projects from lpm 0.1.14.** This version installed a bundle, which apm cannot
uninstall. Run `lpm apm install` or `lpm apm uninstall` one time. `lpm` deletes
the bundle files that match their hash and removes the MCP server and the
lockfile rows. When apm then fails, `lpm` restores them. `lpm` keeps a file that
you edited.

**Projects from lpm 0.1.13 and earlier.** These versions wrote the package to
`.lpm-apm/` of the project. `lpm apm install` and `lpm apm uninstall` uninstall
that package and delete the folder, also when someone already deleted it.

To publish the packages, run `lpm apm build --dir <folder>`, commit the folder in
a git repository and tag it. A project then installs one package with
`apm install <owner>/<repo>/<package>#<tag>`. This repository does not publish
the packages.

## 7. Design decisions

- **The package is rendered from `assets/`.** `assets/` stays the only copy of
  the agents and skills, as for the hcm bundle. `lpm apm` reads the bundle
  definitions in `assets/hcm/<name>.yml`: the name, the description, the
  context name and the `files` rules that select the assets. The place of each
  asset in the package is fixed by APM, so `src/cli/commands/apm/package.ts`
  sets it by the kind of the asset. A kind or a shipped file without an APM
  place stops the render with an error.
- **apm reads the package where `lpm` is installed.** The packages ship in the
  npm package, so an upgrade of light-plan replaces them in place. `apm install`
  updates them and `apm uninstall` removes them, without `lpm`. The project holds
  no copy that `lpm` manages. The cost is a path in `apm.yml` that depends on the
  place of the npm install.
- **No bundle and no temporary folder.** lpm 0.1.14 installed a bundle from a
  temporary folder. apm cannot uninstall a bundle, and the maintainers closed
  the request (https://github.com/microsoft/apm/issues/3887) as not planned. A
  path dependency on a deleted folder makes `apm install` exit 1.
- **`lpm` edits installed files in two cases only.** It removes the bundle of
  lpm 0.1.14, and it moves the installed files aside when apm refuses them.
  `src/cli/commands/apm/bundle-state.ts` holds both. `lpm` does not use
  `apm install --force`, because that option also overwrites files that the user
  wrote.
- **One package per role.** A project selects a role by the package that it
  installs. `lpm apm install` keeps one package, so `--type` switches the role.
  It uninstalls the old package first, because apm stores a local package under
  its folder name and two versions of one package collide there.
- **The MCP server is a dependency of the package.** apm configures the server of
  a direct dependency for each target.
  apm holds back the server of a transitive dependency until the project
  declares it or passes `--trust-transitive-mcp`.
- **apm is a command.** `lpm apm` runs `apm` as a subprocess. It
  starts `apm` without a shell, because the pipx install of apm is an
  executable. It falls back to a shell on Windows only when the executable is
  not found.

## 8. Verification and sources

Verified with apm 0.39.1 and 1.0.1 on Windows on 2026-12-23, in test projects:

- `apm install <path>` installs the package, also from a path with spaces.
- After a change of the package folder, a plain `apm install` deploys the new
  files and deletes the retired ones.
- `apm uninstall <path>` removes the files and the MCP server, also after the
  package folder is deleted.

`test/apm.test.ts` checks the render on every run. The group
`lpm apm with apm` installs and uninstalls with apm, and it runs only on a machine where `apm` is on the PATH.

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

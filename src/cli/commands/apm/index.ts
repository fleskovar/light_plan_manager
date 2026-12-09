import type { SpawnSyncOptions, SpawnSyncReturns } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import YAML from 'yaml';
import { BoardError } from '../../../core/index.js';
import { bold, cyan, dim, green, out, yellow } from '../../ui.js';
import { loadBundles } from '../hcm/bundle.js';
import { lpmOnPath } from '../mcp/config.js';
import type { RenderedApmPackage } from './package.js';
import { allVariants, isRenderedPackage, renderApmPackage, renderApmPackages, variantFor } from './package.js';

/**
 * `lpm apm` hands light-plan's agents, skills and MCP server to Microsoft's
 * Agent Package Manager (`apm`), as an alternative to `lpm hcm`.
 *
 * `install` renders an APM package into the project and runs `apm install`
 * on it, so `apm.yml` records a path that every clone of the project can
 * resolve. `build` renders every package into a folder, for publishing in a
 * git repository. apm is only ever run as a command.
 *
 * @see docs/apm.md
 */

/** The folder of a project that `lpm apm install` renders the packages into. */
export const PROJECT_PACKAGE_DIR = '.lpm-apm';

export const help = `Install the light-plan agents, skills and MCP server with Microsoft's apm.

Usage
  lpm apm install [--type <role>] [--target <targets>] [--project <path>] [--dir <path>] [--tools]
  lpm apm uninstall [--project <path>]
  lpm apm build --dir <path> [--tools]

Subcommands
  install    Render the package into the project and run \`apm install\` on it.
             Run it again after upgrading light-plan.
  uninstall  Run \`apm uninstall\` for each light-plan package of the project,
             and delete the rendered package
  build      Render every package into a folder and install nothing. Use it
             to publish the packages in a git repository.

Options
      --type <role>       developer | pm | all   (default: all)
                          Each role is a package of its own: light-plan,
                          light-plan-developer, light-plan-pm. Installing one
                          replaces another that the project holds.
      --target <targets>  Passed to \`apm install --target\`, for example
                          claude or claude,copilot. Without it, apm reads the
                          key targets in apm.yml, then detects the harnesses.
      --project <path>    The project to install into (default: the working
                          directory)
      --dir <path>        Where the packages are rendered
                          (install default: <project>/${PROJECT_PACKAGE_DIR})
      --tools             Keep the tools list of each agent. Without it, the
                          list is kept only when every target is claude.
                          apm copies an agent's frontmatter to every harness,
                          and only Claude Code knows the tool names.

apm records the package in apm.yml as a path, for example
./${PROJECT_PACKAGE_DIR}/light-plan. Commit apm.yml, apm.lock.yaml and ${PROJECT_PACKAGE_DIR}/:
a teammate then runs \`apm install\` and needs no lpm for the agents and
skills. The MCP server is still started as \`lpm mcp\`, so agents need lpm on
their PATH.

apm writes AGENTS.md and CLAUDE.md only in \`apm compile\`. lpm does not run it.

Install apm: https://github.com/microsoft/apm`;

const isWindows = process.platform === 'win32';

/**
 * Run apm. Its installers put an executable on the PATH, which Node starts
 * without a shell. A Windows install that left a `.cmd` instead is started
 * through a shell, with each argument quoted.
 */
function apm(args: string[], options: SpawnSyncOptions = {}): SpawnSyncReturns<string> {
  const settings = { stdio: 'inherit', encoding: 'utf8', ...options } as const;
  const direct = spawnSync('apm', args, settings) as SpawnSyncReturns<string>;
  const missing = (direct.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
  if (!isWindows || !missing) return direct;
  const line = ['apm', ...args.map((arg) => `"${arg}"`)].join(' ');
  return spawnSync(line, { ...settings, shell: true }) as SpawnSyncReturns<string>;
}

function requireApm(): void {
  const probe = apm(['--version'], { stdio: 'pipe' });
  if (probe.error || probe.status !== 0) {
    throw new BoardError('apm is not installed', [
      'Install it with the instructions at https://github.com/microsoft/apm',
    ]);
  }
}

function forward(file: string): string {
  return file.split(path.sep).join('/');
}

function inside(parent: string, child: string): string | null {
  const relative = path.relative(parent, child);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : null;
}

/**
 * The path that apm records for a package. apm keeps the string as given, so
 * a path inside the project is relative and every clone can resolve it. A
 * path under the home folder starts with `~/`. Any other path is absolute.
 */
export function packageRef(project: string, dir: string, home: string = homedir()): string {
  const local = inside(project, dir);
  if (local) return `./${forward(local)}`;
  const own = inside(home, dir);
  if (own) return `~/${forward(own)}`;
  return forward(dir);
}

/** A light-plan package that the `apm.yml` of a project lists. */
export interface InstalledPackage {
  /** The entry as `apm.yml` stores it, which `apm uninstall` accepts. */
  ref: string;
  /** The package folder. */
  dir: string;
  /** The name in the package's own `apm.yml`. */
  name: string;
}

function localPath(entry: unknown): string | null {
  if (typeof entry === 'string') return /^(\.{1,2}\/|~\/|\/|[A-Za-z]:[\\/])/.test(entry) ? entry : null;
  if (entry && typeof entry === 'object' && typeof (entry as { path?: unknown }).path === 'string') {
    return (entry as { path: string }).path;
  }
  return null;
}

/** The packages that `lpm apm` rendered and that the project's `apm.yml` lists. */
export function installedPackages(project: string, home: string = homedir()): InstalledPackage[] {
  const manifest = path.join(project, 'apm.yml');
  if (!existsSync(manifest)) return [];
  let doc: { dependencies?: { apm?: unknown[] } } | null;
  try {
    doc = YAML.parse(readFileSync(manifest, 'utf8')) as typeof doc;
  } catch (error) {
    throw new BoardError(`${manifest} is not valid YAML`, [(error as Error).message]);
  }
  const found: InstalledPackage[] = [];
  for (const entry of doc?.dependencies?.apm ?? []) {
    const ref = localPath(entry);
    if (!ref) continue;
    const dir = ref.startsWith('~/') ? path.join(home, ref.slice(2)) : path.resolve(project, ref);
    if (!isRenderedPackage(dir)) continue;
    const own = YAML.parse(readFileSync(path.join(dir, 'apm.yml'), 'utf8')) as { name?: unknown } | null;
    if (typeof own?.name === 'string') found.push({ ref, dir, name: own.name });
  }
  return found;
}

/**
 * The targets that apm deploys to when no `--target` is given: the key
 * `targets` in the project's `apm.yml`, or the older key `target`. apm saves
 * the key at the first install with `--target`, so an upgrade without the
 * flag still sees the targets of the first install.
 */
export function projectTargets(project: string): string | undefined {
  const manifest = path.join(project, 'apm.yml');
  if (!existsSync(manifest)) return undefined;
  let doc: { targets?: unknown; target?: unknown } | null;
  try {
    doc = YAML.parse(readFileSync(manifest, 'utf8')) as typeof doc;
  } catch {
    return undefined;
  }
  const value = doc?.targets ?? doc?.target;
  if (Array.isArray(value)) return value.filter((entry) => typeof entry === 'string').join(',') || undefined;
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** Keep the tools of the agents only when every target is Claude Code. */
export function keepTools(target: string | undefined, forced: boolean): boolean {
  if (forced) return true;
  if (!target) return false;
  return target.split(',').every((name) => name.trim() === 'claude');
}

function report(rendered: RenderedApmPackage[]): void {
  for (const pkg of rendered) {
    out(`  ${green('+')} ${pkg.name} ${dim(`${pkg.version} · ${pkg.files} files`)}`);
    out(`    ${dim(pkg.dir)}`);
  }
}

/**
 * Run `apm uninstall` for one package. Delete the rendered folder only when it
 * is inside the project: a folder elsewhere can serve other projects too.
 */
function uninstallOne(project: string, pkg: InstalledPackage): number {
  const result = apm(['uninstall', pkg.ref], { cwd: project });
  if (result.error) throw new BoardError('Could not run apm', [result.error.message]);
  if (result.status !== 0) return result.status ?? 1;
  if (!inside(project, pkg.dir)) return 0;
  rmSync(pkg.dir, { recursive: true, force: true });
  const parent = path.dirname(pkg.dir);
  if (path.basename(parent) === PROJECT_PACKAGE_DIR && existsSync(parent) && !readdirSync(parent).length) {
    rmSync(parent, { recursive: true, force: true });
  }
  return 0;
}

interface InstallValues {
  type?: string;
  target?: string;
  project?: string;
  dir?: string;
  tools?: boolean;
}

function runInstall(values: InstallValues): number {
  requireApm();
  const project = path.resolve(values.project ?? process.cwd());
  if (!existsSync(project)) throw new BoardError(`${project} does not exist`);
  const root = path.resolve(values.dir ?? path.join(project, PROJECT_PACKAGE_DIR));
  const tools = keepTools(values.target ?? projectTargets(project), values.tools === true);

  for (const bundle of loadBundles()) {
    const variant = variantFor(bundle, values.type);
    const siblings = new Set(allVariants().filter((other) => other.bundle.name === bundle.name).map((v) => v.name));
    const replaced = installedPackages(project).filter(
      (other) => other.name !== variant.name && siblings.has(other.name),
    );

    const rendered = renderApmPackage(variant, path.join(root, variant.name), { tools });
    out(bold('Rendered'));
    report([rendered]);
    out();

    const ref = packageRef(project, rendered.dir);
    const args = ['install', ref, ...(values.target ? ['--target', values.target] : [])];
    out(dim(`apm ${args.join(' ')}`));
    const installed = apm(args, { cwd: project });
    if (installed.error) throw new BoardError('Could not run apm', [installed.error.message]);
    if (installed.status !== 0) return installed.status ?? 1;

    // One variant of a bundle at a time: --type switches, it does not add.
    // The new package is installed first, so a failure leaves the old one.
    // apm keeps a file that the remaining package also deploys.
    for (const other of replaced) {
      out(`${dim('Replacing')} ${other.name} ${dim(`(${other.ref})`)}`);
      const status = uninstallOne(project, other);
      if (status !== 0) return status;
    }
  }

  out();
  if (inside(project, root)) {
    out(bold('Next'));
    out(`  Commit ${cyan('apm.yml')}, ${cyan('apm.lock.yaml')} and ${cyan(`${forward(path.relative(project, root))}/`)}.`);
    out(dim('  A teammate runs `apm install`. After upgrading light-plan, run `lpm apm install` again.'));
  } else {
    out(`${yellow('warn')} apm.yml records a path outside the project.`);
    out(dim('  Other clones of the project resolve it only where the same folder exists.'));
  }
  if (!tools) {
    out(dim('  The agents have no tools list, so each agent gets the default tools of its harness.'));
  }
  if (!lpmOnPath()) {
    out();
    out(`${yellow('warn')} lpm is not on your PATH, so the light-plan MCP server will not start.`);
    out(dim('  Install it where your agents run: npm install -g light-plan'));
  }
  return 0;
}

function runUninstall(projectArg: string | undefined): number {
  requireApm();
  const project = path.resolve(projectArg ?? process.cwd());
  const names = new Set(allVariants().map((variant) => variant.name));
  const packages = installedPackages(project).filter((pkg) => names.has(pkg.name));
  if (!packages.length) {
    out(dim(`No light-plan package is listed in ${path.join(project, 'apm.yml')}.`));
    return 0;
  }
  for (const pkg of packages) {
    out(`${dim('Uninstalling')} ${pkg.name} ${dim(`(${pkg.ref})`)}`);
    const status = uninstallOne(project, pkg);
    if (status !== 0) return status;
  }
  return 0;
}

function runBuild(dir: string | undefined, tools: boolean): number {
  if (!dir) throw new BoardError('Pass --dir', ['`lpm apm build` writes the packages there.']);
  const rendered = renderApmPackages(path.resolve(dir), { tools });
  out(bold('Rendered'));
  report(rendered);
  out();
  out(dim('Publish the folder in a git repository, then in any project:'));
  out(dim('  apm install <owner>/<repo>/<package>#<tag>'));
  return 0;
}

export function run(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      type: { type: 'string' },
      target: { type: 'string', short: 't' },
      project: { type: 'string' },
      dir: { type: 'string' },
      tools: { type: 'boolean' },
    },
  });
  const [sub, ...extra] = positionals;
  if (extra.length) throw new BoardError(`Unexpected argument "${extra[0]}"`);

  switch (sub) {
    case 'install':
      return runInstall(values);
    case 'uninstall':
    case 'remove':
    case 'rm':
      return runUninstall(values.project);
    case 'build':
      return runBuild(values.dir, values.tools === true);
    default:
      throw new BoardError(sub ? `Unknown subcommand "${sub}"` : 'Name a subcommand', [
        'Expected one of: install, uninstall, build.',
        'Run `lpm apm --help` for usage.',
      ]);
  }
}

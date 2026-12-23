import type { SpawnSyncOptions, SpawnSyncReturns } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import YAML from 'yaml';
import { BoardError } from '../../../core/index.js';
import { bold, cyan, dim, green, out, yellow } from '../../ui.js';
import { loadBundles } from '../hcm/bundle.js';
import { lpmOnPath } from '../mcp/config.js';
import {
  adoptServer,
  bundleTargets,
  dependencyFiles,
  hasBundle,
  removeBundleFiles,
  removeBundleServer,
  removeLeftovers,
  removeLocalState,
} from './bundle-state.js';
import type { ApmVariant, RenderedApmPackage } from './package.js';
import { allVariants, isRenderedPackage, renderApmPackage, renderApmPackages, variantFor } from './package.js';

/**
 * `lpm apm` hands light-plan's agents, skills and MCP server to Microsoft's
 * Agent Package Manager (`apm`), as an alternative to `lpm hcm`.
 *
 * `install` renders an APM package into a temporary folder, packs it with
 * `apm pack`, installs the packed bundle with `apm install`, and deletes the
 * folder. apm records a bundle in `apm.lock.yaml` and not in `apm.yml`, so no
 * later apm command looks for the deleted folder. `build` renders every
 * package into a folder, for publishing in a git repository. apm is only ever
 * run as a command.
 *
 * @see docs/apm.md
 */

/**
 * The folder that `lpm apm install` rendered into up to version 0.1.13. An
 * install or an uninstall removes it.
 */
const PROJECT_PACKAGE_DIR = '.lpm-apm';

export const help = `Install the light-plan agents, skills and MCP server with Microsoft's apm.

Usage
  lpm apm install [--type <role>] [--target <targets>] [--project <path>] [--tools]
  lpm apm uninstall [--project <path>]
  lpm apm build --dir <path> [--tools]

Subcommands
  install    Render the package in a temporary folder, install it with apm,
             and delete the folder. Run it again after upgrading light-plan.
  uninstall  Remove the files and the MCP server that install added
  build      Render every package into a folder and install nothing. Use it
             to publish the packages in a git repository.

Options
      --type <role>       developer | pm | all   (default: all)
                          Each role is a package of its own: light-plan,
                          light-plan-developer, light-plan-pm. Installing one
                          replaces another that the project holds.
      --target <targets>  The harnesses, for example claude or claude,copilot.
                          Without it, lpm uses the targets of the last install,
                          then the key targets in apm.yml, then the
                          harnesses that \`apm targets\` detects.
      --project <path>    The project to install into (default: the working
                          directory)
      --dir <path>        build only: where the packages are rendered
      --tools             Keep the tools list of each agent. Without it, the
                          list is kept only when every target is claude.
                          apm copies an agent's frontmatter to every harness,
                          and only Claude Code knows the tool names.

Commit apm.yml, apm.lock.yaml and the installed files, for example .claude/ and
.mcp.json. A plain \`apm install\` does not create the installed files in another
clone. The MCP server is started as \`lpm mcp\`, so agents need lpm on their
PATH.

An install or an uninstall keeps each installed file that you edited, and
prints its name.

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

/** A package that lpm 0.1.13 or earlier rendered and that `apm.yml` lists. */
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
    // A folder that someone deleted leaves only its name.
    const lost = allVariants().find(({ name }) => ref === `./${PROJECT_PACKAGE_DIR}/${name}`);
    if (lost && !existsSync(dir)) {
      found.push({ ref, dir, name: lost.name });
      continue;
    }
    if (!isRenderedPackage(dir)) continue;
    const own = YAML.parse(readFileSync(path.join(dir, 'apm.yml'), 'utf8')) as { name?: unknown } | null;
    if (typeof own?.name === 'string') found.push({ ref, dir, name: own.name });
  }
  return found;
}

/**
 * The targets that a project declares: the key `targets` in its `apm.yml`, or
 * the older key `target`.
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

/** Uninstall a package whose folder someone deleted. */
function uninstallWithoutSource(project: string, pkg: InstalledPackage): number {
  const files = dependencyFiles(project, pkg.ref);
  // apm warns about each file that it keeps, and lpm deletes those files next.
  const result = apm(['uninstall', pkg.ref, '--trust-lockfile'], { cwd: project, stdio: 'pipe' });
  if (result.error) throw new BoardError('Could not run apm', [result.error.message]);
  if (result.status !== 0) {
    process.stderr.write(`${result.stdout}${result.stderr}`);
    return result.status ?? 1;
  }
  reportEdited(removeLeftovers(project, files));
  return 0;
}

/**
 * Run `apm uninstall` for one package. Delete the rendered folder only when it
 * is inside the project: a folder elsewhere can serve other projects too.
 */
function uninstallOne(project: string, pkg: InstalledPackage): number {
  if (!existsSync(pkg.dir)) return uninstallWithoutSource(project, pkg);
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

/** Uninstall each package that lpm 0.1.13 or earlier installed from a path. */
function uninstallOld(project: string): { count: number; status: number } {
  const names = new Set(allVariants().map((variant) => variant.name));
  const packages = installedPackages(project).filter((pkg) => names.has(pkg.name));
  for (const pkg of packages) {
    out(`${dim('Uninstalling')} ${pkg.name} ${dim(`(${pkg.ref})`)}`);
    const status = uninstallOne(project, pkg);
    if (status !== 0) return { count: packages.length, status };
  }
  const modules = path.join(project, 'apm_modules');
  if (packages.length && existsSync(modules)) {
    const local = path.join(modules, '_local');
    for (const dir of [local, modules]) {
      if (existsSync(dir) && !readdirSync(dir).length) rmdirSync(dir);
    }
  }
  return { count: packages.length, status: 0 };
}

/**
 * Write the targets to `apm.yml` when the project declares none. A path
 * dependency makes apm do this and a bundle does not. Without the key, a plain
 * `apm install` stops in a project where it detects two harnesses.
 */
export function declareTargets(project: string, target: string): void {
  const manifest = path.join(project, 'apm.yml');
  if (!existsSync(manifest)) return;
  const doc = YAML.parseDocument(readFileSync(manifest, 'utf8'));
  if (doc.errors.length || !YAML.isMap(doc.contents) || doc.has('targets') || doc.has('target')) return;
  doc.set('targets', target.split(',').map((name) => name.trim()).filter(Boolean));
  writeFileSync(manifest, doc.toString({ lineWidth: 0 }));
}

/** The harnesses that `apm targets` detects in a project. */
function detectedTargets(project: string): string | undefined {
  const result = apm(['targets', '--json'], { cwd: project, stdio: 'pipe' });
  if (result.error || result.status !== 0) return undefined;
  try {
    const rows = JSON.parse(result.stdout) as { target: string; status: string }[];
    return rows.filter((row) => row.status === 'active').map((row) => row.target).join(',') || undefined;
  } catch {
    return undefined;
  }
}

/** Render one package in `work` and pack it. Returns the bundle folder. */
function packBundle(variant: ApmVariant, work: string, tools: boolean): { rendered: RenderedApmPackage; bundle: string } {
  const rendered = renderApmPackage(variant, path.join(work, variant.name), { tools });
  const output = path.join(work, 'bundles', variant.name);
  const packed = apm(['pack', '--output', output], { cwd: rendered.dir, stdio: 'pipe' });
  const [folder] = existsSync(output) ? readdirSync(output) : [];
  if (packed.error || packed.status !== 0 || !folder) {
    const log = `${packed.stdout ?? ''}${packed.stderr ?? ''}`.trim();
    throw new BoardError('`apm pack` failed', [packed.error?.message ?? log]);
  }
  return { rendered, bundle: path.join(output, folder) };
}

interface InstallValues {
  type?: string;
  target?: string;
  project?: string;
  dir?: string;
  tools?: boolean;
}

function runInstall(values: InstallValues): number {
  if (values.dir) {
    throw new BoardError('`lpm apm install` has no option --dir', [
      'It renders the package in a temporary folder and deletes that folder.',
      'To keep a package, run `lpm apm build --dir <path>`, then `apm install <path>/light-plan`.',
    ]);
  }
  requireApm();
  const project = path.resolve(values.project ?? process.cwd());
  if (!existsSync(project)) throw new BoardError(`${project} does not exist`);

  const target = values.target ?? bundleTargets(project) ?? projectTargets(project) ?? detectedTargets(project);
  if (!target) {
    throw new BoardError('No target harness', [
      'Pass --target, for example `lpm apm install --target claude`.',
      '`apm targets` lists the harnesses that apm knows.',
    ]);
  }
  const tools = keepTools(target, values.tools === true);
  const variants = loadBundles().map((bundle) => variantFor(bundle, values.type));

  const work = mkdtempSync(path.join(tmpdir(), 'lpm-apm-'));
  let edited: string[] = [];
  try {
    // Pack and check first: a failure here leaves the project as it was.
    const bundles = variants.map((variant) => packBundle(variant, work, tools));
    for (const { bundle } of bundles) {
      const check = apm(['install', bundle, '--target', target, '--dry-run'], { cwd: project, stdio: 'pipe' });
      if (check.error) throw new BoardError('Could not run apm', [check.error.message]);
      if (check.status !== 0) {
        process.stderr.write(`${check.stdout}${check.stderr}`);
        return check.status ?? 1;
      }
    }

    const old = uninstallOld(project);
    if (old.status !== 0) return old.status;

    const previous = removeBundleFiles(project, { forget: false });
    edited = previous.edited;
    let installed = false;
    try {
      for (const { rendered, bundle } of bundles) {
        out(`${bold('Installing')} ${rendered.name} ${dim(`${rendered.version} · ${rendered.files} files · ${target}`)}`);
        adoptServer(project, rendered.name);
        // No --force: it overwrites files that lpm did not write.
        const result = apm(['install', bundle, '--target', target], { cwd: project });
        if (result.error) throw new BoardError('Could not run apm', [result.error.message]);
        if (result.status !== 0) return result.status ?? 1;
      }
      installed = true;
    } finally {
      if (!installed) previous.restore();
    }
    declareTargets(project, target);
    removeLocalState(project);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  out();
  reportEdited(edited);
  out(bold('Next'));
  out(`  Commit ${cyan('apm.yml')}, ${cyan('apm.lock.yaml')} and the installed files.`);
  out(dim('  After upgrading light-plan, run `lpm apm install` again.'));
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

function reportEdited(files: string[]): void {
  if (!files.length) return;
  out(`${yellow('warn')} These files changed after the last install, so lpm kept them:`);
  for (const file of files) out(`  ${file}`);
  out(dim('  To get the light-plan version of a file, delete the file and run `lpm apm install`.'));
  out();
}

function runUninstall(projectArg: string | undefined): number {
  requireApm();
  const project = path.resolve(projectArg ?? process.cwd());
  const old = uninstallOld(project);
  if (old.status !== 0) return old.status;

  if (hasBundle(project)) {
    const { removed, edited } = removeBundleFiles(project, { forget: true });
    const manual = removeBundleServer(project);
    out(`${green('Removed')} ${removed.length} light-plan files`);
    if (edited.length) {
      out(`${yellow('warn')} These files changed after the install, so lpm kept them:`);
      for (const file of edited) out(`  ${file}`);
    }
    if (manual.length) {
      out(`${yellow('warn')} Remove the MCP server light-plan from the config of: ${manual.join(', ')}`);
    }
  } else if (!old.count) {
    out(dim(`No light-plan package is installed in ${project}.`));
    return 0;
  }
  removeLocalState(project);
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

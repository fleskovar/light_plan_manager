import type { SpawnSyncOptions, SpawnSyncReturns } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import YAML from 'yaml';
import { BoardError } from '../../../core/index.js';
import { bold, cyan, dim, green, out, yellow } from '../../ui.js';
import { isNpxCache, lpmOnPath } from '../mcp/config.js';
import type { Saved } from './bundle-state.js';
import {
  bundleTargets,
  hasBundle,
  putBack,
  removeBundle,
  takeFiles,
} from './bundle-state.js';
import { loadDefinitions } from './definition.js';
import type { RenderedApmPackage } from './package.js';
import { allVariants, isRenderedPackage, renderApmPackages, shippedPackagesDir, variantFor } from './package.js';

/**
 * `lpm apm` hands light-plan's agents, skills and MCP server to Microsoft's
 * Agent Package Manager (`apm`), as an alternative to `lpm agent`.
 *
 * The npm package ships the rendered APM packages in `dist/apm/`. `install`
 * runs `apm install` on one of them, where lpm is installed, and copies
 * nothing into the project itself. apm records the path in `apm.yml`, so a
 * plain `apm install` updates light-plan and `apm uninstall` removes it.
 * `build` renders every package into a folder, for publishing in a git
 * repository. apm is only ever run as a command.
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
  install    Run \`apm install\` on the package that ships with lpm. Run it again,
             or run \`apm install\`, after upgrading light-plan.
  uninstall  Run \`apm uninstall\` for each light-plan package of the project
  build      Render every package into a folder and install nothing. Use it
             to publish the packages in a git repository.

Options
      --type <role>       developer | pm | all   (default: all)
                          Each role is a package of its own: light-plan,
                          light-plan-developer, light-plan-pm. Installing one
                          replaces another that the project holds.
      --target <targets>  The harnesses, for example claude or claude,copilot.
                          lpm adds them to the key targets in apm.yml, and
                          installs for every target of that key. Without the
                          key, it uses what \`apm targets\` detects.
      --project <path>    The project to install into (default: the working
                          directory)
      --dir <path>        build only: where the packages are rendered
      --tools             Keep the tools list of each agent. Without it, the
                          list is kept only when every target is claude.
                          apm copies an agent's frontmatter to every harness,
                          and only Claude Code knows the tool names.

apm records the package in apm.yml as a path: relative for a light-plan in the
node_modules of the project, and else the folder of the global install. The
MCP server is started as \`lpm mcp\`, so agents need lpm on their PATH.

You can stop using lpm at any time: \`apm uninstall <path>\`, with the path that
apm.yml lists, removes everything that this command installed.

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
 * The path that apm records for a package. apm keeps the string as given. A
 * path inside the project is relative, so every clone can resolve it. A path
 * under the home folder starts with `~/`. Any other path is absolute.
 */
export function packageRef(project: string, dir: string, home: string = homedir()): string {
  const local = inside(project, dir);
  if (local) return `./${forward(local)}`;
  const own = inside(home, dir);
  if (own) return `~/${forward(own)}`;
  return forward(dir);
}

/** A light-plan package that `apm.yml` lists. */
export interface InstalledPackage {
  /** The entry as `apm.yml` stores it, which `apm uninstall` accepts. */
  ref: string;
  /** The package folder. */
  dir: string;
  /** The name in the package's own `apm.yml`. */
  name: string;
}

/** The path of a package that lpm rendered into a project, or that it ships. */
const LOST_PACKAGE = /(?:^\.\/\.lpm-apm|\/dist\/apm\/(?:any|claude))\/([^/]+)$/;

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
    // The folder is gone when someone deleted it, or removed or moved lpm.
    if (!existsSync(dir)) {
      const lost = LOST_PACKAGE.exec(ref)?.[1];
      if (lost && allVariants().some(({ name }) => name === lost)) found.push({ ref, dir, name: lost });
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

/**
 * Run apm on one light-plan package. In a fresh clone, and in a project that
 * someone copied or renamed, apm refuses the installed files. lpm then takes
 * the files out of the project and runs apm one more time. The edited files go
 * to `edited`, and the caller puts them back at the end.
 */
function runApm(project: string, ref: string, args: string[], edited: Saved): number {
  const print = (result: SpawnSyncReturns<string>): void => {
    process.stdout.write(result.stdout ?? '');
    process.stderr.write(result.stderr ?? '');
  };
  const run = (): SpawnSyncReturns<string> => {
    const result = apm(args, { cwd: project, stdio: 'pipe' });
    if (result.error) throw new BoardError('Could not run apm', [result.error.message]);
    return result;
  };

  out(dim(`apm ${args.join(' ')}`));
  // Without the package folder, apm can exit 0 and leave the files behind.
  const trusting = args.includes('--trust-lockfile');
  const first = trusting ? undefined : run();
  if (first?.status === 0) {
    print(first);
    return 0;
  }

  const taken = takeFiles(project, ref);
  if (first && !taken.clean.size && !taken.edited.size) {
    print(first);
    return first.status ?? 1;
  }
  let done = false;
  try {
    const second = run();
    print(second);
    done = second.status === 0;
    if (!done) return second.status ?? 1;
    for (const [file, contents] of taken.edited) edited.set(file, contents);
    return 0;
  } finally {
    if (!done) {
      putBack(taken.clean);
      putBack(taken.edited);
    }
  }
}

/**
 * Run `apm uninstall` for one package. lpm 0.1.13 and earlier rendered the
 * package into `.lpm-apm/` of the project, and only that folder is deleted. Any
 * other folder belongs to an installed light-plan.
 */
function uninstallOne(project: string, pkg: InstalledPackage, edited: Saved): number {
  const present = existsSync(pkg.dir);
  const args = ['uninstall', pkg.ref, ...(present ? [] : ['--trust-lockfile'])];
  const status = runApm(project, pkg.ref, args, edited);
  if (status !== 0 || !present) return status;
  const parent = path.dirname(pkg.dir);
  if (path.relative(path.join(project, PROJECT_PACKAGE_DIR), parent) !== '') return 0;
  rmSync(pkg.dir, { recursive: true, force: true });
  if (!readdirSync(parent).length) rmSync(parent, { recursive: true, force: true });
  return 0;
}

/**
 * Add the targets to the key `targets` in `apm.yml`. A plain `apm install`
 * reads the key, so it then deploys to the same harnesses. Returns the targets
 * that were missing. A manifest with the older key `target` stays as it is.
 */
export function declareTargets(project: string, target: string): string[] {
  const manifest = path.join(project, 'apm.yml');
  if (!existsSync(manifest)) return [];
  const doc = YAML.parseDocument(readFileSync(manifest, 'utf8'));
  if (doc.errors.length || !YAML.isMap(doc.contents) || doc.has('target')) return [];
  const names = target.split(',').map((name) => name.trim()).filter(Boolean);
  const listed = doc.get('targets');
  let added = names;
  if (YAML.isSeq(listed)) {
    const known = listed.toJSON() as unknown[];
    added = names.filter((name) => !known.includes(name));
    for (const name of added) listed.add(name);
  } else if (listed === undefined || listed === null) {
    doc.set('targets', names);
  } else {
    return [];
  }
  if (added.length) writeFileSync(manifest, doc.toString({ lineWidth: 0 }));
  return added;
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
      'It installs the package from the folder where lpm is installed.',
      'To install from another folder, run `lpm apm build --dir <path>`, then `apm install <path>/light-plan`.',
    ]);
  }
  requireApm();
  const project = path.resolve(values.project ?? process.cwd());
  if (!existsSync(project)) throw new BoardError(`${project} does not exist`);

  // The union, because a plain `apm install` deploys to every declared target.
  const named = [values.target ?? bundleTargets(project), projectTargets(project)].filter(Boolean).join(',');
  const target = [...new Set(named.split(',').map((name) => name.trim()).filter(Boolean))].join(',') || detectedTargets(project);
  if (!target) {
    throw new BoardError('No target harness', [
      'Pass --target, for example `lpm apm install --target claude`.',
      '`apm targets` lists the harnesses that apm knows.',
    ]);
  }
  const tools = keepTools(target, values.tools === true);
  const edited: Saved = new Map();
  let shared = true;
  try {
    for (const definition of loadDefinitions()) {
      const { name } = variantFor(definition, values.type);
      const dir = packageDir(project, name, tools);
      shared &&= inside(project, dir) !== null;
      const siblings = new Set(allVariants().filter((other) => other.definition.name === definition.name).map((v) => v.name));
      const status = installPackage(project, dir, target, siblings, edited);
      if (status !== 0) return status;
    }
  } finally {
    putBack(edited);
  }

  const added = declareTargets(project, target);
  out();
  reportEdited(project, [...edited.keys()]);
  if (added.length) out(dim(`  Added to the key targets in apm.yml: ${added.join(', ')}`));
  out(bold('Next'));
  out(`  Commit ${cyan('apm.yml')} and ${cyan('apm.lock.yaml')}.`);
  out(dim('  After upgrading light-plan, run `lpm apm install` again.'));
  if (!shared) {
    out(dim('  apm.yml records the folder of your global light-plan. Another machine can have another folder.'));
    out(dim('  `lpm apm install` corrects the path there. `npm install -D light-plan` gives one path for all.'));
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

/**
 * The folder of a shipped package. A light-plan in the `node_modules` of the
 * project wins over the running lpm, because its path is the same in each
 * clone. A global lpm must not replace that path in `apm.yml`.
 */
export function packageDir(project: string, name: string, tools: boolean): string {
  const local = path.join(project, 'node_modules', 'light-plan', 'dist', 'apm', tools ? 'claude' : 'any', name);
  if (isRenderedPackage(local)) return local;
  const dir = path.join(shippedPackagesDir(tools), name);
  if (isNpxCache(dir)) {
    throw new BoardError('lpm runs from the cache of npx, which npm can delete', [
      'apm.yml records the folder of the package, so light-plan must stay installed.',
      'Run `npm install -g light-plan`, or `npm install -D light-plan` in the project.',
    ]);
  }
  if (!isRenderedPackage(dir)) {
    throw new BoardError(`${dir} does not exist`, ['In a clone of light-plan, run `npm run build`.']);
  }
  return dir;
}

/** Install one shipped package, in place of any other light-plan package. */
function installPackage(project: string, dir: string, target: string, siblings: Set<string>, edited: Saved): number {
  const listed = installedPackages(project).filter((pkg) => siblings.has(pkg.name));
  const current = listed.find((pkg) => path.relative(pkg.dir, dir) === '');
  const ref = current?.ref ?? packageRef(project, dir);
  // No --force: it overwrites files that apm did not write.
  const args = ['install', ref, '--target', target];

  // Check first: a target that apm refuses must not cost the old install.
  const check = apm([...args, '--dry-run'], { cwd: project, stdio: 'pipe' });
  if (check.error) throw new BoardError('Could not run apm', [check.error.message]);
  if (check.status !== 0) {
    process.stderr.write(`${check.stdout}${check.stderr}`);
    return check.status ?? 1;
  }

  // Before the install, because apm keys a local package by its folder name.
  for (const pkg of listed) {
    if (pkg === current) continue;
    const status = uninstallOne(project, pkg, edited);
    if (status !== 0) return status;
  }

  const bundle = hasBundle(project) ? removeBundle(project) : undefined;
  for (const file of bundle?.edited ?? []) {
    const full = path.join(project, file);
    edited.set(full, readFileSync(full));
    rmSync(full);
  }
  let installed = false;
  try {
    const status = runApm(project, ref, args, edited);
    installed = status === 0;
    return status;
  } finally {
    if (!installed) bundle?.restore();
  }
}

function reportEdited(project: string, files: string[]): void {
  if (!files.length) return;
  out(`${yellow('warn')} These files were edited after the install, so lpm kept them:`);
  for (const file of files) out(`  ${forward(path.relative(project, file))}`);
}

function runUninstall(projectArg: string | undefined): number {
  requireApm();
  const project = path.resolve(projectArg ?? process.cwd());
  const names = new Set(allVariants().map((variant) => variant.name));
  const packages = installedPackages(project).filter((pkg) => names.has(pkg.name));
  const kept: Saved = new Map();
  try {
    for (const pkg of packages) {
      const status = uninstallOne(project, pkg, kept);
      if (status !== 0) return status;
    }
  } finally {
    putBack(kept);
  }
  reportEdited(project, [...kept.keys()]);

  if (hasBundle(project)) {
    const { removed, edited, manual } = removeBundle(project);
    out(`${green('Removed')} ${removed.length} light-plan files`);
    reportEdited(project, edited.map((file) => path.join(project, file)));
    if (manual.length) {
      out(`${yellow('warn')} Remove the MCP server light-plan from the config of: ${manual.join(', ')}`);
    }
  } else if (!packages.length) {
    out(dim(`No light-plan package is installed in ${project}.`));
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

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { BoardError } from '../../../core/index.js';
import type { AssetFile, Role } from '../agent/assets.js';
import { ROLES, assetsDir, loadAssetFiles } from '../agent/assets.js';
import { installFile, pointerBlock } from '../agent/install.js';
import type { Placement } from '../agent/mapping.js';
import { placementsFor } from '../agent/mapping.js';
import type { Bundle } from '../hcm/bundle.js';
import { bundlesDir, filesUnder, loadBundles, packageInfo } from '../hcm/bundle.js';

/**
 * APM packages, rendered from the same bundle definitions as the hcm bundles.
 *
 * Microsoft's Agent Package Manager (`apm`) installs a package from a folder
 * that holds an `apm.yml` manifest and a `.apm/` tree of primitives. This file
 * writes that folder from `assets/`, so `assets/` stays the only copy of the
 * agents and skills.
 *
 * Each `assets/hcm/<name>.yml` decides which assets a bundle carries: its
 * `files` rules select them, and its roles become the variants below. The
 * place of each asset in the package is fixed by APM, not chosen, so it is
 * set here by the kind of the asset. A kind with no APM place is refused, so
 * a new rule in the hcm mapping cannot vanish from the APM package unnoticed.
 *
 * hcm installs one bundle with a `--flavor`. APM has no flavors, so each
 * bundle renders as one package with every role, plus one package per role.
 *
 * @see docs/apm.md
 */

/** The first line of every rendered `apm.yml`: the mark that a folder is ours to replace. */
export const APM_HEADER = '# Rendered by `lpm apm` from the light-plan package. Do not edit:';

/** One package of a bundle: every role, or one role. */
export interface ApmVariant {
  bundle: Bundle;
  /** The package name, written to `apm.yml`: `light-plan` or `light-plan-<role>`. */
  name: string;
  roles: Role[];
}

export interface ApmRenderOptions {
  /**
   * Keep the `tools` list of each agent. APM copies the frontmatter of an
   * agent to every target unchanged. Claude Code reads the Claude tool names
   * of the assets, and other hosts do not know them. See docs/apm.md.
   */
  tools: boolean;
}

export interface RenderedApmPackage {
  name: string;
  version: string;
  dir: string;
  files: number;
}

/** The variants of one bundle: the whole bundle first, then one per role. */
export function variantsOf(bundle: Bundle): ApmVariant[] {
  return [
    { bundle, name: bundle.name, roles: [...ROLES] },
    ...ROLES.map((role) => ({ bundle, name: `${bundle.name}-${role}`, roles: [role] })),
  ];
}

/** Every variant of every bundle this package ships. */
export function allVariants(): ApmVariant[] {
  return loadBundles().flatMap(variantsOf);
}

/** The variant that `--type` names: a role, or `all` for the whole bundle. */
export function variantFor(bundle: Bundle, type: string | undefined): ApmVariant {
  const variants = variantsOf(bundle);
  if (!type || type === 'all') return variants[0]!;
  const found = variants.find((variant) => variant.roles.length === 1 && variant.roles[0] === type);
  if (!found) {
    throw new BoardError(`Unknown --type "${type}"`, [`Expected one of: ${ROLES.join(', ')}, all.`]);
  }
  return found;
}

/** Where APM expects each kind of asset, inside the package folder. */
function apmPlace(asset: AssetFile, root: string): string {
  switch (asset.kind) {
    case 'agents':
      return path.join(root, '.apm', 'agents', `${asset.name}.agent.md`);
    case 'skills':
      return path.join(root, '.apm', 'skills', asset.name, 'SKILL.md');
    default:
      throw new BoardError(`assets/${asset.relativePath} has no place in an APM package`, [
        `APM packages hold agents and skills. Add a place for "${asset.kind}" in src/cli/commands/apm/package.ts.`,
      ]);
  }
}

/** The frontmatter that the package gives an asset. */
function apmFrontmatter(asset: AssetFile, options: ApmRenderOptions): Record<string, unknown> {
  const front: Record<string, unknown> = { name: asset.name };
  if (asset.front?.description) front.description = asset.front.description;
  if (options.tools && asset.kind === 'agents' && asset.front?.tools?.length) front.tools = asset.front.tools;
  return front;
}

/** The assets a variant carries, selected by the `files` rules of its bundle. */
function assetsOf(variant: ApmVariant, root: string, assets: AssetFile[]): AssetFile[] {
  const placing = {
    harness: { name: `apm/${variant.name}`, files: variant.bundle.files },
    scope: 'project' as const,
    vars: { project: root, home: homedir(), root },
  };
  const { placements, empty } = placementsFor(placing, assets, variant.roles);
  if (empty.length && variant.roles.length === ROLES.length) {
    throw new BoardError(`assets/hcm/${variant.bundle.name}.yml has a rule that matches nothing`, [
      ...empty.map((rule) => `from: ${rule.from.join(', ')}`),
    ]);
  }
  // A file that two rules select arrives once.
  return [...new Map(placements.map((placement) => [placement.asset.relativePath, placement.asset])).values()];
}

/** The first heading of a markdown text, for the description of an instruction. */
function firstHeading(text: string, fallback: string): string {
  const match = /^#{1,6}\s+(.+)$/m.exec(text);
  return match ? match[1]!.trim() : fallback;
}

/** An instruction file that applies to every file of the project. */
function instruction(description: string, body: string): string {
  const front = YAML.stringify({ description, applyTo: '**' }, { lineWidth: 0 });
  return `---\n${front}---\n\n${body.endsWith('\n') ? body : `${body}\n`}`;
}

interface ShippedServer {
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

/** The self-defined MCP server that `mcp/<name>.json` of a bundle describes. */
function mcpDependency(name: string, file: string): Record<string, unknown> {
  let server: ShippedServer;
  try {
    server = JSON.parse(readFileSync(file, 'utf8')) as ShippedServer;
  } catch (error) {
    throw new BoardError(`${file} is not valid JSON`, [(error as Error).message]);
  }
  if (typeof server.command !== 'string' || /\s/.test(server.command)) {
    throw new BoardError(`${file} needs a "command" without spaces`, [
      'APM starts the command as one binary. Put the arguments in "args".',
    ]);
  }
  return {
    name,
    registry: false,
    transport: 'stdio',
    command: server.command,
    ...(server.args?.length ? { args: server.args } : {}),
    ...(server.env && Object.keys(server.env).length ? { env: server.env } : {}),
  };
}

/**
 * The folder of the packages that this copy of light-plan ships. The build
 * renders them, once with the tools of the agents and once without.
 */
export function shippedPackagesDir(tools?: boolean): string {
  const root = path.resolve(assetsDir(), '..', 'dist', 'apm');
  return tools === undefined ? root : path.join(root, tools ? 'claude' : 'any');
}

/** Is `dir` a package that an earlier render wrote? */
export function isRenderedPackage(dir: string): boolean {
  const manifest = path.join(dir, 'apm.yml');
  return existsSync(manifest) && readFileSync(manifest, 'utf8').startsWith(APM_HEADER);
}

/**
 * Write one variant into `dir`, which becomes the package folder. An earlier
 * render there is replaced, so a file deleted from `assets/` leaves the
 * package too. A folder that holds something else is refused, not emptied.
 */
export function renderApmPackage(
  variant: ApmVariant,
  dir: string,
  options: ApmRenderOptions,
  assets: AssetFile[] = loadAssetFiles(),
): RenderedApmPackage {
  if (existsSync(dir) && readdirSync(dir).length && !isRenderedPackage(dir)) {
    throw new BoardError(`${dir} is not empty and holds no package that lpm rendered`, [
      'Pass --dir with a folder that light-plan may write its APM packages into.',
    ]);
  }

  const own = path.join(bundlesDir(), variant.bundle.name);
  const shipped = filesUnder(own);
  const contexts = shipped.filter((file) => /^context\/[^/]+\.md$/.test(file));
  const servers = shipped.filter((file) => /^mcp\/[^/]+\.json$/.test(file));
  const other = shipped.filter((file) => !contexts.includes(file) && !servers.includes(file));
  if (other.length) {
    throw new BoardError(`assets/hcm/${variant.bundle.name}/ ships a file with no place in an APM package`, [
      ...other.map((file) => `${file}: APM packages take context/*.md and mcp/*.json`),
    ]);
  }

  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  let files = 0;

  const carried = assetsOf(variant, dir, assets);
  for (const asset of carried) {
    const placement: Placement = { asset, file: apmPlace(asset, dir), frontmatter: apmFrontmatter(asset, options) };
    installFile(placement, { force: true, dryRun: false });
    files += 1;
  }

  const instructions = path.join(dir, '.apm', 'instructions');
  if (variant.bundle.context) {
    mkdirSync(instructions, { recursive: true });
    const block = pointerBlock(carried);
    writeFileSync(
      path.join(instructions, `${variant.bundle.context}.instructions.md`),
      instruction(firstHeading(block, 'light-plan'), block),
    );
    files += 1;
  }
  for (const file of contexts) {
    mkdirSync(instructions, { recursive: true });
    const body = readFileSync(path.join(own, file), 'utf8');
    const name = path.posix.basename(file, '.md');
    writeFileSync(path.join(instructions, `${name}.instructions.md`), instruction(firstHeading(body, name), body));
    files += 1;
  }

  const pkg = packageInfo();
  const manifest = {
    name: variant.name,
    version: pkg.version,
    description: variant.bundle.description,
    ...(pkg.author ? { author: pkg.author } : {}),
    ...(pkg.license ? { license: pkg.license } : {}),
    dependencies: {
      mcp: servers.map((file) => mcpDependency(path.posix.basename(file, '.json'), path.join(own, file))),
    },
  };
  const header =
    `${APM_HEADER}\n` +
    "# change the package's assets/ and run `lpm apm install` or `lpm apm build` again.\n" +
    `# Roles: ${variant.roles.join(', ')}. Agent tools: ${options.tools ? 'kept' : 'left out'}.\n`;
  writeFileSync(path.join(dir, 'apm.yml'), header + YAML.stringify(manifest, { lineWidth: 0 }));
  files += 1;

  return { name: variant.name, version: pkg.version, dir, files };
}

/**
 * Render every variant of every bundle into `dir/<variant name>`, for
 * publishing: `apm install <owner>/<repo>/<variant name>#<tag>` installs one.
 */
export function renderApmPackages(dir: string, options: ApmRenderOptions): RenderedApmPackage[] {
  const assets = loadAssetFiles();
  return allVariants().map((variant) => renderApmPackage(variant, path.join(dir, variant.name), options, assets));
}

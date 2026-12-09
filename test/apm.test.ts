import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';
import { ROLES, inRoles, loadAssetFiles } from '../src/cli/commands/agent/assets.js';
import { installedPackages, keepTools, packageRef, projectTargets } from '../src/cli/commands/apm/index.js';
import {
  APM_HEADER,
  allVariants,
  renderApmPackage,
  renderApmPackages,
  variantFor,
} from '../src/cli/commands/apm/package.js';
import { loadBundles } from '../src/cli/commands/hcm/bundle.js';

/**
 * `lpm apm`: the APM packages are rendered from `assets/`, like the hcm
 * bundles. The tests check that the rendering is faithful (every asset of a
 * variant, at the package version, in the place APM reads), that the MCP
 * server is a self-defined stdio dependency, and that apm itself installs and
 * uninstalls the result. See docs/apm.md.
 */
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lpm-apm-'));
  dirs.push(dir);
  return dir;
}

function frontmatter(file: string): Record<string, unknown> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(file, 'utf8'));
  return (match ? YAML.parse(match[1]!) : {}) as Record<string, unknown>;
}

function manifest(dir: string): Record<string, any> {
  return YAML.parse(readFileSync(path.join(dir, 'apm.yml'), 'utf8'));
}

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

const bundle = loadBundles().find((entry) => entry.name === 'light-plan')!;

/** apm is optional on a contributor's machine. A machine with apm runs these. */
const hasApm = spawnSync('apm', ['--version'], { encoding: 'utf8' }).status === 0;

describe('lpm apm', () => {
  it('renders one package with every role and one package per role', () => {
    expect(allVariants().map((variant) => variant.name)).toEqual([
      'light-plan',
      ...ROLES.map((role) => `light-plan-${role}`),
    ]);
  });

  it('places every asset of a variant where APM reads it, at the package version', () => {
    const dir = tmp();
    const rendered = renderApmPackages(dir, { tools: false });
    expect(rendered.map((entry) => entry.version)).toEqual(rendered.map(() => pkg.version));

    for (const variant of allVariants()) {
      const root = path.join(dir, variant.name);
      expect(manifest(root).name).toBe(variant.name);
      expect(manifest(root).version).toBe(pkg.version);

      for (const asset of loadAssetFiles()) {
        const file =
          asset.kind === 'agents'
            ? path.join(root, '.apm', 'agents', `${asset.name}.agent.md`)
            : path.join(root, '.apm', 'skills', asset.name, 'SKILL.md');
        expect(existsSync(file), `${variant.name}: ${asset.relativePath}`).toBe(inRoles(asset, variant.roles));
        if (!existsSync(file)) continue;
        const front = frontmatter(file);
        expect(front.name).toBe(asset.name);
        expect(front.description).toBe(asset.front?.description);
        expect(front.tools).toBeUndefined();
        expect(readFileSync(file, 'utf8').endsWith(asset.front!.body)).toBe(true);
      }
    }
  });

  it('keeps the tools of the agents only when asked', () => {
    const dir = tmp();
    renderApmPackage(variantFor(bundle, 'all'), dir, { tools: true });
    const front = frontmatter(path.join(dir, '.apm', 'agents', 'lpm-reviewer.agent.md'));
    expect(front.tools).toContain('mcp__light-plan__finish_task');
    expect(front.tools).not.toContain('Edit');
  });

  it('keeps the tools by default only when every target is claude', () => {
    expect(keepTools('claude', false)).toBe(true);
    expect(keepTools('claude,copilot', false)).toBe(false);
    expect(keepTools(undefined, false)).toBe(false);
    expect(keepTools('copilot', true)).toBe(true);
  });

  it('reads the targets of a project from its apm.yml when no --target is given', () => {
    const project = tmp();
    expect(projectTargets(project)).toBeUndefined();
    writeFileSync(path.join(project, 'apm.yml'), YAML.stringify({ name: 'shop', targets: ['claude'] }));
    expect(projectTargets(project)).toBe('claude');
    writeFileSync(path.join(project, 'apm.yml'), YAML.stringify({ name: 'shop', target: 'claude,copilot' }));
    expect(projectTargets(project)).toBe('claude,copilot');
  });

  it('declares the MCP server as a self-defined stdio dependency', () => {
    const dir = tmp();
    renderApmPackage(variantFor(bundle, 'developer'), dir, { tools: false });
    expect(manifest(dir).dependencies.mcp).toEqual([
      { name: 'light-plan', registry: false, transport: 'stdio', command: 'lpm', args: ['mcp'] },
    ]);
  });

  it('turns the context of the bundle into instructions for every file', () => {
    const dir = tmp();
    renderApmPackage(variantFor(bundle, 'all'), dir, { tools: false });
    const instructions = path.join(dir, '.apm', 'instructions');
    expect(readdirSync(instructions).sort()).toEqual([
      '10-light-plan.instructions.md',
      '20-log-work.instructions.md',
      '30-keep-current.instructions.md',
    ]);

    const log = path.join(instructions, '20-log-work.instructions.md');
    expect(frontmatter(log)).toEqual({ description: 'Log development work on the light-plan board', applyTo: '**' });
    const shipped = readFileSync(new URL('../assets/hcm/light-plan/context/20-log-work.md', import.meta.url), 'utf8');
    expect(readFileSync(log, 'utf8').endsWith(shipped)).toBe(true);

    const pointer = readFileSync(path.join(instructions, '10-light-plan.instructions.md'), 'utf8');
    expect(pointer).toContain('`lpm-reviewing`');
  });

  it('replaces an earlier render, so a deleted asset leaves the package', () => {
    const dir = tmp();
    renderApmPackage(variantFor(bundle, 'all'), dir, { tools: false });
    const stale = path.join(dir, '.apm', 'skills', 'gone', 'SKILL.md');
    mkdirSync(path.dirname(stale), { recursive: true });
    writeFileSync(stale, 'old');

    renderApmPackage(variantFor(bundle, 'all'), dir, { tools: false });
    expect(existsSync(stale)).toBe(false);
    expect(readFileSync(path.join(dir, 'apm.yml'), 'utf8').startsWith(APM_HEADER)).toBe(true);
  });

  it('refuses to empty a folder that holds no rendered package', () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'notes.txt'), 'mine');

    expect(() => renderApmPackage(variantFor(bundle, 'all'), dir, { tools: false })).toThrow(/holds no package/);
    expect(readFileSync(path.join(dir, 'notes.txt'), 'utf8')).toBe('mine');
  });

  it('refuses an unknown --type', () => {
    expect(() => variantFor(bundle, 'qa')).toThrow(/Unknown --type "qa"/);
  });

  it('records a path that every clone of the project resolves', () => {
    const home = path.resolve('/home/ana');
    const project = path.join(home, 'work', 'shop');
    expect(packageRef(project, path.join(project, '.lpm-apm', 'light-plan'), home)).toBe('./.lpm-apm/light-plan');
    expect(packageRef(project, path.join(home, 'pkgs', 'light-plan'), home)).toBe('~/pkgs/light-plan');
  });

  it('finds the rendered packages that the apm.yml of a project lists', () => {
    const project = tmp();
    renderApmPackage(variantFor(bundle, 'pm'), path.join(project, '.lpm-apm', 'light-plan-pm'), { tools: false });
    mkdirSync(path.join(project, 'other'));
    writeFileSync(
      path.join(project, 'apm.yml'),
      YAML.stringify({
        name: 'shop',
        version: '1.0.0',
        dependencies: { apm: ['./.lpm-apm/light-plan-pm', './other', 'acme/skills'] },
      }),
    );

    expect(installedPackages(project).map((entry) => [entry.ref, entry.name])).toEqual([
      ['./.lpm-apm/light-plan-pm', 'light-plan-pm'],
    ]);
  });

  it.skipIf(!hasApm)(
    'installs with apm into a project, and uninstalls without a trace',
    () => {
      const project = tmp();
      spawnSync('git', ['init', '-q'], { cwd: project });
      const lpm = (...args: string[]) =>
        spawnSync(process.execPath, [path.resolve('dist/cli/index.js'), ...args], {
          cwd: project,
          encoding: 'utf8',
          env: { ...process.env, LPM_PROJECT_INDEX: 'off' },
        });

      const installed = lpm('apm', 'install', '--type', 'developer', '--target', 'claude');
      expect(installed.status, installed.stdout + installed.stderr).toBe(0);
      expect(existsSync(path.join(project, '.claude', 'agents', 'lpm-reviewer.md'))).toBe(true);
      expect(existsSync(path.join(project, '.claude', 'agents', 'lpm-planner.md'))).toBe(false);
      expect(existsSync(path.join(project, '.claude', 'skills', 'lpm-reviewing', 'SKILL.md'))).toBe(true);
      expect(frontmatter(path.join(project, '.claude', 'agents', 'lpm-reviewer.md')).tools).toContain('Read');
      const mcp = JSON.parse(readFileSync(path.join(project, '.mcp.json'), 'utf8'));
      expect(mcp.mcpServers['light-plan']).toMatchObject({ command: 'lpm', args: ['mcp'] });
      expect(manifest(project).dependencies.apm).toEqual(['./.lpm-apm/light-plan-developer']);

      // An upgrade without --target keeps the tools, because apm.yml holds the targets.
      const again = lpm('apm', 'install', '--type', 'developer');
      expect(again.status, again.stdout + again.stderr).toBe(0);
      expect(frontmatter(path.join(project, '.claude', 'agents', 'lpm-reviewer.md')).tools).toContain('Read');

      // A switch of --type replaces the package.
      const switched = lpm('apm', 'install', '--type', 'pm');
      expect(switched.status, switched.stdout + switched.stderr).toBe(0);
      expect(manifest(project).dependencies.apm).toEqual(['./.lpm-apm/light-plan-pm']);
      expect(existsSync(path.join(project, '.claude', 'agents', 'lpm-planner.md'))).toBe(true);
      expect(existsSync(path.join(project, '.claude', 'agents', 'lpm-reviewer.md'))).toBe(false);
      expect(existsSync(path.join(project, '.claude', 'skills', 'lpm', 'SKILL.md'))).toBe(true);
      expect(existsSync(path.join(project, '.lpm-apm', 'light-plan-developer'))).toBe(false);

      const removed = lpm('apm', 'uninstall');
      expect(removed.status, removed.stdout + removed.stderr).toBe(0);
      expect(existsSync(path.join(project, '.claude', 'agents', 'lpm-planner.md'))).toBe(false);
      expect(existsSync(path.join(project, '.lpm-apm'))).toBe(false);
      expect(manifest(project).dependencies.apm).toEqual([]);
    },
    120_000,
  );
});

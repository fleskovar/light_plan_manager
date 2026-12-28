import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';
import { ROLES, inRoles, loadAssetFiles } from '../src/cli/commands/agent/assets.js';
import {
  bundleTargets,
  hasBundle,
  isShippedPath,
  matchesHash,
  removeBundle,
  removeBundleFiles,
  removeBundleServer,
  shippedNames,
} from '../src/cli/commands/apm/bundle-state.js';
import { declareTargets, installedPackages, packageDir, packageRef, keepTools, projectTargets } from '../src/cli/commands/apm/index.js';
import {
  APM_HEADER,
  allVariants,
  renderApmPackage,
  renderApmPackages,
  variantFor,
} from '../src/cli/commands/apm/package.js';
import { loadDefinitions } from '../src/cli/commands/apm/definition.js';
import { DEFAULT_SERVER_NAME } from '../src/cli/commands/mcp/config.js';

/**
 * `lpm apm`: the APM packages are rendered from `assets/`. The tests check that the rendering is faithful (every asset of a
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

const definition = loadDefinitions().find((entry) => entry.name === 'light-plan')!;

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

  it('teaches conditions and actions in every variant, and the index names both skills', () => {
    const dir = tmp();
    renderApmPackages(dir, { tools: false });
    for (const variant of allVariants()) {
      const skill = (name: string): string =>
        readFileSync(path.join(dir, variant.name, '.apm', 'skills', name, 'SKILL.md'), 'utf8');
      for (const name of ['lpm-conditions', 'lpm-actions']) {
        expect(skill(name)).toMatch(/^## When to use/m);
        expect(skill(name)).toMatch(/^### Recommendations$/m);
        expect(skill('lpm')).toContain(`| \`${name}\` |`);
      }
      // `docs/` is not in the npm package, so a skill cannot send a reader there.
      expect(skill('lpm')).not.toContain('docs/conditions.md');
    }
  });

  it('keeps the tools of the agents only when asked', () => {
    const dir = tmp();
    renderApmPackage(variantFor(definition, 'all'), dir, { tools: true });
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

  it('adds the missing targets to the apm.yml of a project', () => {
    const project = tmp();
    const file = path.join(project, 'apm.yml');
    writeFileSync(file, '# mine\nname: shop\ndependencies:\n  apm: [] # none yet\n');
    expect(declareTargets(project, 'claude')).toEqual(['claude']);
    expect(declareTargets(project, 'claude, copilot')).toEqual(['copilot']);
    expect(declareTargets(project, 'claude')).toEqual([]);
    expect(manifest(project).targets).toEqual(['claude', 'copilot']);
    expect(readFileSync(file, 'utf8')).toContain('# none yet');
    writeFileSync(file, 'name: shop\ntarget: claude\n');
    expect(declareTargets(project, 'cursor')).toEqual([]);
  });

  it('records a path that apm resolves', () => {
    const home = path.resolve('/home/ana');
    const project = path.join(home, 'work', 'shop');
    const shipped = (root: string) => path.join(root, 'node_modules', 'light-plan', 'dist', 'apm', 'any', 'light-plan');
    expect(packageRef(project, shipped(project), home)).toBe('./node_modules/light-plan/dist/apm/any/light-plan');
    expect(packageRef(project, shipped(home), home)).toBe('~/node_modules/light-plan/dist/apm/any/light-plan');
  });

  it('finds a listed package whose folder is gone', () => {
    const project = tmp();
    const refs = ['./.lpm-apm/light-plan', '/gone/light-plan/dist/apm/claude/light-plan-pm', '/gone/dist/apm/any/other', '/gone/light-plan'];
    writeFileSync(path.join(project, 'apm.yml'), YAML.stringify({ dependencies: { apm: refs } }));
    expect(installedPackages(project).map((entry) => entry.name)).toEqual(['light-plan', 'light-plan-pm']);
  });

  it('declares the MCP server as a self-defined stdio dependency', () => {
    const dir = tmp();
    renderApmPackage(variantFor(definition, 'developer'), dir, { tools: false });
    expect(manifest(dir).dependencies.mcp).toEqual([
      { name: 'light-plan', registry: false, transport: 'stdio', command: 'lpm', args: ['mcp'] },
    ]);
  });

  it('names the MCP server the way the agents name its tools', () => {
    const agents = loadAssetFiles().filter((asset) => asset.kind === 'agents');
    const prefixes = new Set(
      agents.flatMap((agent) => agent.front?.tools ?? []).flatMap((tool) => /^mcp__(.+?)__/.exec(tool)?.[1] ?? []),
    );
    expect([...prefixes]).toEqual([DEFAULT_SERVER_NAME]);
    expect(existsSync(new URL(`../assets/apm/light-plan/mcp/${DEFAULT_SERVER_NAME}.json`, import.meta.url))).toBe(true);
  });

  it('turns the context of the definition into instructions for every file', () => {
    const dir = tmp();
    renderApmPackage(variantFor(definition, 'all'), dir, { tools: false });
    const instructions = path.join(dir, '.apm', 'instructions');
    expect(readdirSync(instructions).sort()).toEqual([
      '10-light-plan.instructions.md',
      '20-log-work.instructions.md',
      '30-keep-current.instructions.md',
    ]);

    const log = path.join(instructions, '20-log-work.instructions.md');
    expect(frontmatter(log)).toEqual({ description: 'Log development work on the light-plan board', applyTo: '**' });
    const shipped = readFileSync(new URL('../assets/apm/light-plan/context/20-log-work.md', import.meta.url), 'utf8');
    expect(readFileSync(log, 'utf8').endsWith(shipped)).toBe(true);

    const pointer = readFileSync(path.join(instructions, '10-light-plan.instructions.md'), 'utf8');
    expect(pointer).toContain('`lpm-reviewing`');
  });

  it('replaces an earlier render, so a deleted asset leaves the package', () => {
    const dir = tmp();
    renderApmPackage(variantFor(definition, 'all'), dir, { tools: false });
    const stale = path.join(dir, '.apm', 'skills', 'gone', 'SKILL.md');
    mkdirSync(path.dirname(stale), { recursive: true });
    writeFileSync(stale, 'old');

    renderApmPackage(variantFor(definition, 'all'), dir, { tools: false });
    expect(existsSync(stale)).toBe(false);
    expect(readFileSync(path.join(dir, 'apm.yml'), 'utf8').startsWith(APM_HEADER)).toBe(true);
  });

  it('refuses to empty a folder that holds no rendered package', () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'notes.txt'), 'mine');

    expect(() => renderApmPackage(variantFor(definition, 'all'), dir, { tools: false })).toThrow(/holds no package/);
    expect(readFileSync(path.join(dir, 'notes.txt'), 'utf8')).toBe('mine');
  });

  it('refuses an unknown --type', () => {
    expect(() => variantFor(definition, 'qa')).toThrow(/Unknown --type "qa"/);
  });

  it('finds the rendered packages that the apm.yml of a project lists', () => {
    const project = tmp();
    renderApmPackage(variantFor(definition, 'pm'), path.join(project, '.lpm-apm', 'light-plan-pm'), { tools: false });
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

  it('refuses --dir on install, before it runs apm', () => {
    const result = lpm(tmp(), 'apm', 'install', '--dir', 'x');
    expect(result.status).not.toBe(0);
    expect(result.stderr + result.stdout).toContain('lpm apm build --dir');
  });
});

function lpm(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [path.resolve('dist/cli/index.js'), ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, LPM_PROJECT_INDEX: 'off' },
  });
}

const sha = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;

/** A project with the lockfile that apm 0.39.1 writes for bundles. */
function bundleProject(files: Record<string, string>): string {
  const project = tmp();
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  writeFileSync(
    path.join(project, 'apm.lock.yaml'),
    YAML.stringify({
      lockfile_version: '4',
      apm_version: '0.39.1',
      dependencies: [],
      deployments: [
        ...Object.entries(files).map(([value, text]) => ({
          kind: 'project-relative',
          target: value.startsWith('.claude') ? 'claude' : 'copilot',
          value,
          runtime: null,
          owners: ['.', 'local-bundle'],
          active_owner: 'local-bundle',
          content_hash: sha(text),
        })),
        { kind: 'uri', target: 'mcp', value: 'light-plan', owners: ['.'], active_owner: '.' },
      ],
      mcp_servers: ['light-plan'],
      mcp_configs: { 'light-plan': { command: 'lpm' } },
      mcp_target_servers: { claude: ['light-plan'], codex: ['light-plan'] },
      mcp_config_provenance: { 'light-plan': 'bundle:light-plan' },
      local_deployed_files: Object.keys(files),
      local_deployed_file_hashes: Object.fromEntries(Object.entries(files).map(([file, text]) => [file, sha(text)])),
    }),
  );
  return project;
}

const lockOf = (project: string) => YAML.parse(readFileSync(path.join(project, 'apm.lock.yaml'), 'utf8'));

describe('the state of an installed bundle', () => {
  it('recognizes light-plan files by the name of the agent, skill or instruction', () => {
    const names = shippedNames();
    expect(isShippedPath('.claude/skills/lpm/SKILL.md', names)).toBe(true);
    expect(isShippedPath('.claude/skills/technical-writing/SKILL.md', names)).toBe(true);
    expect(isShippedPath('.github/instructions/20-log-work.instructions.md', names)).toBe(true);
    expect(isShippedPath('.codex/agents/lpm-retired.toml', names)).toBe(true);
    expect(isShippedPath('.claude/skills/lpmx/SKILL.md', names)).toBe(false);
    expect(isShippedPath('.claude/skills/other/lpm.md', names)).toBe(false);
  });

  it('accepts a file whose line endings a checkout changed', () => {
    expect(matchesHash(Buffer.from('a\nb\n'), sha('a\nb\n'))).toBe(true);
    expect(matchesHash(Buffer.from('a\r\nb\r\n'), sha('a\nb\n'))).toBe(true);
    expect(matchesHash(Buffer.from('a\nc\n'), sha('a\nb\n'))).toBe(false);
    expect(matchesHash(Buffer.from('a'), undefined)).toBe(false);
  });

  it('reads the targets of the last install from the lockfile', () => {
    const project = bundleProject({ '.claude/skills/lpm/SKILL.md': 'x', '.agents/skills/lpm/SKILL.md': 'x' });
    expect(bundleTargets(project)).toBe('claude,codex,copilot');
    // The label of a folder that several hosts share is not a target.
    const lock = lockOf(project);
    lock.deployments[1].target = 'legacy';
    writeFileSync(path.join(project, 'apm.lock.yaml'), YAML.stringify(lock));
    expect(bundleTargets(project)).toBe('claude,codex');
    expect(bundleTargets(tmp())).toBeUndefined();
  });

  it('removes its own unedited files, keeps the rest, and restores them on demand', () => {
    const project = bundleProject({
      '.claude/skills/lpm/SKILL.md': 'ours',
      '.claude/agents/lpm-developer.md': 'ours',
      '.claude/skills/foo/SKILL.md': 'theirs',
    });
    const config = path.join(project, '.mcp.json');
    writeFileSync(config, JSON.stringify({ mcpServers: { 'light-plan': { command: 'lpm', args: ['mcp'] } } }));
    const before = readFileSync(path.join(project, 'apm.lock.yaml'), 'utf8');
    writeFileSync(path.join(project, '.claude/agents/lpm-developer.md'), 'edited');

    const result = removeBundle(project);
    expect(result.edited).toEqual(['.claude/agents/lpm-developer.md']);
    expect(existsSync(path.join(project, '.claude/skills/lpm'))).toBe(false);
    expect(existsSync(config)).toBe(false);
    expect(readFileSync(path.join(project, '.claude/skills/foo/SKILL.md'), 'utf8')).toBe('theirs');
    expect(lockOf(project).local_deployed_files).toEqual(['.claude/skills/foo/SKILL.md']);
    expect(Object.keys(lockOf(project).local_deployed_file_hashes)).toEqual(['.claude/skills/foo/SKILL.md']);
    expect(lockOf(project).lockfile_version).toBe('4');

    result.restore();
    expect(readFileSync(path.join(project, '.claude/skills/lpm/SKILL.md'), 'utf8')).toBe('ours');
    expect(readFileSync(path.join(project, 'apm.lock.yaml'), 'utf8')).toBe(before);
    expect(existsSync(config)).toBe(true);
  });

  it('never deletes a file outside the project', () => {
    const parent = tmp();
    const outside = path.join(parent, 'lpm', 'x.md');
    mkdirSync(path.dirname(outside));
    writeFileSync(outside, 'x');
    const project = path.join(parent, 'project');
    mkdirSync(project);
    const value = 'a/../lpm/../../lpm/x.md';
    writeFileSync(
      path.join(project, 'apm.lock.yaml'),
      YAML.stringify({
        deployments: [{ value, active_owner: 'local-bundle' }],
        local_deployed_files: [value],
        local_deployed_file_hashes: { [value]: sha('x') },
      }),
    );
    expect(removeBundleFiles(project).removed).toEqual([]);
    expect(existsSync(outside)).toBe(true);
  });

  it('removes its MCP server only, and names the hosts that lpm does not edit', () => {
    const project = bundleProject({ '.claude/skills/lpm/SKILL.md': 'ours' });
    const file = path.join(project, '.mcp.json');
    const own = { type: 'stdio', command: 'lpm', args: ['mcp'] };
    writeFileSync(file, JSON.stringify({ mcpServers: { 'light-plan': own, other: { command: 'x' } } }));

    removeBundleFiles(project);
    expect(removeBundleServer(project)).toEqual(['codex']);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mcpServers: { other: { command: 'x' } } });
    // Nothing else was in the lockfile.
    expect(existsSync(path.join(project, 'apm.lock.yaml'))).toBe(false);
    expect(hasBundle(project)).toBe(false);
  });

});

describe.skipIf(!hasApm)('lpm apm with apm', () => {
  const at = (project: string, ...parts: string[]) => path.join(project, ...parts);
  const ok = (result: { status: number | null; stdout: string; stderr: string }) => {
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return result.stdout;
  };
  const git = (cwd: string, ...args: string[]) =>
    ok(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, encoding: 'utf8' }));
  const apm = (cwd: string, ...args: string[]) => spawnSync('apm', args, { cwd, encoding: 'utf8' });
  const start = () => {
    const project = tmp();
    git(project, 'init', '-q');
    return project;
  };
  /** The entry of light-plan in the apm.yml of a project. */
  const entry = (project: string): string => manifest(project).dependencies.apm.at(-1);
  const shipped = (folder: string, name: string) => path.resolve('dist', 'apm', folder, name);

  it('installs the shipped package in place, and apm alone checks and removes it', () => {
    const project = start();
    const none = lpm(project, 'apm', 'install');
    expect(none.status).not.toBe(0);
    expect(none.stdout + none.stderr).toContain('No target harness');

    ok(lpm(project, 'apm', 'install', '--type', 'developer', '--target', 'claude'));
    expect(entry(project)).toBe(packageRef(project, shipped('claude', 'light-plan-developer')));
    expect(existsSync(at(project, '.lpm-apm'))).toBe(false);
    expect(readFileSync(at(project, '.gitignore'), 'utf8')).toContain('apm_modules/');
    expect(existsSync(at(project, '.claude/agents/lpm-planner.md'))).toBe(false);
    expect(frontmatter(at(project, '.claude/agents/lpm-reviewer.md')).tools).toContain('Read');
    const mcp = JSON.parse(readFileSync(at(project, '.mcp.json'), 'utf8'));
    expect(mcp.mcpServers['light-plan']).toMatchObject({ command: 'lpm', args: ['mcp'] });
    ok(apm(project, 'install', '--frozen'));

    // A target that apm refuses costs nothing.
    expect(lpm(project, 'apm', 'install', '--target', 'nosuch').status).not.toBe(0);
    expect(existsSync(at(project, '.claude/agents/lpm-reviewer.md'))).toBe(true);

    // Another role, and a second harness: the package without the tools.
    ok(lpm(project, 'apm', 'install', '--type', 'pm', '--target', 'claude,copilot'));
    expect(manifest(project).dependencies.apm).toEqual([packageRef(project, shipped('any', 'light-plan-pm'))]);
    expect(manifest(project).targets).toEqual(['claude', 'copilot']);
    expect(readdirSync(at(project, '.claude/agents'))).toEqual(['lpm-planner.md']);
    expect(readdirSync(at(project, '.github/agents'))).toEqual(['lpm-planner.agent.md']);
    ok(apm(project, 'install'));
    ok(apm(project, 'audit', '--ci'));

    ok(apm(project, 'uninstall', entry(project)));
    for (const folder of ['.claude', '.github', '.agents']) {
      const left = existsSync(at(project, folder)) ? readdirSync(at(project, folder), { recursive: true, withFileTypes: true }) : [];
      expect(left.filter((item) => item.isFile()), folder).toEqual([]);
    }
    expect(existsSync(at(project, '.mcp.json'))).toBe(false);
    expect(existsSync(shipped('any', 'light-plan-pm'))).toBe(true);
  }, 180_000);

  it('uninstalls without deleting the shipped package, and says when nothing is installed', () => {
    const project = start();
    ok(lpm(project, 'apm', 'install', '--target', 'claude'));
    ok(lpm(project, 'apm', 'uninstall'));
    expect(manifest(project).dependencies.apm).toEqual([]);
    expect(existsSync(at(project, '.mcp.json'))).toBe(false);
    expect(existsSync(at(shipped('claude', 'light-plan'), 'apm.yml'))).toBe(true);
    expect(ok(lpm(project, 'apm', 'uninstall'))).toContain('No light-plan package');
  }, 180_000);

  it('installs in a clone whose committed files are old and have CRLF line endings', () => {
    const project = start();
    ok(lpm(project, 'apm', 'install', '--target', 'claude'));
    // The commit of an older version: other contents, with the hash of them.
    const skill = '.claude/skills/lpm/SKILL.md';
    const current = readFileSync(at(project, skill), 'utf8');
    const lock = readFileSync(at(project, 'apm.lock.yaml'), 'utf8').replaceAll(sha(current), sha('old\ntext\n'));
    writeFileSync(at(project, 'apm.lock.yaml'), lock);
    writeFileSync(at(project, skill), 'old\ntext\n');
    git(project, '-c', 'core.autocrlf=false', 'add', '-A');
    git(project, 'commit', '-qm', 'x');
    const clone = at(tmp(), 'clone');
    git(project, '-c', 'core.autocrlf=true', 'clone', '-q', project, clone);
    expect(readFileSync(at(clone, skill), 'utf8')).toBe('old\r\ntext\r\n');

    ok(lpm(clone, 'apm', 'install'));
    expect(readFileSync(at(clone, skill), 'utf8')).toBe(current);
    ok(apm(clone, 'uninstall', entry(clone)));
    expect(existsSync(at(clone, skill))).toBe(false);
  }, 180_000);

  it('prefers the light-plan of the project, and works in a renamed copy with a newer package', () => {
    const folder = tmp();
    const project = at(folder, 'shop');
    mkdirSync(project);
    git(project, 'init', '-q');
    const local = (root: string, name: string) => at(root, 'node_modules/light-plan/dist/apm/claude', name);
    for (const type of ['all', 'pm']) {
      const variant = variantFor(definition, type);
      renderApmPackage(variant, local(project, variant.name), { tools: true });
    }
    expect(packageDir(project, 'light-plan', true)).toBe(local(project, 'light-plan'));
    const ref = './node_modules/light-plan/dist/apm/claude/light-plan';
    for (const _ of [1, 2]) {
      ok(lpm(project, 'apm', 'install', '--target', 'claude'));
      expect(manifest(project).dependencies.apm).toEqual([ref]);
      expect(readdirSync(at(project, '.claude/agents'))).toHaveLength(4);
    }

    const skill = '.claude/skills/lpm/SKILL.md';
    const edited = '.claude/skills/lpm-delivery/SKILL.md';
    writeFileSync(at(project, edited), 'my edit');
    for (const command of [['install'], ['install', '--type', 'pm'], ['uninstall']]) {
      const copy = at(folder, command.join(''));
      cpSync(project, copy, { recursive: true });
      for (const name of ['light-plan', 'light-plan-pm']) {
        const file = at(local(copy, name), '.apm/skills/lpm/SKILL.md');
        writeFileSync(file, `${readFileSync(file, 'utf8')}newer\n`);
      }
      ok(lpm(copy, 'apm', ...command));
      expect(readFileSync(at(copy, edited), 'utf8'), command.join(' ')).toBe('my edit');
      if (command[0] === 'uninstall') {
        expect(existsSync(at(copy, skill))).toBe(false);
        expect(existsSync(at(copy, '.mcp.json'))).toBe(false);
      } else {
        expect(readFileSync(at(copy, skill), 'utf8').endsWith('newer\n')).toBe(true);
        expect(manifest(copy).dependencies.apm).toHaveLength(1);
      }
    }
  }, 180_000);

  it('replaces the bundle of lpm 0.1.14, and keeps the other packages of the project', () => {
    const project = start();
    const other = tmp();
    mkdirSync(at(other, '.apm/skills/bar'), { recursive: true });
    writeFileSync(at(other, 'apm.yml'), 'name: other\nversion: 1.0.0\n');
    writeFileSync(at(other, '.apm/skills/bar/SKILL.md'), '---\nname: bar\ndescription: bar\n---\nbar\n');
    ok(apm(project, 'install', other, '--target', 'claude'));
    const source = at(tmp(), 'light-plan');
    renderApmPackage(variantFor(definition, 'all'), source, { tools: true });
    ok(apm(source, 'pack', '--output', at(source, 'out')));
    ok(apm(project, 'install', at(source, 'out', readdirSync(at(source, 'out'))[0]!), '--target', 'claude'));
    expect(hasBundle(project)).toBe(true);

    ok(lpm(project, 'apm', 'install'));
    expect(hasBundle(project)).toBe(false);
    expect(manifest(project).dependencies.apm).toHaveLength(2);
    ok(apm(project, 'install', '--frozen'));
    ok(apm(project, 'audit', '--ci'));

    ok(apm(project, 'uninstall', entry(project)));
    expect(readdirSync(at(project, '.claude/skills'))).toEqual(['bar']);
  }, 180_000);

  it('replaces the package of lpm 0.1.13, also after someone deleted .lpm-apm', () => {
    for (const lost of [false, true]) {
      const project = start();
      renderApmPackage(variantFor(definition, 'all'), at(project, '.lpm-apm', 'light-plan'), { tools: true });
      ok(apm(project, 'install', './.lpm-apm/light-plan', '--target', 'claude'));
      if (lost) {
        for (const name of ['.lpm-apm', 'apm_modules', '.apm-local']) rmSync(at(project, name), { recursive: true });
      }
      ok(lpm(project, 'apm', 'install', '--type', 'pm'));
      expect(existsSync(at(project, '.lpm-apm'))).toBe(false);
      expect(manifest(project).dependencies.apm).toEqual([packageRef(project, shipped('claude', 'light-plan-pm'))]);
      expect(readdirSync(at(project, '.claude/agents'))).toEqual(['lpm-planner.md']);
      ok(apm(project, 'install', '--frozen'));
    }
  }, 180_000);
});

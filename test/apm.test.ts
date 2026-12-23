import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
  removeBundleFiles,
  removeBundleServer,
  removeLocalState,
  shippedNames,
} from '../src/cli/commands/apm/bundle-state.js';
import { declareTargets, installedPackages, keepTools, projectTargets } from '../src/cli/commands/apm/index.js';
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

  it('writes the targets to apm.yml only when the project declares none', () => {
    const project = tmp();
    const file = path.join(project, 'apm.yml');
    writeFileSync(file, '# mine\nname: shop\ndependencies:\n  apm: [] # none yet\n');
    declareTargets(project, 'claude, copilot');
    expect(manifest(project).targets).toEqual(['claude', 'copilot']);
    expect(readFileSync(file, 'utf8')).toContain('# none yet');
    declareTargets(project, 'cursor');
    expect(manifest(project).targets).toEqual(['claude', 'copilot']);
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
    const before = readFileSync(path.join(project, 'apm.lock.yaml'), 'utf8');
    writeFileSync(path.join(project, '.claude/agents/lpm-developer.md'), 'edited');

    const result = removeBundleFiles(project, { forget: false });
    expect(result.edited).toEqual(['.claude/agents/lpm-developer.md']);
    expect(existsSync(path.join(project, '.claude/skills/lpm'))).toBe(false);
    expect(readFileSync(path.join(project, '.claude/skills/foo/SKILL.md'), 'utf8')).toBe('theirs');
    const kept = ['.claude/agents/lpm-developer.md', '.claude/skills/foo/SKILL.md'];
    expect(lockOf(project).local_deployed_files.sort()).toEqual(kept);
    expect(Object.keys(lockOf(project).local_deployed_file_hashes).sort()).toEqual(kept);
    expect(lockOf(project).lockfile_version).toBe('4');

    result.restore();
    expect(readFileSync(path.join(project, '.claude/skills/lpm/SKILL.md'), 'utf8')).toBe('ours');
    expect(readFileSync(path.join(project, 'apm.lock.yaml'), 'utf8')).toBe(before);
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
    expect(removeBundleFiles(project, { forget: true }).removed).toEqual([]);
    expect(existsSync(outside)).toBe(true);
  });

  it('removes its MCP server only, and names the hosts that lpm does not edit', () => {
    const project = bundleProject({ '.claude/skills/lpm/SKILL.md': 'ours' });
    const file = path.join(project, '.mcp.json');
    const own = { type: 'stdio', command: 'lpm', args: ['mcp'] };
    writeFileSync(file, JSON.stringify({ mcpServers: { 'light-plan': own, other: { command: 'x' } } }));

    removeBundleFiles(project, { forget: true });
    expect(removeBundleServer(project)).toEqual(['codex']);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mcpServers: { other: { command: 'x' } } });
    // Nothing else was in the lockfile.
    expect(existsSync(path.join(project, 'apm.lock.yaml'))).toBe(false);
    expect(hasBundle(project)).toBe(false);
  });

  it('deletes .apm-local only when apm manages nothing else', () => {
    const state = (project: string) => {
      mkdirSync(path.join(project, '.apm-local'));
      writeFileSync(path.join(project, '.apm-local', 'installation'), 'id');
      removeLocalState(project);
      return existsSync(path.join(project, '.apm-local'));
    };
    expect(state(bundleProject({ '.claude/skills/lpm/SKILL.md': 'x' }))).toBe(false);
    expect(state(bundleProject({ '.claude/skills/foo/SKILL.md': 'x' }))).toBe(true);
    const project = tmp();
    writeFileSync(path.join(project, 'apm.yml'), YAML.stringify({ dependencies: { apm: ['acme/skills'] } }));
    expect(state(project)).toBe(true);
  });
});

describe.skipIf(!hasApm)('lpm apm with apm', () => {
  const at = (project: string, ...parts: string[]) => path.join(project, ...parts);
  const ok = (result: { status: number | null; stdout: string; stderr: string }) => {
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return result.stdout;
  };
  const expectClean = (project: string) => {
    for (const name of ['.lpm-apm', 'apm_modules', '.apm-local']) {
      expect(existsSync(at(project, name)), name).toBe(false);
    }
  };
  const start = () => {
    const project = tmp();
    spawnSync('git', ['init', '-q'], { cwd: project });
    return project;
  };

  it('installs, upgrades, switches the role and uninstalls, and leaves no package folder', () => {
    const project = start();
    const none = lpm(project, 'apm', 'install');
    expect(none.status).not.toBe(0);
    expect(none.stdout + none.stderr).toContain('No target harness');

    ok(lpm(project, 'apm', 'install', '--type', 'developer', '--target', 'claude'));
    expectClean(project);
    expect(existsSync(at(project, '.gitignore'))).toBe(false);
    expect(manifest(project).dependencies.apm).toEqual([]);
    expect(existsSync(at(project, '.claude/agents/lpm-planner.md'))).toBe(false);
    expect(existsSync(at(project, '.claude/skills/lpm-reviewing/SKILL.md'))).toBe(true);
    expect(frontmatter(at(project, '.claude/agents/lpm-reviewer.md')).tools).toContain('Read');
    const mcp = JSON.parse(readFileSync(at(project, '.mcp.json'), 'utf8'));
    expect(mcp.mcpServers['light-plan']).toMatchObject({ command: 'lpm', args: ['mcp'] });

    // An upgrade from an older package: one file has other contents, one is retired.
    const skill = at(project, '.claude/skills/lpm/SKILL.md');
    const shipped = readFileSync(skill, 'utf8');
    const retired = '.claude/skills/lpm-retired/SKILL.md';
    mkdirSync(path.dirname(at(project, retired)));
    writeFileSync(at(project, retired), 'old');
    writeFileSync(skill, 'old');
    const lock = lockOf(project);
    const row = lock.deployments.find((entry: any) => entry.value === '.claude/skills/lpm/SKILL.md');
    row.content_hash = sha('old');
    lock.deployments.push({ ...row, value: retired });
    lock.local_deployed_files.push(retired);
    lock.local_deployed_file_hashes[retired] = sha('old');
    lock.local_deployed_file_hashes['.claude/skills/lpm/SKILL.md'] = sha('old');
    writeFileSync(at(project, 'apm.lock.yaml'), YAML.stringify(lock));
    const edited = at(project, '.claude/skills/lpm-delivery/SKILL.md');
    writeFileSync(edited, 'my edit');

    // No --target: the lockfile holds the targets, so the tools stay.
    expect(ok(lpm(project, 'apm', 'install', '--type', 'developer'))).toContain('lpm-delivery/SKILL.md');
    expectClean(project);
    expect(readFileSync(skill, 'utf8')).toBe(shipped);
    expect(existsSync(at(project, retired))).toBe(false);
    expect(readFileSync(edited, 'utf8')).toBe('my edit');
    expect(frontmatter(at(project, '.claude/agents/lpm-reviewer.md')).tools).toContain('Read');

    ok(lpm(project, 'apm', 'install', '--type', 'pm'));
    expect(existsSync(at(project, '.claude/agents/lpm-planner.md'))).toBe(true);
    expect(existsSync(at(project, '.claude/agents/lpm-reviewer.md'))).toBe(false);

    expect(ok(lpm(project, 'apm', 'uninstall'))).toContain('lpm-delivery/SKILL.md');
    expectClean(project);
    expect(readdirSync(at(project, '.claude'), { recursive: true }).map(String).sort()).toEqual(
      ['skills', path.join('skills', 'lpm-delivery'), path.join('skills', 'lpm-delivery', 'SKILL.md')],
    );
    expect(existsSync(at(project, '.mcp.json'))).toBe(false);
    expect(existsSync(at(project, 'apm.lock.yaml'))).toBe(false);
  }, 180_000);

  it('replaces an install of lpm 0.1.13, and keeps the other packages of the project', () => {
    const project = start();
    const other = tmp();
    mkdirSync(at(other, '.apm/skills/bar'), { recursive: true });
    writeFileSync(at(other, 'apm.yml'), 'name: other\nversion: 1.0.0\n');
    writeFileSync(at(other, '.apm/skills/bar/SKILL.md'), '---\nname: bar\ndescription: bar\n---\nbar\n');
    const apm = (...args: string[]) => spawnSync('apm', args, { cwd: project, encoding: 'utf8' });
    ok(apm('install', other, '--target', 'claude'));
    renderApmPackage(variantFor(bundle, 'all'), at(project, '.lpm-apm', 'light-plan'), { tools: true });
    ok(apm('install', './.lpm-apm/light-plan', '--target', 'claude'));

    // A failed install leaves the old one in place.
    const before = readFileSync(at(project, 'apm.lock.yaml'), 'utf8');
    expect(lpm(project, 'apm', 'install', '--target', 'nosuch').status).not.toBe(0);
    expect(existsSync(at(project, '.lpm-apm/light-plan/apm.yml'))).toBe(true);
    expect(readFileSync(at(project, 'apm.lock.yaml'), 'utf8')).toBe(before);

    ok(lpm(project, 'apm', 'install'));
    expect(existsSync(at(project, '.lpm-apm'))).toBe(false);
    expect(manifest(project).dependencies.apm).toHaveLength(1);
    // The other package needs the two folders of apm.
    expect(existsSync(at(project, 'apm_modules'))).toBe(true);
    expect(existsSync(at(project, '.apm-local'))).toBe(true);
    expect(existsSync(at(project, '.claude/skills/lpm/SKILL.md'))).toBe(true);
    ok(apm('install', '--frozen'));

    ok(lpm(project, 'apm', 'uninstall'));
    expect(readdirSync(at(project, '.claude/skills'))).toEqual(['bar']);
    ok(apm('install', '--frozen'));
    ok(apm('audit', '--ci'));
  }, 180_000);

  it('replaces an install of lpm 0.1.13 whose .lpm-apm someone deleted, in a fresh clone', () => {
    const project = start();
    const apm = (...args: string[]) => spawnSync('apm', args, { cwd: project, encoding: 'utf8' });
    renderApmPackage(variantFor(bundle, 'all'), at(project, '.lpm-apm', 'light-plan'), { tools: true });
    ok(apm('install', './.lpm-apm/light-plan', '--target', 'claude'));
    for (const name of ['.lpm-apm', 'apm_modules', '.apm-local']) rmSync(at(project, name), { recursive: true });

    const edited = at(project, '.claude/skills/lpm-delivery/SKILL.md');
    writeFileSync(edited, 'my edit');

    expect(ok(lpm(project, 'apm', 'install', '--type', 'pm'))).toContain('lpm-delivery/SKILL.md');
    expectClean(project);
    expect(manifest(project).dependencies.apm).toEqual([]);
    expect(readdirSync(at(project, '.claude/agents'))).toEqual(['lpm-planner.md']);
    expect(readFileSync(edited, 'utf8')).toBe('my edit');
    ok(apm('install', '--frozen'));
  }, 180_000);

  it('keeps two harnesses through an upgrade, and passes the checks of apm', () => {
    const project = start();
    const apm = (...args: string[]) => spawnSync('apm', args, { cwd: project, encoding: 'utf8' });
    ok(lpm(project, 'apm', 'install', '--target', 'claude,copilot'));
    expectClean(project);
    ok(apm('install', '--frozen'));
    ok(apm('audit', '--ci'));
    ok(lpm(project, 'apm', 'install', '--type', 'pm'));
    expect(existsSync(at(project, '.claude/agents/lpm-planner.md'))).toBe(true);
    expect(existsSync(at(project, '.github/agents/lpm-planner.agent.md'))).toBe(true);
    ok(apm('install', '--frozen'));
  }, 180_000);
});

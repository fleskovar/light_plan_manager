import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { BoardError } from '../../../core/index.js';
import { loadAssetFiles } from '../agent/assets.js';
import { DEFAULT_SERVER_NAME, readConfig, serialize } from '../mcp/config.js';
import { definitionsDir, filesUnder } from './definition.js';
import { allVariants } from './package.js';

/**
 * The light-plan files that `apm.lock.yaml` of a project records.
 *
 * apm installs, updates and uninstalls the package itself. This module covers
 * the two cases where apm refuses:
 *
 * - lpm 0.1.14 installed a bundle, which apm cannot uninstall. The functions
 *   with `Bundle` in the name delete its files and its lockfile rows.
 * - apm does not trust the installed files of a fresh clone, or of a project
 *   that someone copied or renamed, because its record of the files it wrote
 *   belongs to another folder. `takeFiles` moves the files out of the way.
 *
 * apm names the owner of every bundle `local-bundle`. The name of the agent,
 * skill or instruction decides which files are light-plan's.
 *
 * @see docs/apm.md
 */

export const LOCK_FILE = 'apm.lock.yaml';

interface Lock {
  dependencies?: { local_path?: string; deployed_files?: string[]; deployed_file_hashes?: Record<string, string> }[];
  deployments?: { kind?: string; target?: string; value?: string; active_owner?: string }[];
  local_deployed_files?: string[];
  local_deployed_file_hashes?: Record<string, string>;
  local_staged_files?: string[];
  local_staged_file_hashes?: Record<string, string>;
  mcp_servers?: string[];
  mcp_target_servers?: Record<string, string[]>;
  mcp_config_provenance?: Record<string, string>;
}

/** The host files that hold the server as JSON, by apm target. */
const MCP_JSON: Record<string, string> = {
  claude: '.mcp.json',
  copilot: '.mcp.json',
  cursor: '.cursor/mcp.json',
};

/**
 * The failsafe schema reads every scalar as a string, so a write returns each
 * hash and version exactly as apm wrote it.
 */
function parseLock(text: string, where: string): YAML.Document {
  const doc = YAML.parseDocument(text, { schema: 'failsafe' });
  if (doc.errors.length) throw new BoardError(`${where} is not valid YAML`, [doc.errors[0]!.message]);
  return doc;
}

function readLock(project: string): { doc: YAML.Document; lock: Lock } | null {
  const file = path.join(project, LOCK_FILE);
  if (!existsSync(file)) return null;
  const doc = parseLock(readFileSync(file, 'utf8'), file);
  return { doc, lock: (doc.toJS() ?? {}) as Lock };
}

const stem = (name: string): string => name.split('.')[0] ?? name;

/** The names of the agents, skills and instructions that light-plan ships. */
export function shippedNames(): Set<string> {
  const names = new Set(loadAssetFiles().map((asset) => asset.name));
  for (const { definition } of allVariants()) {
    if (definition.context) names.add(definition.context);
    for (const file of filesUnder(path.join(definitionsDir(), definition.name))) {
      if (file.startsWith('context/')) names.add(path.posix.basename(file, '.md'));
    }
  }
  return names;
}

/**
 * Is a deployed path, such as `.claude/skills/lpm/SKILL.md`, light-plan's?
 * The third segment holds the name. The prefix `lpm` also matches an agent or
 * a skill that an earlier version shipped and this version does not.
 */
export function isShippedPath(file: string, names: Set<string>): boolean {
  const segment = file.split('/')[2];
  if (!segment) return false;
  const name = stem(segment);
  return names.has(name) || /^lpm(-|$)/.test(name);
}

/** The bundle files of light-plan that a lockfile records, with their hashes. */
export function recordedFiles(lock: Lock, names: Set<string> = shippedNames()): Map<string, string | undefined> {
  const packages = new Set(allVariants().map((variant) => variant.name));
  const bundled = new Set(
    (lock.deployments ?? []).filter((row) => row.active_owner === 'local-bundle').map((row) => row.value),
  );
  const found = new Map<string, string | undefined>();
  for (const file of lock.local_deployed_files ?? []) {
    if (bundled.has(file) && isShippedPath(file, names)) found.set(file, lock.local_deployed_file_hashes?.[file]);
  }
  // apm stages the instructions of a host that needs `apm compile` in
  // apm_modules/<package>/.
  for (const file of lock.local_staged_files ?? []) {
    const [root, name] = file.split('/');
    if (root === 'apm_modules' && packages.has(name ?? '')) found.set(file, lock.local_staged_file_hashes?.[file]);
  }
  return found;
}

/**
 * Does a file still hold what apm wrote? A checkout on Windows can change the
 * line endings, so the text with LF endings counts too.
 */
export function matchesHash(contents: Buffer, recorded: string | undefined): boolean {
  if (!recorded) return false;
  const hash = (data: Buffer): string => `sha256:${createHash('sha256').update(data).digest('hex')}`;
  if (hash(contents) === recorded) return true;
  return hash(Buffer.from(contents.toString('latin1').replace(/\r\n/g, '\n'), 'latin1')) === recorded;
}

/** The targets of a light-plan bundle that lpm 0.1.14 installed. */
export function bundleTargets(project: string): string | undefined {
  const read = readLock(project);
  if (!read) return undefined;
  const files = recordedFiles(read.lock);
  const targets = new Set<string>();
  for (const row of read.lock.deployments ?? []) {
    // apm writes `legacy` for a skills folder that several hosts share, and
    // refuses that name in `--target`. Other rows name the hosts.
    if (row.target && row.target !== 'legacy' && row.value && files.has(row.value)) targets.add(row.target);
  }
  // Two hosts can share one file, and its row then names one of them.
  if (targets.size && ownsServer(read.lock)) {
    for (const [target, servers] of Object.entries(read.lock.mcp_target_servers ?? {})) {
      if (servers.includes(DEFAULT_SERVER_NAME)) targets.add(target);
    }
  }
  return targets.size ? [...targets].sort().join(',') : undefined;
}

function ownsServer(lock: Lock): boolean {
  const source = lock.mcp_config_provenance?.[DEFAULT_SERVER_NAME] ?? '';
  return allVariants().some((variant) => source === `bundle:${variant.name}`);
}

/** Does the lockfile of a project record a light-plan bundle? */
export function hasBundle(project: string): boolean {
  const read = readLock(project);
  return read !== null && (recordedFiles(read.lock).size > 0 || ownsServer(read.lock));
}

/** Delete the empty folders from `dir` up to the project. */
function pruneEmpty(project: string, dir: string): void {
  let current = dir;
  while (current !== project && current.startsWith(project + path.sep)) {
    if (existsSync(current)) {
      if (readdirSync(current).length) return;
      rmdirSync(current);
    }
    current = path.dirname(current);
  }
}

/** Remove the entries of a list or a map that `drop` selects, and an empty rest. */
function dropFrom(doc: YAML.Document, key: string, drop: (value: unknown) => boolean): void {
  const node = doc.get(key);
  if (YAML.isSeq(node)) {
    node.items = node.items.filter((item) => !drop(YAML.isNode(item) ? item.toJS(doc) : item));
    if (!node.items.length && key !== 'dependencies') doc.delete(key);
  } else if (YAML.isMap(node)) {
    node.items = node.items.filter((pair) => !drop(YAML.isScalar(pair.key) ? pair.key.value : pair.key));
    if (!node.items.length) doc.delete(key);
  }
}

/** Write the lockfile, or delete it when nothing but its header is left. */
function writeLock(project: string, doc: YAML.Document): void {
  const file = path.join(project, LOCK_FILE);
  const rest = (doc.toJS() ?? {}) as Record<string, unknown>;
  const claims = Object.entries(rest).some(([key, value]) => {
    if (['lockfile_version', 'apm_version', 'manifest_targets', 'generated_at'].includes(key)) return false;
    return value !== null && typeof value === 'object' ? Object.keys(value).length > 0 : true;
  });
  if (claims) writeFileSync(file, doc.toString({ lineWidth: 0, indentSeq: false }));
  else rmSync(file, { force: true });
}

/** The files that the lockfile records for a path dependency, with their hashes. */
export function dependencyFiles(project: string, ref: string): Map<string, string> {
  const rows = readLock(project)?.lock.dependencies ?? [];
  const row = rows.find((entry) => entry.local_path === ref);
  return new Map(Object.entries(row?.deployed_file_hashes ?? {}));
}

/** File contents that lpm took out of a project, by absolute path. */
export type Saved = Map<string, Buffer>;

/**
 * Take the installed files of a path dependency out of the project, so that
 * apm can install or uninstall it. The hash in the lockfile separates the
 * files that nobody edited from the edited ones. A file that another package
 * also installs stays.
 */
export function takeFiles(project: string, ref: string): { clean: Saved; edited: Saved } {
  const others = new Set(
    (readLock(project)?.lock.dependencies ?? [])
      .filter((row) => row.local_path !== ref)
      .flatMap((row) => row.deployed_files ?? []),
  );
  const taken = { clean: new Map() as Saved, edited: new Map() as Saved };
  for (const [file, hash] of dependencyFiles(project, ref)) {
    const full = path.resolve(project, file);
    // The lockfile is a committed file: never follow it out of the project.
    if (others.has(file) || !full.startsWith(project + path.sep) || !existsSync(full)) continue;
    const contents = readFileSync(full);
    (matchesHash(contents, hash) ? taken.clean : taken.edited).set(full, contents);
    rmSync(full, { force: true });
    pruneEmpty(project, path.dirname(full));
  }
  return taken;
}

/** Write the files to where they were. */
export function putBack(saved: Saved): void {
  for (const [file, contents] of saved) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, contents);
  }
}

export interface Removal {
  removed: string[];
  /** Files that someone edited after the install. They stay on disk. */
  edited: string[];
  /** Put back every deleted file and the lockfile. */
  restore: () => void;
}

/**
 * Remove a bundle that lpm 0.1.14 installed: its files and its MCP server.
 * `manual` lists the targets whose config lpm does not edit.
 */
export function removeBundle(project: string): Removal & { manual: string[] } {
  const configs = new Map<string, Buffer>();
  for (const relative of new Set(Object.values(MCP_JSON))) {
    const file = path.join(project, relative);
    if (existsSync(file)) configs.set(file, readFileSync(file));
  }
  const files = removeBundleFiles(project);
  const restore = (): void => {
    files.restore();
    putBack(configs);
  };
  try {
    return { ...files, manual: removeBundleServer(project), restore };
  } catch (error) {
    restore();
    throw error;
  }
}

/**
 * Delete the bundle files that nobody edited, with the lockfile rows of all
 * bundle files. An edited file stays on disk.
 */
export function removeBundleFiles(project: string): Removal {
  const read = readLock(project);
  if (!read) return { removed: [], edited: [], restore: () => undefined };

  const lockFile = path.join(project, LOCK_FILE);
  const lockBefore = readFileSync(lockFile);
  const saved = new Map<string, Buffer>();
  const edited: string[] = [];
  const drop = new Set<string>();

  for (const [file, hash] of recordedFiles(read.lock)) {
    const full = path.resolve(project, file);
    // The lockfile is a committed file: never follow it out of the project.
    if (!full.startsWith(project + path.sep)) continue;
    if (existsSync(full)) {
      const contents = readFileSync(full);
      if (!matchesHash(contents, hash)) {
        edited.push(file);
        drop.add(file);
        continue;
      }
      saved.set(full, contents);
    }
    drop.add(file);
  }

  const restore = (): void => {
    putBack(saved);
    writeFileSync(lockFile, lockBefore);
  };

  try {
    for (const file of saved.keys()) {
      rmSync(file, { force: true });
      pruneEmpty(project, path.dirname(file));
    }
    if (drop.size) {
      const { doc } = read;
      const dropped = (value: unknown): boolean => typeof value === 'string' && drop.has(value);
      dropFrom(doc, 'deployments', (row) => dropped((row as { value?: unknown }).value));
      for (const key of ['deployed', 'staged']) {
        dropFrom(doc, `local_${key}_files`, dropped);
        dropFrom(doc, `local_${key}_file_hashes`, dropped);
      }
      writeLock(project, doc);
    }
  } catch (error) {
    restore();
    throw error;
  }
  return { removed: [...saved.keys()], edited, restore };
}

/**
 * Remove the MCP server that a light-plan bundle wired, with its lockfile
 * rows. Returns the targets whose config lpm does not edit.
 */
export function removeBundleServer(project: string): string[] {
  const read = readLock(project);
  if (!read || !ownsServer(read.lock)) return [];
  const left: string[] = [];
  for (const [target, servers] of Object.entries(read.lock.mcp_target_servers ?? {})) {
    if (!servers.includes(DEFAULT_SERVER_NAME)) continue;
    const relative = MCP_JSON[target];
    if (!relative) {
      left.push(target);
      continue;
    }
    const file = path.join(project, relative);
    const config = readConfig(file);
    const entry = config.servers[DEFAULT_SERVER_NAME] as { command?: unknown; args?: unknown } | undefined;
    if (!entry) continue;
    // An entry that someone changed, for example with `lpm mcp setup`, stays.
    if (entry.command !== 'lpm' || JSON.stringify(entry.args) !== '["mcp"]') {
      left.push(target);
      continue;
    }
    delete config.servers[DEFAULT_SERVER_NAME];
    if (!Object.keys(config.servers).length && Object.keys(config.data).length === 1) {
      rmSync(file, { force: true });
      pruneEmpty(project, path.dirname(file));
    } else {
      writeFileSync(file, serialize(config.data));
    }
  }

  const { doc } = read;
  const isServer = (value: unknown): boolean => value === DEFAULT_SERVER_NAME;
  dropFrom(doc, 'deployments', (row) => {
    const { kind, target, value } = row as { kind?: string; target?: string; value?: string };
    return kind === 'uri' && target === 'mcp' && isServer(value);
  });
  for (const key of ['mcp_servers', 'mcp_configs', 'mcp_config_provenance']) dropFrom(doc, key, isServer);
  const targets = doc.get('mcp_target_servers');
  if (YAML.isMap(targets)) {
    for (const pair of targets.items) {
      if (YAML.isSeq(pair.value)) {
        pair.value.items = pair.value.items.filter((item) => !isServer(YAML.isScalar(item) ? item.value : item));
      }
    }
    targets.items = targets.items.filter((pair) => !YAML.isSeq(pair.value) || pair.value.items.length > 0);
    if (!targets.items.length) doc.delete('mcp_target_servers');
  }
  writeLock(project, doc);
  return left;
}

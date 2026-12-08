import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isMap, isScalar, parseDocument } from 'yaml';
import type { Document } from 'yaml';
import { buildBoard } from '../board/load.js';
import { boardRollups } from '../board/rollup.js';
import { parseConfigText } from '../config/schema.js';
import { BoardError } from '../errors.js';
import { readStarterTemplate, starterFilesFor } from '../instructions/instructions.js';
import { STARTER_HISTORY } from '../instructions/starter-history.js';
import type { BoardConfig, BoardTemplateRecord } from '../model/types.js';
import { writeFileAtomic } from '../storage/atomic.js';
import type { BoardPaths } from '../storage/paths.js';
import { CONFIG_FILE, LPM_DIR } from '../storage/paths.js';
import { CONTEXT_DIR, readContextTemplate, writeContextTemplate } from '../storage/templates.js';
import type { TemplateFolder } from '../storage/templates.js';
import { BOARD_MIGRATIONS, MigrationSkipped } from './board-migrations.js';
import { BUILTIN_TEMPLATES, builtinTemplatePath } from './board-template.js';
import { withBoardWrite } from './git-sync.js';

/**
 * Bringing a board up to the built-in templates of the installed light-plan.
 *
 * A board copies its config and its starter layouts from a built-in template
 * once, at `lpm init`. `lpm board update` brings the later changes of the
 * template to the board in three parts:
 *
 * - The config. Each migration in `board-migrations.ts` copies one change of
 *   the built-in template into `.lpm/config.yml`. A migration decides from the
 *   config whether the board needs the change.
 * - The starter layouts in `.lpm/templates/context/` and
 *   `.lpm/templates/review/`. A missing starter is added. A copy whose hash is
 *   a shipped version (`STARTER_HISTORY`) is replaced with the new starter. A
 *   copy with any other hash was edited by a person, and the update keeps it.
 * - The key `board_template`, which records the template name and the
 *   light-plan version.
 *
 * A migration that adds a status also drafts the status in the mapping of
 * each remote, through `draftStatus`. The engine does not know the trackers,
 * so the caller passes the drafter (`src/remote/board-update.ts`).
 *
 * `planBoardUpdate` reads and writes nothing. `applyBoardUpdate` plans again
 * under the board lock and refuses when that plan differs from the one that
 * the person confirmed. @see docs/board-updates.md
 */

/** Drafts the mapping of a new status for one remote. Returns null when it has no draft. */
export type StatusDrafter = (input: { config: BoardConfig; provider: string; status: string }) => unknown;

export interface BoardUpdateOptions {
  /** A built-in template to compare the board with, instead of the record or the detection. */
  template?: string;
  draftStatus?: StatusDrafter;
}

/** How the update chose the template: from the key `board_template`, from the issue types, or from `--template`. */
export type BoardTemplateSource = 'recorded' | 'detected' | 'option';

export interface ConfigChange {
  id: string;
  since: string;
  summary: string;
  steps: string[];
}

export interface SkippedChange {
  id: string;
  since: string;
  summary: string;
  reason: string;
}

export interface StarterChange {
  /** For example `context/feature` or `review/default`. */
  file: string;
  /** `add`: the board has no copy. `replace`: the copy is an older shipped starter. */
  action: 'add' | 'replace';
}

export interface RemoteDraft {
  remote: string;
  /** `remotes` for an active remote, `remotes_off` for a remote that is off. */
  key: 'remotes' | 'remotes_off';
  status: string;
  value: unknown;
}

export interface RollupPreview {
  id: string;
  title: string;
  from: string;
  to: string;
  assignee: string | null;
}

export interface BoardUpdatePlan {
  /** The built-in template that the board is compared with, or null when none is known. */
  template: string | null;
  source: BoardTemplateSource | null;
  /** Why no template is known, or null. */
  templateNote: string | null;
  /** The key `board_template` before the update. */
  recorded: BoardTemplateRecord | null;
  /** The installed light-plan version. */
  installed: string;
  config: ConfigChange[];
  skipped: SkippedChange[];
  starters: StarterChange[];
  /** The starters that a person edited. The update keeps them. */
  kept: string[];
  remotes: RemoteDraft[];
  /** The new statuses that a remote has no draft for, as `<remote>: <status>`. */
  gaps: string[];
  /** The parents that `lpm check --fix` moves after the update. The update does not move them. */
  rollups: RollupPreview[];
  /** True when the update changes the config or a starter. */
  changes: boolean;
  /** True when the update writes the key `board_template`. */
  record: boolean;
  /** The config text after the update. */
  configText: string;
}

export interface BoardUpdateResult {
  configWritten: boolean;
  startersWritten: string[];
}

// -- the package -------------------------------------------------------------

// Three levels up from src/core/operations (and dist/core/operations) is the
// package root. Keep in step with this file's depth, like board-template.ts.
const PACKAGE_JSON = new URL('../../../package.json', import.meta.url);

interface PackageJson {
  version?: string;
  homepage?: string;
  repository?: string | { url?: string };
}

function readPackage(): PackageJson {
  try {
    return JSON.parse(readFileSync(PACKAGE_JSON, 'utf8')) as PackageJson;
  } catch {
    return {};
  }
}

/** The installed light-plan version, from its package.json. */
export function lightPlanVersion(): string {
  return readPackage().version ?? '0.0.0';
}

/**
 * The address of `CHANGELOG.md` on the repository host. Built from the key
 * `repository` of package.json, for example
 * `https://github.com/<owner>/<repo>/blob/main/CHANGELOG.md`.
 */
export function releaseNotesUrl(): string {
  const pkg = readPackage();
  const raw = typeof pkg.repository === 'string' ? pkg.repository : (pkg.repository?.url ?? '');
  const base = raw.replace(/^git\+/, '').replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/');
  if (/^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(base)) return `${base}/blob/main/CHANGELOG.md`;
  return pkg.homepage ?? 'CHANGELOG.md in the light-plan package';
}

/** The hash that `STARTER_HISTORY` lists: SHA-256 of the text with LF line endings, 16 hex digits. */
export function starterHash(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex').slice(0, 16);
}

// -- the template ------------------------------------------------------------

function isBuiltin(name: string): boolean {
  return (BUILTIN_TEMPLATES as readonly string[]).includes(name);
}

function readShipped(name: string): { doc: Document; config: BoardConfig } {
  const text = readFileSync(builtinTemplatePath(name), 'utf8');
  const parsed = parseConfigText(text);
  if (!parsed.config) throw new BoardError(`The built-in template "${name}" does not validate`, parsed.errors);
  return { doc: parseDocument(text), config: parsed.config };
}

/**
 * The built-in template whose issue types the board has, or null. A template
 * matches when the board has at least two thirds of its issue types. When
 * several match, the one with the most matching types wins.
 */
export function detectBoardTemplate(config: BoardConfig): string | null {
  let best: string | null = null;
  let bestCount = 0;
  for (const name of BUILTIN_TEMPLATES) {
    const types = Object.keys(readShipped(name).config.issue_types);
    const count = types.filter((type) => config.issue_types[type]).length;
    if (count * 3 >= types.length * 2 && count > bestCount) {
      best = name;
      bestCount = count;
    }
  }
  return best;
}

function chooseTemplate(
  config: BoardConfig,
  option: string | undefined,
): Pick<BoardUpdatePlan, 'template' | 'source' | 'templateNote'> {
  if (option !== undefined) {
    if (!isBuiltin(option)) {
      throw new BoardError(`"${option}" is not a built-in template`, [
        `Built-in templates: ${BUILTIN_TEMPLATES.join(', ')}`,
      ]);
    }
    return { template: option, source: 'option', templateNote: null };
  }
  const recorded = config.board_template?.name;
  if (recorded !== undefined && isBuiltin(recorded)) {
    return { template: recorded, source: 'recorded', templateNote: null };
  }
  const detected = detectBoardTemplate(config);
  if (detected) return { template: detected, source: 'detected', templateNote: null };
  return {
    template: null,
    source: null,
    templateNote:
      recorded !== undefined
        ? `The board records the template "${recorded}", which is not a built-in template.`
        : 'The issue types of the board match no built-in template.',
  };
}

// -- the config --------------------------------------------------------------

/**
 * The yaml text of `doc`. A file that writes its flow lists as `[ a, b ]`
 * keeps the spaces, so that the update changes only the lines it means to.
 */
const stringify = (doc: Document, padded = false): string =>
  doc.toString({ lineWidth: 0, flowCollectionPadding: padded });

/** True when most flow lists of the text have a space inside the brackets. */
function usesPaddedFlows(text: string): boolean {
  return (text.match(/\[ [^\s\]]/g)?.length ?? 0) > (text.match(/\[[^\s\]]/g)?.length ?? 0);
}

const RECORD_COMMENT =
  '# The built-in template that this board started from, and the light-plan\n' +
  '# version whose template changes the board holds. `lpm board update` reads\n' +
  '# this key and offers the changes of newer versions.\n';

/** A top-level `board_template:` block, with its indented lines. */
const RECORD_BLOCK = /^board_template:[^\n]*\n(?:[ \t]+[^\n]*\n?)*/m;

/**
 * The config text without the key `board_template`. The block that
 * `configWithBoardTemplate` appended goes with its comment and the blank line
 * before it. A block that a person wrote goes alone. No other line changes.
 */
export function configWithoutBoardTemplate(text: string): string {
  const block = RECORD_BLOCK.exec(text);
  if (!block) return text;
  let start = block.index;
  const end = block.index + block[0].length;
  // The comment that `configWithBoardTemplate` wrote, and the blank line before it.
  if (text.slice(0, start).endsWith(RECORD_COMMENT)) {
    start -= RECORD_COMMENT.length;
    if (text.slice(0, start).endsWith('\n\n')) start -= 1;
  }
  return text.slice(0, start) + text.slice(end);
}

/**
 * The config text with the key `board_template` set to `record`. A block that
 * the text has already is replaced in place. Otherwise the block is appended,
 * with its comment. No other line changes.
 */
export function configWithBoardTemplate(text: string, record: BoardTemplateRecord): string {
  const block = `board_template:\n  name: ${record.name}\n  version: ${record.version}\n`;
  if (RECORD_BLOCK.test(text)) return text.replace(RECORD_BLOCK, block);
  return `${text}${text.endsWith('\n') ? '' : '\n'}\n${RECORD_COMMENT}${block}`;
}

/** Run the migrations of `template` on `doc`. Each migration is kept whole or dropped. */
function migrate(
  doc: Document,
  config: BoardConfig,
  template: string,
  padded: boolean,
): { doc: Document; config: BoardConfig; changes: ConfigChange[]; skipped: SkippedChange[] } {
  const shipped = readShipped(template);
  const changes: ConfigChange[] = [];
  const skipped: SkippedChange[] = [];
  for (const migration of BOARD_MIGRATIONS) {
    if (!migration.templates.includes(template)) continue;
    const { id, since, summary } = migration;
    const copy = doc.clone();
    let steps: string[];
    try {
      steps = migration.apply({ doc: copy, config, shipped: shipped.doc, shippedConfig: shipped.config });
    } catch (error) {
      if (!(error instanceof MigrationSkipped)) throw error;
      skipped.push({ id, since, summary, reason: error.message });
      continue;
    }
    if (!steps.length) continue;
    const parsed = parseConfigText(stringify(copy, padded));
    if (!parsed.config) {
      skipped.push({ id, since, summary, reason: `The config would not validate: ${parsed.errors[0] ?? 'unknown error'}` });
      continue;
    }
    doc = copy;
    config = parsed.config;
    changes.push({ id, since, summary, steps });
  }
  return { doc, config, changes, skipped };
}

/** Draft the mapping of each new status in every remote, active or off. */
function draftRemotes(
  doc: Document,
  config: BoardConfig,
  statuses: string[],
  draftStatus: StatusDrafter | undefined,
): { remotes: RemoteDraft[]; gaps: string[] } {
  const remotes: RemoteDraft[] = [];
  const gaps: string[] = [];
  if (!statuses.length) return { remotes, gaps };
  for (const key of ['remotes', 'remotes_off'] as const) {
    const block = doc.get(key, true);
    if (!isMap(block)) continue;
    for (const pair of block.items) {
      const remote = String(isScalar(pair.key) ? pair.key.value : pair.key);
      if (!isMap(pair.value)) continue;
      const provider = String(pair.value.get('provider') ?? '');
      const mapping = doc.getIn([key, remote, 'mapping', 'statuses'], true);
      if (!isMap(mapping)) continue;
      for (const status of statuses) {
        if (mapping.has(status)) continue;
        const value = draftStatus?.({ config, provider, status }) ?? null;
        if (value === null || value === undefined) {
          gaps.push(`${remote}: ${status}`);
          continue;
        }
        mapping.set(status, doc.createNode(value));
        remotes.push({ remote, key, status, value });
      }
    }
  }
  return { remotes, gaps };
}

// -- the starters ------------------------------------------------------------

function starterLabel(folder: TemplateFolder, name: string): string {
  return `${folder}/${name}`;
}

function planStarters(paths: BoardPaths, config: BoardConfig): { starters: StarterChange[]; kept: string[] } {
  const starters: StarterChange[] = [];
  const kept: string[] = [];
  for (const { folder, name } of starterFilesFor(config)) {
    const starter = readStarterTemplate(name, folder);
    if (starter === null) continue;
    const file = starterLabel(folder, name);
    const copy = readContextTemplate(paths, name, folder);
    if (copy === null) {
      starters.push({ file, action: 'add' });
      continue;
    }
    const hash = starterHash(copy);
    if (hash === starterHash(starter)) continue;
    if ((STARTER_HISTORY[file] ?? []).includes(hash)) starters.push({ file, action: 'replace' });
    else kept.push(file);
  }
  return { starters, kept };
}

// -- the plan ----------------------------------------------------------------

/** What `lpm board update` would change on this board. Reads the board and writes nothing. */
export function planBoardUpdate(paths: BoardPaths, options: BoardUpdateOptions = {}): BoardUpdatePlan {
  const text = readFileSync(paths.configPath, 'utf8');
  const parsed = parseConfigText(text);
  if (!parsed.config) {
    throw new BoardError(`${LPM_DIR}/${CONFIG_FILE} does not validate, so the board cannot be updated`, parsed.errors);
  }
  const original = parsed.config;
  const installed = lightPlanVersion();
  const chosen = chooseTemplate(original, options.template);

  const padded = usesPaddedFlows(text);
  let doc: Document = parseDocument(text);
  let config = original;
  let changes: ConfigChange[] = [];
  let skipped: SkippedChange[] = [];
  if (chosen.template) {
    ({ doc, config, changes, skipped } = migrate(doc, config, chosen.template, padded));
  }

  const added = config.statuses.map((status) => status.id).filter((id) => !original.statuses.some((status) => status.id === id));
  const { remotes, gaps } = draftRemotes(doc, config, added, options.draftStatus);

  let configText = changes.length || remotes.length ? stringify(doc, padded) : text;
  const recorded = original.board_template;
  const record =
    chosen.template !== null && (recorded?.name !== chosen.template || recorded?.version !== installed);
  if (record) configText = configWithBoardTemplate(configText, { name: chosen.template!, version: installed });
  const after = parseConfigText(configText);
  if (!after.config) {
    throw new BoardError(`The updated ${LPM_DIR}/${CONFIG_FILE} would not validate`, after.errors);
  }
  config = after.config;

  const { starters, kept } = planStarters(paths, config);

  const rollups: RollupPreview[] = changes.length
    ? boardRollups(buildBoard(paths, config)).map(({ issue, from, to }) => ({
        id: issue.id,
        title: issue.title,
        from,
        to,
        assignee: issue.assignee ?? null,
      }))
    : [];

  return {
    ...chosen,
    recorded,
    installed,
    config: changes,
    skipped,
    starters,
    kept,
    remotes,
    gaps,
    rollups,
    changes: changes.length > 0 || remotes.length > 0 || starters.length > 0,
    record,
    configText,
  };
}

/** The parts of a plan that must not change between the preview and the write. */
function fingerprint(plan: BoardUpdatePlan): string {
  return JSON.stringify([plan.template, plan.configText, plan.starters]);
}

/**
 * Write the update that `plan` describes. The update is planned again under
 * the board lock. When that plan differs from `plan`, because somebody changed
 * the board after the preview, nothing is written.
 */
export function applyBoardUpdate(
  paths: BoardPaths,
  plan: BoardUpdatePlan,
  options: BoardUpdateOptions = {},
): BoardUpdateResult {
  const what = plan.template
    ? `update the board to the ${plan.template} template of light-plan ${plan.installed}`
    : `update the starter layouts to light-plan ${plan.installed}`;
  return withBoardWrite(paths, what, () => {
    const fresh = planBoardUpdate(paths, { ...options, ...(plan.source === 'option' && plan.template ? { template: plan.template } : {}) });
    if (fingerprint(fresh) !== fingerprint(plan)) {
      throw new BoardError('The board changed after the update was planned, so nothing was written', [
        'Run `lpm board update` again to see the new plan.',
      ]);
    }
    const configWritten = fresh.configText !== readFileSync(paths.configPath, 'utf8');
    if (configWritten) writeFileAtomic(paths.configPath, fresh.configText);
    const startersWritten: string[] = [];
    for (const { file } of fresh.starters) {
      const [folder, name] = file.split('/') as [TemplateFolder, string];
      const text = readStarterTemplate(name, folder ?? CONTEXT_DIR);
      if (text === null) continue;
      writeContextTemplate(paths, name, text, true, folder);
      startersWritten.push(file);
    }
    return { configWritten, startersWritten };
  });
}

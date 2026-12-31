import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkBranch } from '../../shared/work-branch.js';
import type { LoadedBoard } from '../board/load.js';
import { findIssue, isReviewUnit } from '../board/query.js';
import { isGatedType } from '../config/lookup.js';
import { BoardError } from '../errors.js';
import type { BoardConfig, Issue } from '../model/types.js';
import type { BoardPaths } from '../storage/paths.js';
import { displayPath } from '../storage/paths.js';
import type { TemplateFolder } from '../storage/templates.js';
import {
  CONTEXT_DIR,
  DEFAULT_TEMPLATE,
  REVIEW_DIR,
  contextTemplatePath,
  listContextTemplates,
  readContextTemplate,
  writeContextTemplate,
} from '../storage/templates.js';
import type { TemplateFinding } from './analyze.js';
import { analyzeTemplate } from './analyze.js';
import { BUILTIN_CONTEXT_TEMPLATE, BUILTIN_REVIEW_TEMPLATE } from './builtin.js';
import type { ConditionView, ContextOptions, WorkspaceActionView } from './context.js';
import { buildContext } from './context.js';
import { renderTemplate } from './template.js';

/**
 * A working brief: everything an agent or a developer needs to pick one issue
 * up, as one piece of markdown they can paste into a prompt.
 *
 * Read-only, and derived entirely from the board plus the config — assembling
 * context is reporting, like `board/tasks.ts`, not planning. The CLI and the
 * MCP server are thin printers over `buildInstructions`, so `lpm instructions
 * LP-12` and `get_instructions { id: "LP-12" }` hand out the same text.
 */

/** Where the layout that produced a brief came from. */
export interface TemplateSource {
  kind: 'builtin' | 'board' | 'file';
  /** `built-in`, a template name, or a path. */
  name: string;
  /** The file it was read from, relative to the board root. Null for built-in. */
  path: string | null;
  text: string;
}

export interface InstructionsOptions extends ContextOptions {
  // `stage` (from ContextOptions) overrides the stage that `stageOf` derives.
  /**
   * Override the layout: a template name in `.lpm/templates/context`, or a path
   * to a markdown file anywhere.
   */
  template?: string;
  /**
   * Render a template the safety check refused. Only ever set this from a flag
   * the person at the keyboard typed — never for an agent, and never for input
   * that arrived with somebody else's board.
   */
  allowUnsafe?: boolean;
}

export interface Instructions {
  issue: Issue;
  /**
   * `review` when the issue is a gated parent offered for review, else `work`.
   * It decides which folder the layout comes from. @see docs/reviews.md
   */
  stage: 'work' | 'review';
  source: TemplateSource;
  text: string;
  /** Everything the template asked for that the board could not answer. */
  warnings: string[];
  /** What the safety check saw in the layout that produced this. */
  findings: TemplateFinding[];
}

// Three levels up from src/core/instructions (and dist/core/instructions) is
// the package root, where the starter templates ship. Keep in step with this
// file's depth, exactly like `operations/init.ts` and `agent/assets.ts`.
const STARTER_ROOT = fileURLToPath(new URL('../../../templates/', import.meta.url));

function starterDir(folder: TemplateFolder): string {
  return path.join(STARTER_ROOT, folder);
}

/** Starter templates the package ships, by name. */
export function starterTemplateNames(folder: TemplateFolder = CONTEXT_DIR): string[] {
  try {
    return readdirSync(starterDir(folder))
      .filter((name) => name.endsWith('.md'))
      .map((name) => name.slice(0, -'.md'.length))
      .sort();
  } catch {
    return [];
  }
}

export function readStarterTemplate(name: string, folder: TemplateFolder = CONTEXT_DIR): string | null {
  try {
    return readFileSync(path.join(starterDir(folder), `${name}.md`), 'utf8');
  } catch {
    return null;
  }
}

/**
 * Write the starter templates a board's config can actually use: one per
 * declared issue type that has a starter, plus `default.md` for the rest.
 *
 * A board with a gated type (`rollup: review`) also gets the review starters in
 * `.lpm/templates/review/`: `default.md` and one per gated type that has a
 * starter. They are reported as `review/<name>`.
 *
 * Nothing is overwritten without `force` — a layout somebody has edited is
 * worth more than the starter it grew from. Returns what it wrote and what it
 * left alone.
 */
export function installContextTemplates(
  paths: BoardPaths,
  config: BoardConfig,
  options: { force?: boolean } = {},
): { written: string[]; skipped: string[] } {
  const written: string[] = [];
  const skipped: string[] = [];
  for (const { folder, name } of starterFilesFor(config)) {
    const text = readStarterTemplate(name, folder);
    if (text === null) continue;
    const label = folder === CONTEXT_DIR ? name : `${folder}/${name}`;
    if (writeContextTemplate(paths, name, text, options.force, folder)) written.push(label);
    else skipped.push(label);
  }
  return { written, skipped };
}

/**
 * The starter layouts that a board with `config` gets: `default` and one for
 * each issue type in `context/`, and, when an issue type sets
 * `rollup: review`, `default` and one for each gated type in `review/`. Only
 * the names that the package ships a starter for. `installContextTemplates`
 * and `lpm board update` read this list.
 */
export function starterFilesFor(config: BoardConfig): Array<{ folder: TemplateFolder; name: string }> {
  const files: Array<{ folder: TemplateFolder; name: string }> = [];
  const add = (folder: TemplateFolder, types: string[]): void => {
    const available = new Set(starterTemplateNames(folder));
    for (const name of [DEFAULT_TEMPLATE, ...types]) {
      if (available.has(name)) files.push({ folder, name });
    }
  };
  add(CONTEXT_DIR, Object.keys(config.issue_types));
  const gated = Object.keys(config.issue_types).filter((type) => isGatedType(config, type));
  if (gated.length) add(REVIEW_DIR, gated);
  return files;
}

function fromBoard(
  paths: BoardPaths,
  name: string,
  folder: TemplateFolder = CONTEXT_DIR,
): TemplateSource | null {
  const text = readContextTemplate(paths, name, folder);
  if (text === null) return null;
  return {
    kind: 'board',
    name: folder === CONTEXT_DIR ? name : `${folder}/${name}`,
    path: displayPath(paths, contextTemplatePath(paths, name, folder)),
    text,
  };
}

function fromFile(file: string): TemplateSource | null {
  const resolved = path.resolve(file);
  if (!existsSync(resolved)) return null;
  try {
    return { kind: 'file', name: resolved, path: resolved, text: readFileSync(resolved, 'utf8') };
  } catch {
    return null;
  }
}

/**
 * Which layout an issue of this type gets: the board's template for the type,
 * then the board's `default`, then the built-in one. An override is taken as a
 * template name first and as a path second, so `--template user_story` means
 * the board's, not a file that happens to be called that.
 *
 * A review brief (`stage: 'review'`) reads `.lpm/templates/review/` instead of
 * `.lpm/templates/context/`, and falls back to the built-in review layout. An
 * override names a layout in the review folder first, then in the context
 * folder. @see docs/reviews.md
 */
export function resolveContextTemplate(
  paths: BoardPaths,
  type: string,
  override?: string,
  stage: 'work' | 'review' = 'work',
): TemplateSource {
  if (override) {
    const name = override.replace(/\.md$/, '');
    const named =
      (stage === 'review' ? fromBoard(paths, name, REVIEW_DIR) : null) ?? fromBoard(paths, name);
    if (named) return named;
    const file = fromFile(override);
    if (file) return file;

    const available = listContextTemplates(paths);
    throw new BoardError(`No context template "${override}"`, [
      available.length
        ? `This board has: ${available.join(', ')}.`
        : `This board has none yet — run \`lpm instructions --init\` to write the starters.`,
      'A --template is a name in .lpm/templates/context, or a path to a markdown file.',
    ]);
  }

  if (stage === 'review') {
    return (
      (type ? fromBoard(paths, type, REVIEW_DIR) : null) ??
      fromBoard(paths, DEFAULT_TEMPLATE, REVIEW_DIR) ?? {
        kind: 'builtin',
        name: 'built-in review',
        path: null,
        text: BUILTIN_REVIEW_TEMPLATE,
      }
    );
  }

  return (
    (type ? fromBoard(paths, type) : null) ??
    fromBoard(paths, DEFAULT_TEMPLATE) ?? {
      kind: 'builtin',
      name: 'built-in',
      path: null,
      text: BUILTIN_CONTEXT_TEMPLATE,
    }
  );
}

/**
 * Which brief an issue gets: `review` for a gated parent offered for review, or
 * claimed for one, else `work`. The resolver decides it, so the CLI, MCP and
 * `lpm queue agent` hand out the same brief.
 */
export function stageOf(board: LoadedBoard, issue: Issue): 'work' | 'review' {
  return isReviewUnit(board, issue) ? 'review' : 'work';
}

/** Resolve an issue by id, case-insensitively, or say so usefully. */
export function requireIssueFor(board: LoadedBoard, id: string): Issue {
  const issue = findIssue(board, id);
  if (!issue) {
    throw new BoardError(`No issue with id "${id}"`, [
      `Ids on this board look like ${board.config.key_prefix}-1.`,
    ]);
  }
  return issue;
}

/** The brief for one issue. */
export function buildInstructions(
  board: LoadedBoard,
  issue: Issue,
  options: InstructionsOptions = {},
): Instructions {
  const stage = options.stage ?? stageOf(board, issue);
  const source = resolveContextTemplate(board.paths, issue.type, options.template, stage);
  const context = buildContext(board, issue, { ...options, stage });
  const { text, warnings, findings } = renderTemplate(source.text, context, {
    name: source.path ?? `the ${source.name} template`,
    allowUnsafe: options.allowUnsafe,
  });
  // A board can have layouts of its own, written before these values existed. The
  // agent must know them, so the brief says them in any case.
  const uses = (value: string): boolean => new RegExp(`<%(?:(?!%>)[\\s\\S])*\\b${value}\\b`).test(source.text);
  const added: string[] = [];
  if (context.work_branch && !uses('work_branch')) added.push(branchLine(context.work_branch));
  if (context.conditions.length && !uses('conditions')) added.push(conditionsSection(issue.id, context.conditions));
  if (context.workspace_actions.length && !uses('workspace_actions')) {
    added.push(workspaceActionsSection(context.workspace_actions));
  }
  return {
    issue,
    stage,
    source,
    text: added.length ? `${[text.trimEnd(), ...added].join('\n\n')}\n` : text,
    warnings,
    findings,
  };
}

/** The line of a brief that names the work branch. The starter layouts print the same line. */
function branchLine(branch: WorkBranch): string {
  return `Branch: \`${branch.name}\`, from \`${branch.base}\``;
}

/** The part of a brief that lists the actions with `run_in: workspace`. @see docs/actions.md */
function workspaceActionsSection(actions: readonly WorkspaceActionView[]): string {
  return [
    '## Actions to run in your workspace',
    '',
    'These actions run in the folder where you work, and nothing fires them for you.',
    'When the trigger of an action holds and your work is ready for it, run its command',
    'from that folder. Each action fires one time.',
    '',
    ...actions.map(({ title, trigger, command, approved }) =>
      `- **${title}**, ${trigger}: \`${command}\`.${approved ? '' : ' A person must approve this command first.'}`,
    ),
  ].join('\n');
}

/** The part of a brief that lists the completion conditions. @see docs/conditions.md */
function conditionsSection(id: string, conditions: readonly ConditionView[]): string {
  return [
    `## What must pass before ${id} closes`,
    '',
    `\`lpm task done ${id}\` and the MCP tool \`finish_task\` run these conditions. ${id}`,
    'closes only when all of them pass.',
    '',
    ...conditions.map(({ id: name, title, requires, approved }) => {
      const label = title === name ? `**${name}**` : `**${name}** (${title})`;
      return `- ${label}: ${requires}.${approved ? '' : ' A person must approve this command first.'}`;
    }),
    '',
    `Check them during the work with \`lpm conditions check ${id}\` or the MCP tool`,
    '`check_conditions`. If a condition is wrong or cannot pass, flag the issue and say',
    'why. Do not change the condition, and do not change a file only to satisfy it.',
  ].join('\n');
}

/** One template's safety report, without rendering anything. */
export interface TemplateAudit {
  source: TemplateSource;
  findings: TemplateFinding[];
  /** Set when the template will not even parse. */
  error: string | null;
}

/**
 * Read every layout this board would use and report what is in them.
 *
 * The point of doing this per *type* rather than per file is that it answers
 * the question that matters — "what will actually run when somebody asks for a
 * brief?" — and it covers the built-in layout, which is not a file at all.
 */
export function auditContextTemplates(board: LoadedBoard): TemplateAudit[] {
  const types = Object.keys(board.config.issue_types);
  const audits: TemplateAudit[] = [];
  const seen = new Set<string>();

  const audit = (source: TemplateSource, key: string): void => {
    if (seen.has(key)) return;
    seen.add(key);
    try {
      audits.push({ source, findings: analyzeTemplate(source.text).findings, error: null });
    } catch (error) {
      audits.push({ source, findings: [], error: (error as Error).message });
    }
  };

  for (const type of types) {
    const source = resolveContextTemplate(board.paths, type);
    audit(source, source.path ?? 'builtin');
  }
  // The review layouts a gated type resolves to, the built-in one included.
  for (const type of types.filter((name) => isGatedType(board.config, name))) {
    const source = resolveContextTemplate(board.paths, type, undefined, 'review');
    audit(source, source.path ?? 'builtin-review');
  }

  // Templates no type resolves to are still on disk and still reachable with
  // --template, so a report that skipped them would be telling half the story.
  for (const name of listContextTemplates(board.paths)) {
    const source = resolveContextTemplate(board.paths, '', name);
    audit(source, source.path ?? name);
  }
  for (const name of listContextTemplates(board.paths, REVIEW_DIR)) {
    const source = fromBoard(board.paths, name, REVIEW_DIR);
    if (source) audit(source, source.path ?? `${REVIEW_DIR}/${name}`);
  }

  return audits;
}

/** The same, from an id — what both front ends actually call. */
export function instructionsFor(
  board: LoadedBoard,
  id: string,
  options: InstructionsOptions = {},
): Instructions {
  return buildInstructions(board, requireIssueFor(board, id), options);
}

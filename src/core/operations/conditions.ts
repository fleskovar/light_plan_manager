import { realpathSync } from 'node:fs';
import path from 'node:path';
import type {
  CompletionRecord,
  ConditionBaseline,
  ConditionDef,
  ConditionDto,
  ConditionInputDto,
  ConditionOutcomeDto,
  ConditionReportDto,
} from '../../shared/conditions.js';
import {
  DELETED_DIGEST,
  baselineToRecord,
  completionToRecord,
  conditionToRecord,
  describeCondition,
  isCompletionRecord,
  neededNumber,
  parseBaseline,
  parseCondition,
} from '../../shared/conditions.js';
import { matcher } from '../../shared/glob.js';
import { hasConditions, isGatedIssue, isUnverified, isUnverifiedIn, unverifiedIssues } from '../board/conditions.js';
import type { LoadedBoard } from '../board/load.js';
import { loadBoard } from '../board/load.js';
import { findIssue, isReviewUnit } from '../board/query.js';
import {
  isActiveStatus,
  isTerminalStatus,
  reviewWaitStatusId,
  reviewWorkStatusId,
  startStatusId,
  terminalStatusId,
} from '../config/lookup.js';
import { BoardError, ConditionsNotReadyError, ConflictError } from '../errors.js';
import type { Issue } from '../model/types.js';
import { appendActivityEntry } from '../storage/activity.js';
import { samePath } from '../storage/central.js';
import type { ConditionFile } from '../storage/conditions.js';
import { conditionsFilePath, readConditionFile, writeConditionFile } from '../storage/conditions.js';
import { nowIso } from '../storage/document.js';
import { gitDifferences, gitHasTree, gitHead, gitMainWorktree, gitTopLevel } from '../storage/git.js';
import { LPM_DIR, displayPath } from '../storage/paths.js';
import type { BoardPaths } from '../storage/paths.js';
import { actionAuthor, approveCommands, isCommandApproved } from './actions.js';
import type { ClaimInput, ClaimResult } from './claim.js';
import { claimIssue } from './claim.js';
import { addComment } from './comment.js';
import type { MoveResult } from './move.js';
import { moveNode } from './move.js';
import { assertReviewClosable } from './review.js';
import { propagateStatus } from './rollup.js';
import { runCommand } from './run-command.js';
import { boardWrite, writeDocument } from './shared.js';

/**
 * Completion conditions: writing them, taking the baseline, running them, and
 * closing an issue on the strength of the result.
 *
 * Two folders matter. The board holds the conditions, the baseline and the
 * record. The **workspace** is where the files change and the commands run. They
 * differ when a git worktree uses the board of the main checkout.
 *
 * A command can take minutes, so no function here holds the board lock while
 * one runs. Each write reads `_conditions.md` again under the lock first.
 *
 * A command runs only when a person approved its text on this computer. The
 * approvals are the ones of actions (`approved_commands` in `.lpm/local.json`).
 * @see docs/conditions.md
 */
export interface ConditionRunOptions {
  /** The folder where the files change and the commands run. Defaults to `defaultWorkspace(board.paths)`. */
  workspace?: string;
  /** Who the baseline or the record names. Defaults to the resource of this checkout, else the git identity. */
  by?: string;
  /** Called before a command starts, so that a front end can say what it waits for. */
  onStart?: (condition: ConditionDef, issue: Issue) => void;
}

/**
 * The workspace of a command that runs in `cwd`: the git worktree when `cwd` is
 * in one that uses this board, else the project folder of the board.
 *
 * A worktree can use a board in two ways: through `lpm worktree link`, or
 * because it is a folder below the main checkout. `paths.root` is the main
 * checkout in both cases, and the work is not there.
 */
export function defaultWorkspace(paths: BoardPaths, cwd: string = process.cwd()): string {
  if (paths.linkedFrom) return paths.linkedFrom;
  const top = gitTopLevel(cwd);
  if (!top) return paths.root;
  const main = gitMainWorktree(cwd);
  const project = gitTopLevel(paths.root);
  if (!main || !project || samePath(top, main) || !samePath(main, project)) return paths.root;
  // The project can be a folder inside the repository. git answers with real paths.
  const inside = path.relative(real(main), real(paths.root));
  return inside.startsWith('..') ? paths.root : path.join(top, inside);
}

function real(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return path.resolve(folder);
  }
}

function requireIssue(board: LoadedBoard, id: string): Issue {
  const issue = findIssue(board, id);
  if (!issue) throw new BoardError(`No issue with id "${id}"`, ['Only an issue can have conditions.']);
  return issue;
}

function hasChildren(board: LoadedBoard, id: string): boolean {
  return board.issues.some((issue) => issue.parentId === id);
}

function reload(board: LoadedBoard): LoadedBoard {
  return loadBoard(board.paths, board.cache ? { cache: board.cache } : undefined);
}

// -- reading -----------------------------------------------------------------

interface HeldCondition {
  /** The id of the entry, or its position when it has none. */
  id: string;
  condition: ConditionDef | null;
  problems: string[];
}

function parseAll(board: LoadedBoard, file: ConditionFile): HeldCondition[] {
  const seen = new Set<string>();
  return file.raw.map((raw, index) => {
    const { condition, problems } = parseCondition(raw, board.config.conditions);
    const id = condition?.id ?? idOf(raw) ?? `entry ${index + 1}`;
    const found = [...problems];
    if (seen.has(id)) found.push(`Another condition has the id "${id}".`);
    seen.add(id);
    return { id, condition, problems: found };
  });
}

function idOf(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const { id, use } = raw as Record<string, unknown>;
  const found = id ?? use;
  return typeof found === 'string' && found.trim() ? found.trim() : null;
}

/** The conditions of one issue, for a list. */
export interface IssueConditions {
  issue: Issue;
  conditions: ConditionDto[];
  baseline: ConditionBaseline | null;
  hasRecord: boolean;
  /** Problems with the file itself. */
  problems: string[];
}

/** The conditions of an issue, or null when it has none. Runs nothing. */
export function readIssueConditions(board: LoadedBoard, issue: Issue): IssueConditions | null {
  const file = readConditionFile(issue.dir);
  if (!file || (!file.raw.length && !file.error)) return null;
  const conditions = parseAll(board, file).map(
    ({ id, condition, problems }): ConditionDto => ({
      id,
      title: condition?.title ?? id,
      kind: condition?.kind ?? 'command',
      use: condition?.use ?? null,
      requires: condition ? describeCondition(condition) : 'the condition cannot be read',
      run: condition?.run ?? null,
      approved: !condition?.run || isCommandApproved(board, condition.run),
      problems,
    }),
  );
  return {
    issue,
    conditions,
    baseline: parseBaseline(file.baseline),
    hasRecord: isCompletionRecord(file.record),
    problems: file.error ? [file.error] : [],
  };
}

/** The file of an issue, or an empty one. A file that does not parse is refused rather than overwritten. */
function requireFile(board: LoadedBoard, issue: Issue): ConditionFile {
  const file = readConditionFile(issue.dir) ?? {
    raw: [],
    baseline: undefined,
    record: undefined,
    body: '',
    error: null,
  };
  if (file.error) {
    throw new ConditionsNotReadyError(`The conditions of ${issue.id} cannot be read`, [
      file.error,
      `Correct ${displayPath(board.paths, conditionsFilePath(issue.dir))} by hand, then try again.`,
    ]);
  }
  return file;
}

// -- writing the definitions -------------------------------------------------

export interface SaveConditionOptions {
  /** `create` refuses an id that the issue already has. `update` refuses an id that it does not have. */
  as: 'create' | 'update';
  /** Approve the command on this computer. The CLI passes true, because a person typed it. The MCP tools pass false. */
  approve?: boolean;
  /**
   * Refuse the change when the issue has a baseline. The MCP tools pass true,
   * so that the agent that does the work cannot weaken its own goal by accident.
   */
  beforeStart?: boolean;
}

export interface SaveConditionResult {
  issue: Issue;
  condition: ConditionDef;
  approved: boolean;
  /** True when the condition compares with the start, and the baseline of the issue does not hold its number. */
  missingStart: boolean;
}

function requireEditable(board: LoadedBoard, issue: Issue, file: ConditionFile, beforeStart?: boolean): void {
  if (issue.status === terminalStatusId(board.config)) {
    throw new BoardError(`${issue.id} is already "${issue.status}"`, [
      'Reopen it first, then change its conditions.',
    ]);
  }
  if (beforeStart && parseBaseline(file.baseline)) {
    throw new BoardError(`The work on ${issue.id} has started, so its conditions are fixed`, [
      'If a condition is wrong, say so with `flag_issue`. A person can change it with `lpm conditions`.',
    ]);
  }
}

/** Add a condition to an issue, or replace one. */
export function saveCondition(
  board: LoadedBoard,
  issueId: string,
  input: ConditionInputDto,
  options: SaveConditionOptions,
): SaveConditionResult {
  const issue = requireIssue(board, issueId);
  const record = conditionToRecord(input);
  const { condition, problems } = parseCondition(record, board.config.conditions);
  if (!condition || problems.length) throw new BoardError('The condition is not valid', problems);

  const waits = reviewWaitStatusId(board.config) !== null && reviewWorkStatusId(board.config) !== null;
  if (!waits && hasChildren(board, issue.id) && isGatedIfConditioned(board, issue)) {
    throw new BoardError(`${issue.id} has issues inside it, and this board has no review statuses`, [
      'A parent with conditions waits for a review when its children are finished.',
      'Run `lpm board update`, or add the two review statuses by hand. See docs/reviews.md.',
    ]);
  }

  const baseline = boardWrite(board, `${options.as === 'create' ? 'add' : 'change'} condition ${condition.id} of ${issue.id}`, () => {
    const file = requireFile(board, issue);
    requireEditable(board, issue, file, options.beforeStart);
    const index = file.raw.findIndex((raw) => idOf(raw) === condition.id);
    if (options.as === 'create' && index >= 0) {
      throw new BoardError(`${issue.id} already has a condition "${condition.id}"`, [
        'Choose another id, or remove the existing condition first.',
      ]);
    }
    if (options.as === 'update' && index < 0) throw noCondition(issue, condition.id, file);
    if (index >= 0) file.raw[index] = record;
    else file.raw.push(record);
    writeConditionFile(issue.dir, { ...file, record: undefined });
    return parseBaseline(file.baseline);
  });

  if (options.approve && condition.run) approveCommands(board, [condition.run]);
  return {
    issue,
    condition,
    approved: !condition.run || isCommandApproved(board, condition.run),
    missingStart: baseline !== null && condition.increasesBy !== null && baseline.numbers[condition.id] === undefined,
  };
}

/** True when conditions on this issue would gate it. The issue may have none yet. */
function isGatedIfConditioned(board: LoadedBoard, issue: Issue): boolean {
  const conditions = new Map(board.conditions);
  conditions.set(issue.id, { count: 1, hasBaseline: false, hasRecord: false });
  return isGatedIssue({ ...board, conditions }, issue.id);
}

function noCondition(issue: Issue, conditionId: string, file: ConditionFile): BoardError {
  const ids = file.raw.map(idOf).filter((id): id is string => id !== null);
  return new BoardError(`${issue.id} has no condition "${conditionId}"`, [
    ids.length ? `Its conditions: ${ids.join(', ')}` : 'It has no conditions.',
  ]);
}

/** Remove one condition. The baseline goes with the last one. */
export function removeCondition(
  board: LoadedBoard,
  issueId: string,
  conditionId: string,
  options: { beforeStart?: boolean } = {},
): Issue {
  const issue = requireIssue(board, issueId);
  return boardWrite(board, `remove condition ${conditionId} of ${issue.id}`, () => {
    const file = requireFile(board, issue);
    requireEditable(board, issue, file, options.beforeStart);
    const index = file.raw.findIndex((raw) => idOf(raw) === conditionId);
    if (index < 0) throw noCondition(issue, conditionId, file);
    file.raw.splice(index, 1);
    writeConditionFile(issue.dir, file.raw.length ? file : { ...file, baseline: undefined, record: undefined });
    return issue;
  });
}

export interface ApprovedCondition {
  issue: string;
  condition: string;
  run: string;
}

/**
 * Approve the commands of one condition, of every condition of one issue, or of
 * every condition on the board. Returns the commands, so that a front end can
 * print each one that a person has now allowed to run.
 */
export function approveConditions(board: LoadedBoard, issueId?: string, conditionId?: string): ApprovedCondition[] {
  const issues = issueId
    ? [requireIssue(board, issueId)]
    : board.issues.filter((issue) => hasConditions(board, issue.id));
  const found: ApprovedCondition[] = [];
  for (const issue of issues) {
    const file = requireFile(board, issue);
    const held = parseAll(board, file);
    if (conditionId && !held.some((entry) => entry.id === conditionId)) throw noCondition(issue, conditionId, file);
    for (const { id, condition } of held) {
      if (!condition?.run || (conditionId && id !== conditionId)) continue;
      found.push({ issue: issue.id, condition: id, run: condition.run });
    }
  }
  approveCommands(board, found.map((entry) => entry.run));
  return found;
}

// -- the start ---------------------------------------------------------------

/** Refuse conditions that cannot run here: a mistake in a definition, or a command that nobody approved. */
function requireReady(board: LoadedBoard, issue: Issue, held: HeldCondition[]): ConditionDef[] {
  const broken = held.filter((entry) => entry.problems.length);
  if (broken.length) {
    throw new ConditionsNotReadyError(
      `The conditions of ${issue.id} have mistakes`,
      broken.flatMap((entry) => entry.problems.map((problem) => `${entry.id}: ${problem}`)),
    );
  }
  const conditions = held.map((entry) => entry.condition!);
  const waiting = conditions.filter((condition) => condition.run && !isCommandApproved(board, condition.run));
  if (waiting.length) {
    throw new ConditionsNotReadyError(
      `Nobody on this computer approved ${waiting.length === 1 ? 'a command' : `${waiting.length} commands`} that ${issue.id} must pass`,
      [
        ...waiting.map((condition) => `${condition.id}: ${condition.run}`),
        `Read ${waiting.length === 1 ? 'it' : 'them'}. Then a person can run \`lpm conditions approve ${issue.id}\`.`,
      ],
    );
  }
  return conditions;
}

/** The board folders inside a workspace. A change of the board is not a change of the project. */
function boardFolders(board: LoadedBoard, workspace: string): string[] {
  return [board.paths.lpmDir, path.join(workspace, LPM_DIR)];
}

export interface BeginOptions extends ConditionRunOptions {
  /** Take a new baseline although the issue has one. */
  replace?: boolean;
}

/**
 * Write the baseline of an issue: the git commit, the files that already differ
 * from it, and the number of each `measure` condition with `increases_by`.
 *
 * It refuses a second baseline, because a new one would forget the work that is
 * already done. `replace` takes one anyway, for a caller that updated the branch
 * or restored the files.
 */
export async function beginConditions(
  board: LoadedBoard,
  target: Issue,
  options: BeginOptions = {},
): Promise<ConditionBaseline> {
  const issue = requireIssue(board, target.id);
  const file = requireFile(board, issue);
  if (!file.raw.length) throw new BoardError(`${issue.id} has no conditions`);
  const existing = parseBaseline(file.baseline);
  if (existing && !options.replace) {
    throw new BoardError(`${issue.id} already has a baseline, from ${existing.at}`, [
      'Pass --replace to take a new one. The changes until now then count for nothing.',
    ]);
  }
  const conditions = requireReady(board, issue, parseAll(board, file));
  const workspace = options.workspace ?? defaultWorkspace(board.paths);

  const numbers: Record<string, number> = {};
  const run = commandRunner(issue, workspace, options);
  for (const condition of conditions) {
    if (condition.kind !== 'measure' || condition.increasesBy === null) continue;
    const measured = await run.number(condition);
    if (measured.value === null) {
      throw new BoardError(`Cannot measure "${condition.id}" of ${issue.id} at the start: ${measured.reason}`, [
        ...(measured.output ? [measured.output] : []),
        `Correct the problem, then run \`lpm conditions begin ${issue.id}\` before you change a file.`,
      ]);
    }
    numbers[condition.id] = measured.value;
  }

  // After the commands, so that a file that they write does not count as work.
  const commit = gitHead(workspace);
  const dirty = commit ? gitDifferences(workspace, commit, boardFolders(board, workspace)) : null;
  const baseline: ConditionBaseline = {
    at: nowIso(),
    by: options.by ?? actionAuthor(board),
    commit,
    dirty: Object.fromEntries([...(dirty ?? [])].sort(([a], [b]) => a.localeCompare(b))),
    numbers,
  };
  return boardWrite(board, `baseline of ${issue.id}`, () => {
    const now = requireFile(board, issue);
    // Another process measured the same start a moment ago. Its baseline stays.
    const taken = parseBaseline(now.baseline);
    if (taken && !options.replace) return taken;
    writeConditionFile(issue.dir, { ...now, baseline: baselineToRecord(baseline), record: undefined });
    return baseline;
  });
}

export interface StartResult extends ClaimResult {
  /** Each issue that got a baseline with this claim: the issue itself, and the parents above it. */
  baselines: string[];
  /** What prevented a baseline. The claim stands, and `lpm conditions begin` tries again. */
  problems: string[];
}

/**
 * Claim an issue and take the baselines that its conditions need.
 *
 * The first claim takes the baseline of the issue, and of each parent above it
 * that has conditions and no baseline. Later claims keep it, so that the work of
 * the first agent still counts after a handover.
 *
 * The approvals are checked before the claim. A number at the start cannot be
 * measured later, because the work changes it.
 */
export async function startWork(
  board: LoadedBoard,
  target: Issue,
  claim: ClaimInput,
  options: ConditionRunOptions = {},
): Promise<StartResult> {
  const needed = issuesToBegin(board, target);
  if (hasConditions(board, target.id)) requireReady(board, target, parseAll(board, requireFile(board, target)));
  for (const issue of needed) requireReady(board, issue, parseAll(board, requireFile(board, issue)));

  const result = claimIssue(board, target, claim);
  const baselines: string[] = [];
  const problems: string[] = [];
  for (const { id } of needed) {
    const fresh = reload(board);
    const issue = findIssue(fresh, id);
    if (!issue || fresh.conditions.get(id)?.hasBaseline !== false) continue;
    try {
      await beginConditions(fresh, issue, { by: `${result.holder.title} (${result.holder.id})`, ...options });
      baselines.push(id);
    } catch (error) {
      if (!(error instanceof BoardError)) throw error;
      problems.push([error.message, ...error.details].join('\n'));
    }
  }
  return { ...result, baselines, problems };
}

/** True when a claim of `target` has to check approvals or take a baseline, and so needs `startWork`. */
export function needsConditionStart(board: LoadedBoard, target: Issue): boolean {
  return hasConditions(board, target.id) || issuesToBegin(board, target).length > 0;
}

/**
 * The issues whose work starts with the claim of `target`: itself and the
 * issues above it that have conditions and no baseline. A claimed review starts
 * nothing, because the work inside it is finished: a baseline taken now would
 * forget all of it.
 */
export function issuesToBegin(board: LoadedBoard, target: Issue): Issue[] {
  if (!board.conditions.size || isReviewUnit(board, target)) return [];
  const found: Issue[] = [];
  const seen = new Set<string>();
  let current: Issue | undefined = target;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const state = board.conditions.get(current.id);
    if (state && !state.hasBaseline && !isTerminalStatus(board.config, current.status)) found.push(current);
    current = current.parentId ? board.byId.get(current.parentId) : undefined;
  }
  return found;
}

// -- running the conditions --------------------------------------------------

interface Measured {
  value: number | null;
  reason: string;
  output: string;
}

const NUMBER = /^[-+]?\d+(?:\.\d+)?$/;

/** Runs the commands of one check. Two conditions with one command share one run. */
function commandRunner(issue: Issue, workspace: string, options: ConditionRunOptions) {
  const runs = new Map<string, ReturnType<typeof runCommand>>();
  const run = (condition: ConditionDef): ReturnType<typeof runCommand> => {
    const key = `${condition.timeout}\0${condition.run}`;
    let result = runs.get(key);
    if (!result) {
      options.onStart?.(condition, issue);
      result = runCommand(condition.run!, {
        cwd: workspace,
        env: { ...process.env, LPM_CONDITION_ID: condition.id, LPM_CONDITION_ISSUE: issue.id },
        timeout: condition.timeout,
      });
      runs.set(key, result);
    }
    return result;
  };
  const number = async (condition: ConditionDef): Promise<Measured> => {
    const result = await run(condition);
    const output = result.output.trimEnd();
    if (result.error) return { value: null, reason: result.error, output };
    if (result.exitCode !== 0) {
      return { value: null, reason: `the command ended with exit code ${result.exitCode ?? 'none'}`, output };
    }
    const printed = result.stdout.trim();
    if (!NUMBER.test(printed)) return { value: null, reason: 'the command did not print one number', output };
    return { value: Number(printed), reason: '', output };
  };
  return { run, number };
}

type Verdict = Pick<ConditionOutcomeDto, 'result' | 'reason' | 'output'>;

const NO_BASELINE: Verdict = {
  result: 'error',
  reason: 'there is no baseline, so the start of the work is not known',
};

function checkFiles(
  condition: ConditionDef,
  baseline: ConditionBaseline | null,
  differences: () => Map<string, string> | string,
): Verdict {
  if (!baseline) return NO_BASELINE;
  const now = differences();
  if (typeof now === 'string') return { result: 'error', reason: now };

  // Changed: different from the commit in another way than at the start. A file
  // that differed at the start and is the same as the commit again also changed.
  const changed = new Map<string, string>();
  for (const [file, digest] of now) if (baseline.dirty[file] !== digest) changed.set(file, digest);
  for (const file of Object.keys(baseline.dirty)) if (!now.has(file)) changed.set(file, '');

  const patterns = condition.unchanged.length ? condition.unchanged : condition.changed;
  const matches = matcher(patterns);
  const found = [...changed.keys()].filter((file) => matches(file)).sort();
  const names = (files: string[]): string =>
    files.length > 5 ? `${files.slice(0, 5).join(', ')} and ${files.length - 5} more` : files.join(', ');

  if (condition.unchanged.length) {
    return found.length
      ? { result: 'failed', reason: `these files changed: ${names(found)}` }
      : { result: 'passed', reason: 'no file changed' };
  }
  const present = found.filter((file) => changed.get(file) !== DELETED_DIGEST);
  const needed = condition.atLeast ?? 1;
  if (present.length >= needed) return { result: 'passed', reason: names(present) };
  return {
    result: 'failed',
    reason: `${present.length ? `${present.length} changed (${names(present)})` : 'no file changed'}, ${needed} needed in ${patterns.join(', ')}`,
  };
}

function checkNumber(condition: ConditionDef, baseline: ConditionBaseline | null, measured: Measured): Verdict {
  if (measured.value === null) {
    return { result: 'error', reason: measured.reason, ...(measured.output ? { output: measured.output } : {}) };
  }
  const { value } = measured;
  const start = condition.increasesBy === null ? null : (baseline?.numbers[condition.id] ?? null);
  if (condition.increasesBy !== null && start === null) {
    return baseline ? { result: 'error', reason: 'the baseline has no number for this condition' } : NO_BASELINE;
  }
  // A sum of two decimals can miss the limit by a rounding error of the last digit.
  const reaches = (least: number): boolean => value >= least - Math.abs(least) * 1e-9;
  const passed =
    (condition.increasesBy === null || reaches(start! + condition.increasesBy)) &&
    (condition.atLeast === null || reaches(condition.atLeast)) &&
    (condition.atMost === null || value <= condition.atMost + Math.abs(condition.atMost) * 1e-9);
  const reason = [
    ...(start === null ? [] : [`${start} at the start`]),
    `${value} now`,
    ...(passed ? [] : [neededNumber(condition, start)]),
  ].join(', ');
  return { result: passed ? 'passed' : 'failed', reason };
}

/**
 * Run every condition of an issue and report each one. Writes nothing.
 *
 * All conditions run, also after one fails, so that the reader gets the whole
 * list one time. The `files` conditions are read first: a file that a command
 * writes is not a change that the agent made.
 */
export async function checkConditions(
  board: LoadedBoard,
  target: Issue,
  options: ConditionRunOptions = {},
): Promise<ConditionReportDto> {
  return (await runConditions(board, target, options)).report;
}

async function runConditions(
  board: LoadedBoard,
  target: Issue,
  options: ConditionRunOptions,
): Promise<{ report: ConditionReportDto; definitions: string }> {
  const issue = requireIssue(board, target.id);
  const file = readConditionFile(issue.dir);
  const definitions = definitionsKey(file);
  if (file?.error) {
    const outcome: ConditionOutcomeDto = {
      id: 'file',
      title: displayPath(board.paths, conditionsFilePath(issue.dir)),
      result: 'error',
      reason: file.error,
    };
    return { report: { issue: issue.id, complete: false, conditions: [outcome] }, definitions };
  }
  const held = file ? parseAll(board, file) : [];
  const baseline = file ? parseBaseline(file.baseline) : null;
  const workspace = options.workspace ?? defaultWorkspace(board.paths);

  let read: Map<string, string> | string | null = null;
  const differences = (): Map<string, string> | string => {
    if (read !== null) return read;
    if (!baseline?.commit) read = 'the workspace was not a git repository at the start, and `files` needs one';
    else if (!gitHasTree(workspace, baseline.commit)) {
      read = `this repository does not have the commit of the baseline, ${baseline.commit.slice(0, 12)}`;
    } else {
      read =
        gitDifferences(workspace, baseline.commit, boardFolders(board, workspace)) ??
        'git cannot compare the workspace with the baseline';
    }
    return read;
  };

  const run = commandRunner(issue, workspace, options);
  const verdicts = new Map<HeldCondition, Verdict>();
  for (const entry of held) {
    if (entry.problems.length || !entry.condition) {
      verdicts.set(entry, { result: 'error', reason: entry.problems.join(' ') });
    } else if (entry.condition.kind === 'files') {
      verdicts.set(entry, checkFiles(entry.condition, baseline, differences));
    }
  }
  for (const entry of held) {
    if (verdicts.has(entry)) continue;
    const condition = entry.condition!;
    if (!isCommandApproved(board, condition.run!)) {
      verdicts.set(entry, {
        result: 'approval',
        reason: `nobody on this computer approved the command: ${condition.run}`,
      });
    } else if (condition.kind === 'measure') {
      verdicts.set(entry, checkNumber(condition, baseline, await run.number(condition)));
    } else {
      const result = await run.run(condition);
      const passed = result.exitCode === 0 && result.error === null;
      const output = result.output.trimEnd();
      verdicts.set(entry, {
        result: passed ? 'passed' : result.error ? 'error' : 'failed',
        reason: result.error ?? `exit code ${result.exitCode ?? 'none'}`,
        ...(!passed && output ? { output } : {}),
      });
    }
  }

  const conditions = held.map((entry) => ({
    id: entry.id,
    title: entry.condition?.title ?? entry.id,
    ...verdicts.get(entry)!,
  }));
  const complete = conditions.every((outcome) => outcome.result === 'passed');
  return { report: { issue: issue.id, complete, conditions }, definitions };
}

/** What a check read, so that the close can refuse conditions that changed during the check. */
function definitionsKey(file: ConditionFile | null): string {
  return JSON.stringify([file?.raw ?? [], file?.baseline ?? null, file?.error ?? null]);
}

/** The report as text: one line for each condition, and the output of a command that did not pass. */
export function formatConditionReport(report: ConditionReportDto, options: { output?: boolean } = {}): string {
  const passed = report.conditions.filter((outcome) => outcome.result === 'passed').length;
  const lines = [
    report.complete
      ? `All conditions of ${report.issue} passed${report.conditions.some((outcome) => outcome.overridden) ? ' or were overridden' : ''}.`
      : `${report.issue} is not complete. ${passed} of ${report.conditions.length} conditions passed.`,
    '',
  ];
  for (const outcome of report.conditions) {
    const word = outcome.overridden ? 'overridden' : outcome.result === 'passed' ? 'passed' : outcome.result.toUpperCase();
    const title = outcome.title === outcome.id ? '' : ` ${outcome.title}`;
    lines.push(`- ${word} \`${outcome.id}\`${title}: ${outcome.reason}`);
  }
  if (options.output !== false) {
    for (const outcome of report.conditions) {
      if (!outcome.output) continue;
      const longest = Math.max(2, ...[...outcome.output.matchAll(/^~+/gm)].map((match) => match[0].length));
      const fence = '~'.repeat(longest + 1);
      lines.push('', `Output of \`${outcome.id}\`:`, '', `${fence}text`, outcome.output, fence);
    }
  }
  return lines.join('\n');
}

// -- closing -----------------------------------------------------------------

export interface CompletionOptions extends ConditionRunOptions {
  /** Ids of conditions that a person overrides. Needs `comment`. No MCP tool passes it. */
  override?: string[];
  /** Why a person overrides. */
  comment?: string;
  /** A comment to add to the issue when it closes. A refused attempt adds nothing. */
  note?: { body: string; author?: string };
}

export interface CompletionResult {
  complete: boolean;
  report: ConditionReportDto;
  /** What the close changed. Null when the attempt was refused. */
  move: MoveResult | null;
}

/**
 * Try to close an issue: run its conditions, and move it to the first end state
 * when all of them pass. A refused attempt changes no file.
 *
 * An issue that is already in the end state without a record is verified in the
 * same way: a pass writes the record, and the containers above it roll up.
 */
export async function attemptCompletion(
  board: LoadedBoard,
  target: Issue,
  options: CompletionOptions = {},
): Promise<CompletionResult> {
  const status = terminalStatusId(board.config);
  if (!status) {
    throw new BoardError('This board has no end state', [
      'Mark one of the statuses in .lpm/config.yml with `terminal: true`.',
    ]);
  }
  assertReviewClosable(board, target);
  const overrides = new Set(options.override ?? []);
  if (overrides.size && !options.comment?.trim()) {
    throw new BoardError('An override needs a comment', ['Say why the condition does not have to pass.']);
  }

  const { report, definitions } = await runConditions(board, target, options);
  for (const id of overrides) {
    const outcome = report.conditions.find((entry) => entry.id === id);
    if (!outcome) {
      throw new BoardError(`${target.id} has no condition "${id}"`, [
        `Its conditions: ${report.conditions.map((entry) => entry.id).join(', ') || 'none'}`,
      ]);
    }
    if (outcome.result !== 'passed') outcome.overridden = true;
  }
  report.complete = report.conditions.every((outcome) => outcome.result === 'passed' || outcome.overridden);
  if (!report.complete) return { complete: false, report, move: null };

  const by = options.by ?? actionAuthor(board);
  const move = boardWrite(board, `complete ${target.id}`, () => {
    const issue = findIssue(reload(board), target.id);
    if (!issue) {
      throw new ConflictError(`${target.id} is no longer on the board`, ['It was deleted during the check.']);
    }
    const file = readConditionFile(issue.dir);
    if (definitionsKey(file) !== definitions) {
      throw new ConflictError(`The conditions of ${issue.id} changed during the check`, ['Try again.']);
    }
    // A child can open again during the check. Before the comment, so that a refusal writes nothing.
    assertReviewClosable(reload(board), issue);
    if (options.note) addComment(reload(board), issue.id, options.note);
    if (!file?.raw.length) {
      const fresh = reload(board);
      return moveNode(fresh, findIssue(fresh, issue.id)!, { status });
    }

    const overridden = report.conditions.filter((outcome) => outcome.overridden);
    const at = nowIso();
    const record: CompletionRecord = {
      at,
      by,
      result: overridden.length ? 'overridden' : 'passed',
      comment: overridden.length ? options.comment!.trim() : null,
      conditions: report.conditions,
    };
    // Written before the status, so that the roll-up sees a verified issue.
    writeConditionFile(issue.dir, { ...file, record: completionToRecord(record) });
    try {
      return close(reload(board), issue.id, status, overridden.length ? {
        at,
        author: by,
        heading: `conditions overridden: ${overridden.map((outcome) => outcome.id).join(', ')}`,
        text: options.comment!.trim(),
      } : null);
    } catch (error) {
      writeConditionFile(issue.dir, file);
      throw error;
    }
  });
  return { complete: true, report, move };
}

/** Move a verified issue to the end state, or roll up from it when it is there already. */
function close(
  board: LoadedBoard,
  id: string,
  status: string,
  entry: Parameters<typeof appendActivityEntry>[1] | null,
): MoveResult {
  const found = findIssue(board, id)!;
  const issue: Issue = entry ? { ...found, body: appendActivityEntry(found.body, entry) } : found;
  if (issue.status !== status) return moveNode(board, issue, { status, verified: true });
  if (entry) writeDocument(board, issue);
  return {
    node: issue,
    statusChanged: false,
    periodChanged: false,
    assigneeChanged: false,
    rollups: propagateStatus(board, issue, status),
    flagRollups: [],
  };
}

// -- issues that somebody closed without a check ------------------------------

export interface VerifyOptions extends ConditionRunOptions {
  /**
   * Move an issue back when its conditions fail. A remote pull passes false:
   * the code of a colleague may not be on this computer yet.
   */
  revert: boolean;
}

export interface VerifyResult {
  issue: string;
  title: string;
  /**
   * - `verified`: the conditions passed, and the issue has a record now.
   * - `reverted`: they did not pass, and the issue has the status `status`.
   * - `unverified`: nothing changed. A command waits for an approval, or
   *   `revert` was false.
   */
  outcome: 'verified' | 'reverted' | 'unverified';
  report: ConditionReportDto;
  /** The status after the check. */
  status: string;
}

/**
 * Run the conditions of the issues that are in the end state without a record.
 * A pass writes the record. A failure or an error moves the issue back and adds
 * a comment with the report. A command that nobody approved here says nothing
 * about the work, so such an issue stays as it is.
 *
 * `ids` limits the check to these issues. Null takes every unverified issue.
 */
export async function verifyClosed(
  board: LoadedBoard,
  ids: readonly string[] | null,
  options: VerifyOptions,
): Promise<VerifyResult[]> {
  const wanted = ids === null ? null : new Set(ids);
  // The deepest first: a parent can pass only after the issues inside it.
  const queue = unverifiedIssues(board)
    .filter((issue) => wanted === null || wanted.has(issue.id))
    .sort((a, b) => b.depth - a.depth)
    .map((issue) => issue.id);
  const results: VerifyResult[] = [];
  for (const id of queue) {
    const fresh = reload(board);
    const issue = findIssue(fresh, id);
    if (issue && isUnverified(fresh, issue)) results.push(await verifyOne(fresh, issue, options));
  }
  return results;
}

async function verifyOne(board: LoadedBoard, issue: Issue, options: VerifyOptions): Promise<VerifyResult> {
  const open = openChildren(board, issue);
  let report: ConditionReportDto;
  if (isGatedIssue(board, issue.id) && open.length) {
    report = {
      issue: issue.id,
      complete: false,
      conditions: [
        {
          id: 'children',
          title: 'Every issue inside it is finished',
          result: 'failed',
          reason: `still open: ${open.map((child) => child.id).join(', ')}`,
        },
      ],
    };
  } else {
    const attempt = await attemptCompletion(board, issue, options);
    if (attempt.complete) {
      return { issue: issue.id, title: issue.title, outcome: 'verified', report: attempt.report, status: issue.status };
    }
    report = attempt.report;
  }

  const said = report.conditions.some((outcome) => outcome.result === 'failed' || outcome.result === 'error');
  const kept: VerifyResult = { issue: issue.id, title: issue.title, outcome: 'unverified', report, status: issue.status };
  if (!options.revert || !said) return kept;

  return boardWrite(board, `reopen ${issue.id}, its conditions did not pass`, () => {
    const fresh = reload(board);
    const now = findIssue(fresh, issue.id);
    // Somebody reopened it or closed it properly during the check.
    if (!now || !isUnverified(fresh, now)) return kept;
    const status = statusBefore(fresh, now);
    moveNode(fresh, now, { status });
    addComment(reload(board), now.id, {
      body: `The status was "${now.status}", but the conditions did not pass. The status is "${status}" again.\n\n${formatConditionReport(report)}`,
      author: options.by ?? actionAuthor(board),
    });
    return { ...kept, outcome: 'reverted' as const, status };
  });
}

/** The issues directly inside `issue` that are not finished. An unverified issue is not finished. */
function openChildren(board: LoadedBoard, issue: Issue): Issue[] {
  return board.issues.filter(
    (child) =>
      child.parentId === issue.id &&
      (!isTerminalStatus(board.config, child.status) || isUnverifiedIn(board, child.id, child.status)),
  );
}

/**
 * The status that an issue goes back to when its conditions do not pass.
 *
 * A parent whose children are finished waits for its review again. An issue
 * that somebody works on goes back to the work status. Any other issue goes to
 * the default status, so that the queue offers it. The work status without an
 * assignee would hide it from everybody.
 */
function statusBefore(board: LoadedBoard, issue: Issue): string {
  const { config } = board;
  const children = board.issues.filter((child) => child.parentId === issue.id);
  const work = startStatusId(config) ?? config.default_status;
  if (children.length && isGatedIssue(board, issue.id)) {
    if (!openChildren(board, issue).length) return reviewWaitStatusId(config) ?? work;
    const begun = children.some(
      (child) => isTerminalStatus(config, child.status) || isActiveStatus(config, child.status),
    );
    return begun ? work : config.default_status;
  }
  return issue.assignee && board.conditions.get(issue.id)?.hasBaseline ? work : config.default_status;
}

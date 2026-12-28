import { createHash } from 'node:crypto';
import { meetsDateTest, meetsValueTest } from '../../shared/action-conditions.js';
import type { ActionDef, ActionTrigger } from '../../shared/actions.js';
import { ANY_FLAG, actionState, parseAction } from '../../shared/actions.js';
import type { ActionState } from '../../shared/actions.js';
import type { Issue, Template } from '../model/types.js';
import { readActionFile } from '../storage/actions.js';
import { readLocal } from '../storage/local.js';
import { isUnverified } from './conditions.js';
import type { LoadedBoard } from './load.js';
import { childrenOf } from './query.js';

/**
 * Which actions a board holds, and which of them are due. Read-only, like
 * `tasks.ts`: `operations/actions.ts` and `operations/action-runner.ts` write.
 *
 * A trigger reads a set of source issues, named by their relation to the
 * issue that holds the action. A source issue meets the trigger when its
 * status is one of `when.status` and its flag is one of `when.flag` (each test
 * applies only when the list is not empty), and its attributes and dates pass
 * every test of `when.attributes` and `when.dates`. With `match: all`, the
 * trigger holds when there is at least one source issue and every source issue
 * meets it. With `match: any`, one source issue is enough.
 *
 * A template of the registry can hold actions too. Its actions never fire:
 * they wait to be copied onto the issues that `lpm template apply` creates.
 * @see docs/actions.md
 */
/** A document that can hold actions. */
export type ActionHolder = Issue | Template;

export interface EvaluateOptions {
  /** The date that `today` in a date test names, `YYYY-MM-DD`. Defaults to the UTC date now. */
  today?: string;
}

export function actionToday(options: EvaluateOptions = {}): string {
  return options.today ?? new Date().toISOString().slice(0, 10);
}

export interface HeldAction {
  holder: ActionHolder;
  action: ActionDef;
  /** What is wrong with the definition. The runner does not fire an action with problems. */
  problems: string[];
  sources: Issue[];
  /** Ids of an explicit `when.source` that name no issue on the board. */
  missing: string[];
  matched: Issue[];
  met: boolean;
  /** False when the action has a command whose digest is not in `.lpm/local.json`. */
  approved: boolean;
  state: ActionState;
}

export interface IssueActions {
  holder: ActionHolder;
  actions: HeldAction[];
  /** The run log, as the body of `_actions.md` holds it. */
  log: string;
  /** Problems with the file and with entries that have no id. */
  problems: string[];
}

/** The SHA-256 digest of a command, in hex: what `approved_commands` stores. */
export function commandDigest(run: string): string {
  return createHash('sha256').update(run.trim(), 'utf8').digest('hex');
}

/** The issues a trigger reads, and the ids of an explicit list that name no issue. */
export function sourcesOf(
  board: LoadedBoard,
  holder: Issue,
  trigger: ActionTrigger,
): { sources: Issue[]; missing: string[] } {
  const byIds = (ids: readonly string[]): Issue[] =>
    ids.map((id) => board.byId.get(id)).filter((issue): issue is Issue => issue !== undefined);

  if (Array.isArray(trigger.source)) {
    const sources = byIds(trigger.source);
    const found = new Set(sources.map((issue) => issue.id));
    return { sources, missing: trigger.source.filter((id) => !found.has(id)) };
  }
  switch (trigger.source) {
    case 'self':
      return { sources: [holder], missing: [] };
    case 'upstream':
      return { sources: byIds(holder.depends_on), missing: [] };
    case 'downstream':
      return { sources: byIds(board.dependents.get(holder.id) ?? []), missing: [] };
    case 'parent':
      return { sources: holder.parentId ? byIds([holder.parentId]) : [], missing: [] };
    case 'children':
      return { sources: childrenOf(board.issues, holder), missing: [] };
  }
}

/**
 * The date that a date field names on an issue, or null when it has none:
 * `created` and `updated`, `period.starts` and `period.ends` of the period it
 * is scheduled in, or the value of a date attribute.
 */
export function dateOf(board: LoadedBoard, issue: Issue, field: string): string | null {
  switch (field) {
    case 'created':
      return issue.created ?? null;
    case 'updated':
      return issue.updated ?? null;
    case 'period.starts':
      return (issue.period && board.periodsById.get(issue.period)?.starts) || null;
    case 'period.ends':
      return (issue.period && board.periodsById.get(issue.period)?.ends) || null;
    default: {
      const value = issue.attributes[field];
      return typeof value === 'string' ? value : null;
    }
  }
}

/** True when one source issue meets the condition of a trigger. */
export function meetsTrigger(
  board: LoadedBoard,
  issue: Issue,
  trigger: ActionTrigger,
  options: EvaluateOptions = {},
): boolean {
  // An unverified issue says that it is done, but its conditions did not pass yet.
  if (trigger.status.length && (!trigger.status.includes(issue.status) || isUnverified(board, issue))) return false;
  if (trigger.flag.length) {
    if (issue.flag === null) return false;
    if (!trigger.flag.includes(ANY_FLAG) && !trigger.flag.includes(issue.flag)) return false;
  }
  for (const [name, test] of Object.entries(trigger.attributes)) {
    if (!meetsValueTest(issue.attributes[name], test)) return false;
  }
  const today = actionToday(options);
  for (const [field, test] of Object.entries(trigger.dates)) {
    if (!meetsDateTest(dateOf(board, issue, field), test, today)) return false;
  }
  return true;
}

/** Evaluate one definition against the board. */
export function evaluateAction(
  board: LoadedBoard,
  holder: ActionHolder,
  action: ActionDef,
  problems: string[],
  approvals: readonly string[] = readLocal(board.paths).approved_commands,
  options: EvaluateOptions = {},
): HeldAction {
  // A template is a plan for work, not work: nothing it reads exists yet.
  const { sources, missing } =
    holder.kind === 'issue' ? sourcesOf(board, holder, action.when) : { sources: [], missing: [] };
  const matched = sources.filter((issue) => meetsTrigger(board, issue, action.when, options));
  const met =
    action.when.match === 'any'
      ? matched.length > 0
      : sources.length > 0 && missing.length === 0 && matched.length === sources.length;
  const approved = !action.run || approvals.includes(commandDigest(action.run));
  return {
    holder,
    action,
    problems,
    sources,
    missing,
    matched,
    met,
    approved,
    state: actionState(action, met, approved),
  };
}

/** The actions of one issue, or null when it has no `_actions.md`. */
export function readIssueActions(
  board: LoadedBoard,
  holder: ActionHolder,
  approvals: readonly string[] = readLocal(board.paths).approved_commands,
  options: EvaluateOptions = {},
): IssueActions | null {
  const file = readActionFile(holder.dir);
  if (!file) return null;

  const problems = file.error ? [file.error] : [];
  const actions: HeldAction[] = [];
  const seen = new Set<string>();
  file.raw.forEach((raw, index) => {
    const parsed = parseAction(raw);
    if (!parsed.action) {
      problems.push(`Entry ${index + 1}: ${parsed.problems.join(' ')}`);
      return;
    }
    const entryProblems = [...parsed.problems];
    if (seen.has(parsed.action.id)) entryProblems.push(`Another action of ${holder.id} has the id "${parsed.action.id}".`);
    seen.add(parsed.action.id);
    actions.push(evaluateAction(board, holder, parsed.action, entryProblems, approvals, options));
  });
  return { holder, actions, log: file.body, problems };
}

/** Every issue that has an `_actions.md`, in board order. Templates are left out: their actions never fire. */
export function boardActions(board: LoadedBoard, options: EvaluateOptions = {}): IssueActions[] {
  return holdersWithActions(board, board.issues, options);
}

/** Every template that has an `_actions.md`, in registry order. */
export function templateActions(board: LoadedBoard): IssueActions[] {
  return holdersWithActions(board, board.templates, {});
}

function holdersWithActions(board: LoadedBoard, holders: ActionHolder[], options: EvaluateOptions): IssueActions[] {
  const approvals = readLocal(board.paths).approved_commands;
  const found: IssueActions[] = [];
  for (const holder of holders) {
    const held = readIssueActions(board, holder, approvals, options);
    if (held) found.push(held);
  }
  return found;
}

/** True when the next run fires this action: the trigger holds, it has not fired, and it has no problems. */
export function isDue(held: HeldAction): boolean {
  return held.met && held.action.fired === null && held.problems.length === 0;
}

import { isCompletionRecord, parseBaseline } from '../../shared/conditions.js';
import { isAtomicType, isGatedType, terminalStatusId } from '../config/lookup.js';
import type { Issue } from '../model/types.js';
import { stampOf } from '../storage/atomic.js';
import { conditionFileOf, conditionsFilePath, readConditionFile } from '../storage/conditions.js';
import type { LoadContext } from './load/scan.js';
import type { LoadedBoard } from './load.js';

/**
 * Which issues have completion conditions, and what the board makes of them.
 * Read-only: `operations/conditions.ts` runs the conditions and writes.
 *
 * Two facts change how the board reads a status:
 *
 * - An issue in the first end state that has conditions and no record is
 *   **unverified**. It counts as open for its dependents and for the roll-up.
 * - A container that has conditions is **gated**, as if its type had
 *   `rollup: review`. The roll-up moves it to the waiting status, and the queue
 *   offers it to its assignee, who makes the conditions pass.
 * @see docs/conditions.md
 */
export interface ConditionState {
  /** How many conditions the file holds. A file with an error counts as one, so that it cannot open the issue. */
  count: number;
  hasBaseline: boolean;
  /** True when the conditions passed, or when a person overrode them. */
  hasRecord: boolean;
}

/** Read the `_conditions.md` of each issue that has one. The board loader calls it. */
export function readConditionStates(issues: readonly Issue[], ctx: LoadContext): Map<string, ConditionState> {
  const states = new Map<string, ConditionState>();
  if (!ctx.conditionDirs.size) return states;
  for (const issue of issues) {
    if (!ctx.conditionDirs.has(issue.dir)) continue;
    const path = conditionsFilePath(issue.dir);
    const stamp = stampOf(path);
    const cached = ctx.cache?.get(path, stamp);
    const file = cached ? conditionFileOf(cached.data, cached.body) : readConditionFile(issue.dir);
    if (!file) continue;
    if (!cached && !file.error) {
      const data = { conditions: file.raw, baseline: file.baseline, record: file.record };
      ctx.cache?.set(path, { data, body: file.body }, stamp);
    }
    const count = file.error ? 1 : file.raw.length;
    if (!count) continue;
    states.set(issue.id, {
      count,
      hasBaseline: parseBaseline(file.baseline) !== null,
      hasRecord: isCompletionRecord(file.record),
    });
  }
  return states;
}

export function hasConditions(board: LoadedBoard, id: string): boolean {
  return board.conditions.has(id);
}

/**
 * True when an issue with this id would be unverified in `status`: the first
 * end state, with conditions and without a record. The other end states, such
 * as `cancelled`, need no conditions.
 */
export function isUnverifiedIn(board: LoadedBoard, id: string, status: string): boolean {
  const state = board.conditions.get(id);
  return state !== undefined && !state.hasRecord && status === terminalStatusId(board.config);
}

export function isUnverified(board: LoadedBoard, issue: Issue): boolean {
  return isUnverifiedIn(board, issue.id, issue.status);
}

/** Every issue that says it is done and whose conditions did not run, in board order. */
export function unverifiedIssues(board: LoadedBoard): Issue[] {
  return board.conditions.size ? board.issues.filter((issue) => isUnverified(board, issue)) : [];
}

/**
 * True when this issue waits for a review when every issue inside it is
 * finished: its type sets `rollup: review`, or it has conditions.
 *
 * An atomic issue, and an issue inside one, is never gated by its conditions.
 * The queue hands out the atomic issue whole, so the person who works on it
 * also closes it. The roll-up does not close it either (`hasConditions` in
 * `src/shared/rollup.ts`).
 */
export function isGatedIssue(board: LoadedBoard, id: string): boolean {
  const issue = board.byId.get(id);
  if (!issue) return false;
  if (isGatedType(board.config, issue.type)) return true;
  if (!hasConditions(board, id)) return false;
  const seen = new Set<string>();
  let current: Issue | undefined = issue;
  while (current && !seen.has(current.id)) {
    if (isAtomicType(board.config, current.type)) return false;
    seen.add(current.id);
    current = current.parentId ? board.byId.get(current.parentId) : undefined;
  }
  return true;
}

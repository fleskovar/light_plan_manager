import type { WorkBranch } from '../../shared/work-branch.js';
import { workBranch } from '../../shared/work-branch.js';
import { branchRuleOf } from '../config/lookup.js';
import type { AnyNode } from '../model/types.js';
import type { LoadedBoard } from './load.js';

/**
 * The work branch of a document, or null when it has none. Every front end
 * calls this function. Only an issue has a work branch: a template of the
 * registry is a plan for work, and no commit belongs to it.
 */
export function workBranchOf(board: LoadedBoard, node: AnyNode): WorkBranch | null {
  if (node.kind !== 'issue') return null;
  return workBranch(
    node,
    (type) => branchRuleOf(board.config, type),
    (id) => board.byId.get(id),
  );
}

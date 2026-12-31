import type { ConfigDto, NodeDto, WorkBranch } from '$shared';
import { branchNameProblem, workBranch } from '$shared';
import type { WorkingNodes } from './working.js';

/**
 * The work branch that the panel shows for a document, or null. Calculated
 * from the nodes of the view, so a move that is not on the board yet already
 * shows the branch of the new parent.
 *
 * An issue that the board does not hold yet has a temporary id such as
 * `new:1`. git accepts no branch name with that id, and the issue gets its real
 * id later, so there is no name to show.
 */
export function workBranchIn(nodes: WorkingNodes, config: ConfigDto, node: NodeDto): WorkBranch | null {
  if (node.kind !== 'issue') return null;
  const branch = workBranch(node, (type) => config.types[type]?.branch, (id) => nodes[id]);
  return branch && branchNameProblem(branch.name) === null ? branch : null;
}

/**
 * The single definition of the work branch: the git branch that holds the
 * commits of an issue. The engine and the browser both adapt to it.
 *
 * An issue type can hold a rule (the key `branch` in `.lpm/config.yml`). The
 * name is calculated from the rule each time, and no document stores it.
 * @see docs/adr/0001-calculate-the-work-branch.md
 */

/** The key `branch` of an issue type. */
export interface WorkBranchRule {
  /** The name of the branch. `{id}` becomes the id of the issue that has the type. */
  name: string;
  /** The branch from which the work branch starts, and which gets its merge. */
  base: string;
}

/** The work branch of one issue. */
export interface WorkBranch {
  name: string;
  base: string;
}

/** The text in `name` that becomes the id of the issue. */
export const WORK_BRANCH_ID = '{id}';

/** The minimal shape `workBranch` needs from a node to walk its ancestors. */
export interface WorkBranchNode {
  id: string;
  parentId: string | null;
  type: string;
}

/**
 * The work branch of `node`: the rule of the nearest issue that has one, from
 * the node itself upwards. Null when neither the node nor an ancestor has one.
 */
export function workBranch(
  node: WorkBranchNode,
  ruleOf: (type: string) => WorkBranchRule | undefined,
  getParent: (id: string) => WorkBranchNode | undefined,
): WorkBranch | null {
  const seen = new Set<string>();
  let current: WorkBranchNode | undefined = node;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const rule = ruleOf(current.type);
    if (rule) return { name: rule.name.split(WORK_BRANCH_ID).join(current.id), base: rule.base };
    current = current.parentId ? getParent(current.parentId) : undefined;
  }
  return null;
}

/** The characters of a branch name that no shell and no refspec reads as syntax. */
const PLAIN_NAME = /^[A-Za-z0-9._/-]+$/;

/**
 * What is wrong with a branch name, or null. The rules are the ones of
 * `git check-ref-format --branch`, plus `PLAIN_NAME`. This function runs no
 * git command, so a board outside a repository gets the same answer.
 */
export function branchNameProblem(name: string): string | null {
  if (!PLAIN_NAME.test(name)) return 'must use only letters, digits, ".", "_", "-" and "/"';
  if (name.startsWith('-')) return 'must not start with "-"';
  if (name === 'HEAD') return 'must not be "HEAD"';
  if (name.includes('..')) return 'must not contain ".."';
  if (name.endsWith('.')) return 'must not end with "."';
  for (const part of name.split('/')) {
    if (!part) return 'must not start or end with "/", or contain "//"';
    if (part.startsWith('.')) return 'must not have a part that starts with "."';
    if (part.endsWith('.lock')) return 'must not have a part that ends with ".lock"';
  }
  return null;
}

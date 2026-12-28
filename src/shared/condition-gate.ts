import type { ConfigDto, IssueDto } from './model.js';

/**
 * What completion conditions change in the way a front end reads an issue.
 *
 * `src/core/board/conditions.ts` answers the same two questions for the engine
 * from a loaded board. When one changes, the other must follow.
 * @see docs/conditions.md
 */

/** True when the issue is in the first end state, but its conditions did not pass. It then counts as open. */
export function isUnverifiedIssue(config: ConfigDto, issue: IssueDto): boolean {
  if (!issue.conditions || issue.conditions.verified) return false;
  return issue.status === config.statuses.find((status) => status.terminal)?.id;
}

/**
 * True when the issue waits for a review when every issue inside it is
 * finished: its type sets `rollup: review`, or it has conditions. An atomic
 * issue, and an issue inside one, is never gated by its conditions.
 */
export function isGatedParent(
  config: ConfigDto,
  issue: IssueDto,
  parentOf: (id: string) => IssueDto | undefined,
): boolean {
  if (config.types[issue.type]?.gated === true) return true;
  if (!issue.conditions) return false;
  const seen = new Set<string>();
  let current: IssueDto | undefined = issue;
  while (current && !seen.has(current.id)) {
    if (config.types[current.type]?.atomic === true) return false;
    seen.add(current.id);
    current = current.parentId ? parentOf(current.parentId) : undefined;
  }
  return true;
}

/**
 * Which parts of the plan the queue offers: the one rule that the engine, the
 * CLI and the queue panel of `lpm ui` share.
 *
 * Two keys of `.lpm/config.yml` hold the choice. `queue_excluded` lists the
 * issues that the queue does not offer, with every issue inside them.
 * `queue_included` lists the exceptions: the issues that the queue offers
 * although an ancestor is excluded. The nearest listed issue decides. An id
 * in both lists counts as excluded.
 *
 * Each caller passes `parentOf`, which returns the parent id of an issue, or
 * null for an issue at the top and for an id that the board does not hold.
 */
export interface QueueScopeLists {
  /** The ids in the key `queue_excluded`. */
  excluded: readonly string[];
  /** The ids in the key `queue_included`. */
  included: readonly string[];
}

export type ParentOf = (id: string) => string | null | undefined;

/** The id and its ancestors, nearest first. Stops at a cycle. */
function chainOf(id: string, parentOf: ParentOf): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  let current: string | null | undefined = id;
  while (current && !seen.has(current)) {
    seen.add(current);
    chain.push(current);
    current = parentOf(current);
  }
  return chain;
}

/**
 * The excluded issue that keeps `id` out of the queue: the issue itself or an
 * ancestor. Null when the queue offers the issue.
 */
export function queueExclusionOf(id: string, lists: QueueScopeLists, parentOf: ParentOf): string | null {
  if (!lists.excluded.length) return null;
  for (const current of chainOf(id, parentOf)) {
    if (lists.excluded.includes(current)) return current;
    if (lists.included.includes(current)) return null;
  }
  return null;
}

/** Both lists without `id` and without the ids inside it. */
function withoutBranch(id: string, lists: QueueScopeLists, parentOf: ParentOf): QueueScopeLists {
  const outside = (entry: string): boolean => !chainOf(entry, parentOf).includes(id);
  return { excluded: lists.excluded.filter(outside), included: lists.included.filter(outside) };
}

/**
 * The lists after the queue stops offering `id` and everything inside it. The
 * entries inside `id` go. `id` joins `excluded`, unless an excluded ancestor
 * already covers it.
 */
export function leaveOutOfQueue(id: string, lists: QueueScopeLists, parentOf: ParentOf): QueueScopeLists {
  const rest = withoutBranch(id, lists, parentOf);
  if (queueExclusionOf(id, rest, parentOf) !== null) return rest;
  return { ...rest, excluded: [...rest.excluded, id] };
}

/**
 * The lists after the queue offers `id` and everything inside it. The entries
 * inside `id` go. `id` joins `included` only when an ancestor is excluded.
 */
export function offerInQueue(id: string, lists: QueueScopeLists, parentOf: ParentOf): QueueScopeLists {
  const rest = withoutBranch(id, lists, parentOf);
  if (queueExclusionOf(id, rest, parentOf) === null) return rest;
  return { ...rest, included: [...rest.included, id] };
}

/** The ids of `included` that change the result: the queue leaves the others out of the file. */
export function effectiveInclusions(lists: QueueScopeLists, parentOf: ParentOf): string[] {
  let included = [...lists.included];
  for (const id of lists.included) {
    const rest = included.filter((entry) => entry !== id);
    const without = queueExclusionOf(id, { excluded: lists.excluded, included: rest }, parentOf);
    if (without === null) included = rest;
  }
  return included;
}

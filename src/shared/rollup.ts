/**
 * The single definition of "what status should a parent hold, given what is
 * inside it?", so the engine (`src/core/board/rollup.ts`), `lpm check` and the
 * browser (`web/src/lib/board/rollup.ts`) cannot disagree about when a feature
 * is finished.
 *
 * Nobody works a container. A feature is a name for the stories under it, so
 * its status is *derived*: when every story is done the feature is done, and
 * when one of them is reopened the feature is open again. Leaving that to a
 * person means a board where the last story is closed and the feature still
 * says "backlog" — the plan and the work saying different things about the same
 * fact.
 *
 * Five rules decide the status of a parent:
 *
 *   - **`terminal: true` means "done".** The board declares its end states in
 *     `.lpm/config.yml`, and no code here tests the word "done". A board whose
 *     end state is `shipped`, or which has two end states, rolls up the same way.
 *   - **A parent closes into the end state that its children agree on.** Five
 *     cancelled stories close a cancelled feature. When the children hold
 *     different end states, the parent closes into the first terminal status.
 *   - **A parent that is already closed keeps its end state.** The roll-up does
 *     not overwrite a deliberate `cancelled` with `done`.
 *   - **A parent starts when work inside it starts.** A child is "begun" when
 *     its status is active or terminal. When one child is begun and the parent
 *     is neither active nor terminal, the parent moves to the first active
 *     status. A parent that is already active keeps its status, so a feature
 *     in `in_review` does not go back to `in_progress`.
 *   - **A closed parent with open work inside it reopens.** It moves to the
 *     first active status when one child is begun, and to the default status
 *     when no child is begun.
 *
 * The roll-up does not move a parent backwards from an active status. A
 * feature in `in_progress` whose stories all went back to `backlog` keeps
 * `in_progress`, because a person can start a container by hand.
 *
 * A type with `rollup: review` in `.lpm/config.yml` is *gated*, and two rules
 * replace the closing rule for it (docs/reviews.md):
 *
 *   - **A gated parent waits for review.** When every child is terminal, the
 *     parent moves to the waiting status (`review: true`, neither active nor
 *     terminal), even from an active status. A parent that already holds a
 *     review status or a terminal status keeps it. The reviewer closes the
 *     parent by hand. This is the one case where the roll-up moves a parent
 *     back from an active status.
 *   - **New work during review reopens it.** When a gated parent holds a
 *     review status and one child is open, the parent moves to the first
 *     active status, or to the default status when no child is begun.
 *
 * An issue with completion conditions changes two more things
 * (docs/conditions.md):
 *
 *   - **The roll-up never closes an issue that has conditions**
 *     (`hasConditions`). A container of that kind is gated. An atomic issue
 *     keeps its status, and the person who works on it closes it.
 *   - **An unverified child counts as open** (`isUnverified`). It says that it is
 *     finished, but its conditions did not pass yet.
 *
 * Imports nothing, so it compiles for Node and for the browser alike.
 */

/** What the roll-up needs to know about a board's status column. */
export interface StatusRules {
  /** True when the board marks this status `terminal: true`. */
  isTerminal(status: string): boolean;
  /** True when the board marks this status `active: true` — work in progress. */
  isActive(status: string): boolean;
  /** The board's first end state, or null when it declares none. */
  terminalStatus: string | null;
  /** True when the board marks this status `review: true`. */
  isReview(status: string): boolean;
  /** The board's first active status that is not a review status, where reopened work lands. */
  activeStatus: string | null;
  /** Where a gated parent waits for review, or null when the board declares none. */
  reviewWaitStatus: string | null;
  /** Where a document starts life. */
  defaultStatus: string;
}

/** Everything the walk needs about the issue tree, asked by id. */
export interface RollupLookup {
  /** The issue this one sits under, or null at the top of the collection. */
  parentOf(id: string): string | null;
  /** The issues directly inside this one. */
  childIdsOf(id: string): readonly string[];
  /** The status this issue holds. */
  statusOf(id: string): string;
  /** True when the type of this issue has `rollup: review`, or when it is a container with conditions. */
  isGated(id: string): boolean;
  /** True when this issue has completion conditions. Absent means no issue has any. */
  hasConditions?(id: string): boolean;
  /** True when this issue is in the first end state and its conditions did not pass. Absent means none is. */
  isUnverified?(id: string): boolean;
}

/** A status a parent should be moved to, because of what is inside it. */
export interface StatusRollup {
  id: string;
  from: string;
  to: string;
}

/** The one terminal status every child shares, or null when they differ. */
function agreedEndState(children: readonly string[]): string | null {
  const first = children[0];
  if (first === undefined) return null;
  return children.every((status) => status === first) ? first : null;
}

/**
 * The status a parent holding these children should have, or null when the one
 * it has already says the truth.
 *
 * `children` are the statuses of the issues directly inside it. A parent with
 * nothing inside it answers for itself and is never touched. `gated` is true
 * when the parent waits for a review. `holds` is true when the parent has
 * conditions, so only a check of them can close it.
 */
export function rolledUpStatus(
  current: string,
  children: readonly string[],
  rules: StatusRules,
  gated = false,
  holds = false,
): string | null {
  if (!children.length) return null;
  const waits = gated && rules.reviewWaitStatus !== null;

  if (children.every((status) => rules.isTerminal(status))) {
    // Already closed: which end state it closed into is somebody's decision.
    if (rules.isTerminal(current)) return null;
    if (waits) {
      // Waiting for review, or a reviewer holds it: the reviewer decides.
      if (rules.isReview(current)) return null;
      return rules.reviewWaitStatus !== current ? rules.reviewWaitStatus : null;
    }
    if (holds) return null;
    const target = agreedEndState(children) ?? rules.terminalStatus;
    return target && target !== current ? target : null;
  }

  // Open work inside. A child is begun when it is active or finished.
  const begun = children.some((status) => rules.isTerminal(status) || rules.isActive(status));

  if (rules.isTerminal(current) || (waits && rules.isReview(current))) {
    // A closed parent with open work inside it reopens. So does a gated parent
    // in review, when the reviewer added work to it.
    const target = (begun ? rules.activeStatus : null) ?? rules.defaultStatus;
    return target !== current ? target : null;
  }

  // An open parent starts when the work inside it starts. A parent that is
  // already active keeps the active status that it holds.
  if (!begun || rules.isActive(current) || !rules.activeStatus) return null;
  return rules.activeStatus !== current ? rules.activeStatus : null;
}

/**
 * Walk up from an issue whose status just changed and report every ancestor
 * that has to move with it, nearest first.
 *
 * `lookup.statusOf` must already answer with the *new* status of the issue that
 * moved; each rollup this returns is folded into the walk, so a story closing
 * the last open feature of an epic closes the epic too.
 *
 * Stops at the first ancestor that does not move: nothing above it saw its
 * contents change either.
 */
export function rollupsUpward(
  from: string,
  lookup: RollupLookup,
  rules: StatusRules,
): StatusRollup[] {
  return walkUp(lookup.parentOf(from), new Set([from]), lookup, rules);
}

/**
 * Walk up from `start` itself and report every issue that has to move, `start`
 * first. `moveNode` calls this for the parent that an issue left: its contents
 * changed although its own status did not.
 */
export function rollupsFrom(
  start: string | null,
  lookup: RollupLookup,
  rules: StatusRules,
): StatusRollup[] {
  return walkUp(start, new Set(), lookup, rules);
}

/**
 * The statuses of the issues inside `id`, as the roll-up counts them. An
 * unverified child counts as work in progress.
 */
function childStatuses(
  id: string,
  statusOf: (id: string) => string,
  lookup: RollupLookup,
  rules: StatusRules,
): string[] {
  return lookup
    .childIdsOf(id)
    .map((child) => (lookup.isUnverified?.(child) ? (rules.activeStatus ?? rules.defaultStatus) : statusOf(child)));
}

function walkUp(
  start: string | null,
  seen: Set<string>,
  lookup: RollupLookup,
  rules: StatusRules,
): StatusRollup[] {
  const moved = new Map<string, string>();
  const statusOf = (id: string): string => moved.get(id) ?? lookup.statusOf(id);
  const out: StatusRollup[] = [];

  let current = start;
  while (current && !seen.has(current)) {
    seen.add(current);
    const was = statusOf(current);
    const next = rolledUpStatus(
      was,
      childStatuses(current, statusOf, lookup, rules),
      rules,
      lookup.isGated(current),
      lookup.hasConditions?.(current) ?? false,
    );
    if (!next) break;
    moved.set(current, next);
    out.push({ id: current, from: was, to: next });
    current = lookup.parentOf(current);
  }

  return out;
}

/**
 * Every parent on a board whose status disagrees with what is inside it, in an
 * order that can be applied as it stands.
 *
 * `ids` must be ordered deepest-first, so a feature is decided before the epic
 * above it and one pass carries a closed story all the way up. This is what
 * `lpm check` reports and what `--fix` writes.
 */
export function rollupsAcross(
  ids: readonly string[],
  lookup: RollupLookup,
  rules: StatusRules,
): StatusRollup[] {
  const moved = new Map<string, string>();
  const statusOf = (id: string): string => moved.get(id) ?? lookup.statusOf(id);
  const out: StatusRollup[] = [];

  for (const id of ids) {
    const children = childStatuses(id, statusOf, lookup, rules);
    if (!children.length) continue;
    const was = statusOf(id);
    const next = rolledUpStatus(was, children, rules, lookup.isGated(id), lookup.hasConditions?.(id) ?? false);
    if (!next) continue;
    moved.set(id, next);
    out.push({ id, from: was, to: next });
  }

  return out;
}

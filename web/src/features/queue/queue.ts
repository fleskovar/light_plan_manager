import {
  isGatedParent,
  isUnverifiedIssue,
  owningSquad,
  plansWithPeriods,
  queueExclusionOf,
  queueScopeOf,
  routeWork,
  type ParentOf,
  type QueueScopeLists,
  type WorkRoute,
} from '$shared';
import type { ConfigDto, IssueDto, NodeDto, PeriodDto, ResourceDto, StatusDto } from '$shared';
import {
  blockersOf,
  childrenOf,
  cohesionOrder,
  dependentsIndex,
  idSerial,
  isActive,
  isTerminal,
  issueEffort,
  nodesOfKind,
  priorityRank,
  statusRank,
  subtreeIds,
  reviewUnitsOf,
  workUnitsOf,
} from '$lib/board/selectors.js';
import type { WorkingNodes } from '$lib/board/working.js';
import type { NodeIndex } from '$lib/board/index.js';

/**
 * The model behind the queue panel: what to pick up next, in the order the
 * engine will hand it out.
 *
 * Not every team runs sprints. Plenty of boards are a dependency graph and a
 * queue: you take the next thing nothing is blocking, you finish it, something
 * else becomes takeable. This is that board — the same three questions the
 * periods view answers, asked of the graph instead of of the dates.
 *
 * The *lanes* are decided here, over the working copy, so a card moves the
 * moment somebody starts or finishes it. The *order* is the engine's: the
 * sequence `GET /api/queue` returns (`simulateQueue`, which is `lpm task next`
 * asked again after every step) is passed in as `sequence`, and every card it
 * holds is sorted and numbered by its step. Only a card the engine has not
 * seen — created in the browser and not pushed yet — falls back to the local
 * order below, after the ones it has. Mirroring the engine's ranking here was
 * how the panel and `lpm task next` came to disagree; asking it cannot.
 *
 * Three lanes, and the middle one is the only place work is *promised*:
 *
 *   - **Ready** — unstarted work units with no unfinished blocker, in the
 *     engine's order.
 *   - **In progress** — whatever sits in a status the board calls active.
 *   - **Blocked** — unstarted work with a blocker, so the queue says why it is
 *     not offering something rather than silently dropping it.
 *
 * Work units only, exactly like `nextTasks` in the engine: a feature is not a
 * thing you pick up, it is the name of the stories you do, and what is inside an
 * `atomic` story is that story's checklist rather than its own card. Nothing
 * here writes; the panel turns a drop into one status change.
 */
export type Lane = 'ready' | 'active' | 'blocked';

export interface QueueCard {
  issue: IssueDto;
  /** Unfinished issues this one is waiting on, nearest cause first. */
  blockedBy: IssueDto[];
  /** How many issues would stop being blocked if this one were finished. */
  unblocks: number;
  effort: number;
  /** Ancestor titles, outermost first: the feature a story belongs to. */
  lineage: string[];
  /**
   * How the work reaches the resource the queue is narrowed to — assigned to
   * it, or parked in a pool it covers. Null on everybody's queue.
   */
  route: WorkRoute | null;
  /** The pool the work is parked in, when `route` is `pool`. */
  pool: ResourceDto | null;
  /**
   * The card's step in the engine's sequence, 1-based — the order it will be
   * handed out in. Null when no sequence was supplied, or the engine never
   * reaches it (blocked for good, flagged) or has not seen it (not pushed).
   */
  step: number | null;
}

/**
 * How much open work one resource's queue holds, against what it can take.
 *
 * Assigned and pooled effort are reported side by side and never added, for
 * the reason the Team view gives: work in a pool is offered to everyone who
 * covers it, so counting it against each of them would report the same story
 * several times over.
 */
export interface Workload {
  resource: ResourceDto;
  /** Open effort assigned to the resource directly. */
  assigned: number;
  /** Open effort waiting in the pools it covers. */
  pooled: number;
  /** How many open issues those are, for a board that measures no effort. */
  assignedIssues: number;
  pooledIssues: number;
  capacity: number;
}

/** One entry in the queue's "whose queue?" picker. */
export interface AudienceOption {
  /** A resource id, or null for everybody's queue. */
  id: string | null;
  label: string;
  group: 'everyone' | 'me' | 'people' | 'roles';
}

/**
 * Whose queue the panel can show: everybody's, then the current user's, then
 * each person and each pool (a role — "a QA engineer") by name. A pool's queue
 * is the work parked in it, which is what anybody covering it would be offered.
 */
export function audienceOptions(nodes: WorkingNodes, me: string | null): AudienceOption[] {
  const resources = Object.values(nodes)
    .filter((node): node is ResourceDto => node.kind === 'resource')
    .sort((a, b) => a.title.localeCompare(b.title));
  const self = me ? resources.find((resource) => resource.id === me) : undefined;
  const entry = (resource: ResourceDto, group: AudienceOption['group']): AudienceOption => ({
    id: resource.id,
    label: group === 'me' ? `Me — ${resource.title}` : resource.title,
    group,
  });
  return [
    { id: null, label: 'Everyone', group: 'everyone' },
    ...(self ? [entry(self, 'me')] : []),
    ...resources.filter((r) => !r.generic && r !== self).map((r) => entry(r, 'people')),
    ...resources.filter((r) => r.generic && r !== self).map((r) => entry(r, 'roles')),
  ];
}

export interface QueueBoard {
  ready: QueueCard[];
  active: QueueCard[];
  blocked: QueueCard[];
  /** Finished units, most recently touched first — the "done lately" tail. */
  done: QueueCard[];
  /** Every issue the queue could offer, before the search narrowed it. */
  total: number;
  /** The resource the queue is narrowed to, or null for everybody's. */
  forResource: ResourceDto | null;
  /** That resource's open work, or null for everybody's queue. */
  workload: Workload | null;
}

export interface QueueOptions {
  search?: string;
  /** How many finished issues to keep. The rest are history, not a queue. */
  doneLimit?: number;
  /**
   * Narrow the queue to one person or pool: what `lpm task next --user` would
   * offer it, what it has in progress, and what it finished. Absent, or naming
   * nobody on the roster, is everybody's queue.
   */
  resourceId?: string | null;
  /**
   * The engine's sequence for the same resource (or the whole team): issue id
   * to 1-based step. It decides the order of every section and the number on
   * every card. Absent — the server is unreachable, or has not answered yet —
   * the local order stands in.
   */
  sequence?: ReadonlyMap<string, number> | null;
  /**
   * Narrow the queue to the work inside one issue of the hierarchy, for
   * example one epic or one feature. Absent, null, or an id the board does not
   * hold, is the whole board. It is a way of reading the queue, and it changes
   * no order and no step number.
   */
  under?: string | null;
}

export const DONE_LIMIT = 8;

/**
 * Whether an issue sits inside `ancestorId`, or is that issue. Walks the
 * parent chain of the working copy.
 */
function isInside(nodes: WorkingNodes, issue: IssueDto, ancestorId: string): boolean {
  const seen = new Set<string>();
  let current: string | null = issue.id;
  while (current && !seen.has(current)) {
    if (current === ancestorId) return true;
    seen.add(current);
    current = nodes[current]?.parentId ?? null;
  }
  return false;
}

/** The parent of an issue in the working copy, for the rules of `queue-scope.ts`. */
export function parentLookup(nodes: WorkingNodes): ParentOf {
  return (id) => nodes[id]?.parentId;
}

function matches(issue: IssueDto, needle: string): boolean {
  return (
    issue.title.toLowerCase().includes(needle) ||
    issue.id.toLowerCase().includes(needle) ||
    issue.type.toLowerCase().includes(needle)
  );
}

/** The status a card moves into when it is pulled, or finished. */
export function laneStatus(config: ConfigDto, lane: 'ready' | 'active' | 'done'): string | null {
  const first = (predicate: (status: StatusDto) => boolean): string | null =>
    config.statuses.find(predicate)?.id ?? null;
  if (lane === 'active') return first((status) => status.active);
  if (lane === 'done') return first((status) => status.terminal);
  // Back to the queue: the first column that is neither started nor finished.
  return first((status) => !status.active && !status.terminal) ?? config.defaultStatus;
}

export function buildQueue(
  nodes: WorkingNodes,
  config: ConfigDto,
  options: QueueOptions = {},
  index?: NodeIndex,
): QueueBoard {
  const needle = options.search?.trim().toLowerCase() ?? '';
  const dependents = dependentsIndex(nodes, index);
  const work = workUnitsOf(nodes, config, index);
  const sequence = options.sequence ?? null;
  // The queue offers a review unit beside the work units. A gated parent whose
  // children are still open gets a card only when the engine's sequence
  // numbers its future review: it waits in "Waiting" on those children, so the
  // numbered cards stay the lines that `lpm queue simulate` prints.
  // @see docs/reviews.md
  const pendingReviews = new Map<string, IssueDto[]>();
  const issueOf = (id: string): IssueDto | undefined => {
    const node = nodes[id];
    return node?.kind === 'issue' ? node : undefined;
  };
  if (sequence) {
    for (const issue of nodesOfKind(nodes, 'issue')) {
      if (!sequence.has(issue.id) || !isGatedParent(config, issue, issueOf)) continue;
      if (isTerminal(config, issue)) continue;
      const open = childrenOf(nodes, issue.id, index).filter(
        (child): child is IssueDto =>
          child.kind === 'issue' && (!isTerminal(config, child) || isUnverifiedIssue(config, child)),
      );
      if (open.length) pendingReviews.set(issue.id, open);
    }
  }
  const units = [
    ...work,
    ...reviewUnitsOf(nodes, config, index),
    ...[...pendingReviews.keys()].map((id) => nodes[id] as IssueDto),
  ];
  const focus = resourceNamed(nodes, options.resourceId);
  // A board planning by queue reads no period at all: nothing is parked and no
  // squad owns a sprint, exactly as `scheduleOf` has it in the engine.
  const periods = plansWithPeriods(config);
  const routing = focus ? routingFor(nodes, focus, periods) : null;
  const under = options.under && nodes[options.under]?.kind === 'issue' ? options.under : null;
  const scope = queueScopeOf(config);
  const parentOf = parentLookup(nodes);
  // The engine leaves an excluded issue out of `candidatesFor`, so the queue
  // neither offers it nor lists it as waiting. Work already in progress or
  // finished stays, because somebody holds it.
  const outOfQueue = (entry: QueueCard): boolean =>
    queueExclusionOf(entry.issue.id, scope, parentOf) !== null;

  const card = (issue: IssueDto): QueueCard => {
    const route = routing?.route(issue) ?? null;
    const pool = route === 'pool' ? (nodes[issue.assignee ?? ''] as ResourceDto) : null;
    return {
      issue,
      blockedBy: [...blockersOf(nodes, config, issue, index), ...(pendingReviews.get(issue.id) ?? [])],
      unblocks: (dependents[issue.id] ?? []).length,
      effort: issueEffort(config, issue),
      lineage: lineageOf(nodes, issue),
      route,
      pool,
      step: sequence?.get(issue.id) ?? null,
    };
  };

  /*
   * Narrowed to one resource, each section asks the engine's question for it:
   * in progress and finished are *its own* work (`currentTasks`,
   * `previousTasks`), and what is offered or waiting is whatever routes to it
   * — directly or through a pool — inside a sprint its squad may work in.
   */
  const mine = (issue: IssueDto): boolean => !focus || issue.assignee === focus.id;
  const routed = (issue: IssueDto): boolean => !routing || routing.offered(issue);

  const cards = units
    .filter((issue) => !needle || matches(issue, needle))
    .filter((issue) => !under || isInside(nodes, issue, under))
    .filter((issue) =>
      isTerminal(config, issue) || isActive(config, issue) ? mine(issue) : routed(issue),
    )
    .map(card);

  // The fallback for a card the engine has not ranked: its own order with the
  // schedule taken out — priority, column, the feature already moving, then
  // how much finishing one releases. @see src/shared/cohesion.ts
  const stayPut = cohesionOrder(nodes, config, index);
  const byLocalOrder = (a: QueueCard, b: QueueCard): number =>
    priorityRank(config, a.issue) - priorityRank(config, b.issue) ||
    statusRank(config, a.issue) - statusRank(config, b.issue) ||
    stayPut(a.issue, b.issue) ||
    b.unblocks - a.unblocks ||
    idSerial(a.issue.id) - idSerial(b.issue.id);

  // The engine's step first; whatever it has not ranked comes after, locally.
  const byQueueOrder = (a: QueueCard, b: QueueCard): number => {
    if (a.step !== null && b.step !== null) return a.step - b.step;
    if (a.step !== null) return -1;
    if (b.step !== null) return 1;
    return byLocalOrder(a, b);
  };

  const open = cards.filter((entry) => !isTerminal(config, entry.issue));
  const active = open.filter((entry) => isActive(config, entry.issue));
  const waiting = open.filter((entry) => !isActive(config, entry.issue));

  // The engine withholds work in a switched-off period from `nextTasks`
  // (isParked in `candidatesFor`, since 1ce4a73).  The Digest already does
  // the same; without this guard the Queue's Ready lane would offer work
  // that `lpm task next` refuses, which is exactly the disagreement
  // the board must never show.  Active work and blocked work are left alone:
  // hiding in-flight work would be worse than showing it, and blocked-in-
  // parked work may still be relevant to a planner looking at the queue.
  //
  // Walks the parent chain: parking an increment parks its sprints too.
  const parked = (issue: IssueDto): boolean => {
    if (!periods || !issue.period) return false;
    const seen = new Set<string>();
    let current: string | null = issue.period;
    while (current && !seen.has(current)) {
      seen.add(current);
      const period: NodeDto | undefined = nodes[current];
      if (!period || period.kind !== 'period') break;
      if ((period as { active?: boolean | null }).active === false) return true;
      current = period.parentId;
    }
    return false;
  };

  // A flag withholds work whatever column it sits in, as `candidatesFor` does:
  // it says the work has stopped and needs a person. It is listed as waiting
  // rather than dropped, so the queue says why it is not offering it.
  const held = (entry: QueueCard): boolean => entry.blockedBy.length > 0 || !!entry.issue.flag;
  const offered = waiting.filter((entry) => !outOfQueue(entry));
  const ready = offered.filter((entry) => !held(entry) && !parked(entry.issue));

  return {
    ready: ready.sort(byQueueOrder),
    active: active.sort(byQueueOrder),
    blocked: offered.filter(held).sort(byQueueOrder),
    done: cards
      .filter((entry) => isTerminal(config, entry.issue))
      .sort((a, b) =>
        (b.issue.updated ?? b.issue.created ?? '').localeCompare(
          a.issue.updated ?? a.issue.created ?? '',
        ),
      )
      .slice(0, options.doneLimit ?? DONE_LIMIT),
    total: units.length,
    forResource: focus,
    // A review adds no effort: the effort of a parent estimates its children.
    workload: focus && routing ? workloadOf(work, config, focus, routing) : null,
  };
}

/**
 * Who starting a card in a narrowed queue should assign it to, or null to
 * leave the assignee alone.
 *
 * Starting work from somebody's queue means *they* are taking it, which is what
 * `lpm task start` writes too: work parked in a pool they cover becomes theirs,
 * or it would leave their queue the moment it started. A pool's own queue has
 * nobody to hand the work to, so it stays where it is.
 */
export function claimantFor(issue: IssueDto, forResource: ResourceDto | null): string | null {
  if (!forResource || forResource.generic || issue.assignee === forResource.id) return null;
  return forResource.id;
}

function resourceNamed(nodes: WorkingNodes, id: string | null | undefined): ResourceDto | null {
  const node = id ? nodes[id] : undefined;
  return node?.kind === 'resource' ? node : null;
}

interface Routing {
  /** How work reaches the resource, ignoring whether it is ready. */
  route(issue: IssueDto): WorkRoute | null;
  /** Whether the queue would offer it to the resource at all. */
  offered(issue: IssueDto): boolean;
}

/**
 * The engine's routing rule over the working copy: `routeWork` for whose work
 * it is, and the squad owning its sprint for whether this resource may take it
 * — which only applies while the board plans with its periods.
 * @see src/shared/routing.ts
 */
function routingFor(nodes: WorkingNodes, resource: ResourceDto, periods: boolean): Routing {
  const isPool = (id: string): boolean => {
    const node = nodes[id];
    return node?.kind === 'resource' && node.generic;
  };
  const periodOf = (id: string): PeriodDto | undefined => {
    const node = nodes[id];
    return node?.kind === 'period' ? node : undefined;
  };
  const squadAdmits = (issue: IssueDto): boolean => {
    if (!periods || !issue.period) return true;
    const squadId = owningSquad(issue.period, periodOf);
    const squad = squadId ? nodes[squadId] : undefined;
    // A squad the board no longer has filters nothing, exactly as in the engine.
    return squad?.kind !== 'squad' || squad.members.includes(resource.id);
  };
  const route = (issue: IssueDto): WorkRoute | null => routeWork(issue.assignee, resource, isPool);
  return { route, offered: (issue) => route(issue) !== null && squadAdmits(issue) };
}

function workloadOf(
  units: IssueDto[],
  config: ConfigDto,
  resource: ResourceDto,
  routing: Routing,
): Workload {
  const workload: Workload = {
    resource,
    assigned: 0,
    pooled: 0,
    assignedIssues: 0,
    pooledIssues: 0,
    capacity: resource.capacity,
  };
  for (const issue of units) {
    if (isTerminal(config, issue)) continue;
    const route = routing.route(issue);
    if (route === 'direct') {
      workload.assigned += issueEffort(config, issue);
      workload.assignedIssues += 1;
    } else if (route === 'pool' && routing.offered(issue)) {
      workload.pooled += issueEffort(config, issue);
      workload.pooledIssues += 1;
    }
  }
  return workload;
}

/**
 * The queue as it is read: one column, top to bottom.
 *
 * What is being worked on comes first, because it is the head of the queue —
 * the work that has already been taken off it. Then what comes next, in the
 * order it will be offered, which is the part of the panel people read for.
 * Then what is waiting, saying what it waits on, and last the tail of finished
 * work, folded because it is history rather than queue.
 */
export type SectionId = 'now' | 'next' | 'waiting' | 'done';

export interface QueueSection {
  id: SectionId;
  label: string;
  hint: string;
  cards: QueueCard[];
  /** The lane a card dropped here moves into, or null where a drop means nothing. */
  dropsInto: 'ready' | 'active' | 'done' | null;
  /**
   * Whether the position in the queue is worth a number. Without the engine's
   * sequence only the line itself is numbered, by position; with it, every
   * card the sequence reaches carries its step — see `markerOf`.
   */
  numbered: boolean;
  /** Folded until somebody opens it. */
  folded: boolean;
  empty: string;
}

export function queueSections(queue: QueueBoard): QueueSection[] {
  const whose = queue.forResource ? ` for ${queue.forResource.title}` : '';
  return [
    {
      id: 'now',
      label: 'In progress',
      hint: 'Being worked on',
      cards: queue.active,
      dropsInto: 'active',
      numbered: false,
      folded: false,
      empty: queue.forResource
        ? `${queue.forResource.title} has nothing in progress.`
        : 'Nothing started. Drag an issue here to start it.',
    },
    {
      id: 'next',
      label: 'Up next',
      hint: 'Ready to start, in the order the queue offers it',
      cards: queue.ready,
      dropsInto: 'ready',
      numbered: true,
      folded: false,
      empty: queue.total ? `Nothing ready${whose}.` : 'No issues yet.',
    },
    {
      id: 'waiting',
      label: 'Waiting',
      hint: 'Blocked by unfinished work, or flagged',
      cards: queue.blocked,
      // A blocked issue is blocked by the graph, not by its status: no drop
      // can put something here, only finishing what it waits on takes it out.
      dropsInto: null,
      numbered: false,
      folded: false,
      empty: `Nothing waiting${whose}.`,
    },
    {
      id: 'done',
      label: 'Recently finished',
      hint: 'The tail of the queue, newest first',
      cards: queue.done,
      dropsInto: 'done',
      numbered: false,
      folded: true,
      empty: 'Nothing finished yet.',
    },
  ];
}

/** The titles of the issues above this one, outermost first. */
function lineageOf(nodes: WorkingNodes, issue: IssueDto): string[] {
  const chain: string[] = [];
  const seen = new Set([issue.id]);
  let parentId = issue.parentId;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = nodes[parentId];
    if (!parent) break;
    chain.unshift(parent.title);
    parentId = parent.parentId;
  }
  return chain;
}

/**
 * What finishing this card would release: the issues waiting on it that have
 * nothing else unfinished in the way. It is the number that makes a queue an
 * order rather than a list.
 */
export function wouldRelease(
  nodes: WorkingNodes,
  config: ConfigDto,
  issue: IssueDto,
  index?: NodeIndex,
): IssueDto[] {
  const dependents = dependentsIndex(nodes, index);
  const finished = new Set(subtreeIds(nodes, issue.id, index));
  return (dependents[issue.id] ?? [])
    .map((id) => nodes[id])
    .filter((node): node is IssueDto => node?.kind === 'issue')
    .filter((waiting) =>
      blockersOf(nodes, config, waiting, index).every((blocker) => finished.has(blocker.id)),
    );
}

/**
 * What the round marker beside a card says.
 *
 * With the engine's sequence, a card's step: one numbering that runs through
 * every section, so "In progress" reads 1–3, "Up next" carries on from 4, and a
 * waiting card says where it will come up once what it waits on is done. A
 * card the sequence does not hold says nothing in a waiting section (the engine
 * never reaches it) and a dash in the line (it has not been pushed yet).
 * Without a sequence, the line is numbered by position as it always was.
 */
export function markerOf(
  card: QueueCard,
  section: QueueSection,
  position: number,
  sequenced: boolean,
): string {
  if (section.id === 'done') return '✓';
  if (!sequenced) return section.numbered ? `${position + 1}` : '';
  if (card.step !== null) return `${card.step}`;
  return section.id === 'next' ? '–' : '';
}

/** The tooltip on a card's marker, so the number explains itself. */
export function markerTitle(card: QueueCard, section: QueueSection, sequenced: boolean): string {
  if (section.id === 'done') return 'Finished';
  if (!sequenced) return section.numbered ? 'Position in the queue' : '';
  if (card.step !== null) {
    return section.id === 'waiting'
      ? `Step ${card.step} in the queue, once what it waits on is finished`
      : `Step ${card.step} in the order the queue hands work out (lpm queue simulate)`;
  }
  if (section.id === 'next') return 'Not on the board yet: it is numbered once the edit is pushed';
  if (section.id === 'now') {
    return card.issue.flag
      ? 'Flagged: the queue does not carry on with it until somebody clears the flag'
      : '';
  }
  return section.id === 'waiting'
    ? 'Never reached: it waits on work this queue does not finish, or is flagged'
    : '';
}

/**
 * One issue of the hierarchy that holds queue work (an epic, a feature), or one
 * open work unit inside it.
 */
export interface QueueScope {
  issue: IssueDto;
  /** How far below the top of the tree, for indentation. 0 at the top. */
  level: number;
  /** Open work units inside it. 0 for a work unit. */
  open: number;
  /** True for a work unit, which is a card of the queue and holds no others. */
  unit: boolean;
  /** The id of the excluded issue that keeps it out of the queue, or null. */
  excludedBy: string | null;
  /**
   * How many issues inside it are switched the other way: the exceptions
   * inside an excluded issue, or the exclusions inside an offered one.
   */
  differs: number;
}

/**
 * The part of the plan that the queue editor shows, in the order of the tree:
 * each issue that holds queue work, then what is inside it, down to the open
 * work units. A finished work unit is left out, unless `lists` names it: the
 * reader must be able to remove the entry.
 *
 * `lists` is the choice that the editor is building, so a row shows its state
 * before it is saved.
 */
export function queueTree(
  nodes: WorkingNodes,
  config: ConfigDto,
  lists: QueueScopeLists,
  index?: NodeIndex,
): QueueScope[] {
  const parentOf = parentLookup(nodes);
  const listed = new Set([...lists.excluded, ...lists.included]);
  const open = new Map<string, number>();
  const units = new Set<string>();
  for (const unit of workUnitsOf(nodes, config, index)) {
    const finished = isTerminal(config, unit);
    if (!finished || listed.has(unit.id)) units.add(unit.id);
    for (const id of ancestorIds(unit.id, parentOf)) {
      open.set(id, (open.get(id) ?? 0) + (finished ? 0 : 1));
    }
  }

  // An entry counts in each issue above it whose own state is the other one.
  const differs = new Map<string, number>();
  for (const id of listed) {
    const out = queueExclusionOf(id, lists, parentOf) !== null;
    for (const above of ancestorIds(id, parentOf)) {
      if ((queueExclusionOf(above, lists, parentOf) !== null) === out) continue;
      differs.set(above, (differs.get(above) ?? 0) + 1);
    }
  }

  const children = new Map<string | null, IssueDto[]>();
  for (const id of new Set([...open.keys(), ...units])) {
    const node = nodes[id];
    if (node?.kind !== 'issue') continue;
    const list = children.get(node.parentId) ?? [];
    list.push(node);
    children.set(node.parentId, list);
  }

  const rows: QueueScope[] = [];
  const visit = (parentId: string | null, level: number): void => {
    const inside = (children.get(parentId) ?? []).sort((a, b) => idSerial(a.id) - idSerial(b.id));
    for (const issue of inside) {
      rows.push({
        issue,
        level,
        open: open.get(issue.id) ?? 0,
        unit: units.has(issue.id) && !open.has(issue.id),
        excludedBy: queueExclusionOf(issue.id, lists, parentOf),
        differs: differs.get(issue.id) ?? 0,
      });
      visit(issue.id, level + 1);
    }
  };
  visit(null, 0);
  return rows;
}

/** The ids above an issue, nearest first. Stops at a cycle. */
function ancestorIds(id: string, parentOf: ParentOf): string[] {
  const chain: string[] = [];
  const seen = new Set([id]);
  let current = parentOf(id);
  while (current && !seen.has(current)) {
    seen.add(current);
    chain.push(current);
    current = parentOf(current);
  }
  return chain;
}

/**
 * The issues that hold queue work, without the work units: the choices of the
 * picker **Under**.
 */
export function queueScopes(
  nodes: WorkingNodes,
  config: ConfigDto,
  lists: QueueScopeLists,
  index?: NodeIndex,
): QueueScope[] {
  return queueTree(nodes, config, lists, index).filter((row) => !row.unit);
}

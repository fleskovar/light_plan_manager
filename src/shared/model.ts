/**
 * The board as it travels over the wire.
 *
 * These types mirror `src/core/model` with the filesystem stripped out: no
 * `dir`, no `file`, no absolute paths. They are declared here rather than
 * re-exported from core so the browser bundle never reaches into the engine,
 * and so a change to core's internals is a deliberate change to the API rather
 * than an accidental one.
 *
 * Nothing in this folder imports anything. It compiles for Node and for the
 * browser, and both sides of the API depend on it.
 */

import type { ActionBadgeDto, ActionTriggerRefDto } from './actions.js';
import type { IssueConditionsDto } from './conditions.js';
import { DERIVED_FLAG } from './flag-rollup.js';
import type { QueueScopeLists } from './queue-scope.js';
import type { ParamDefs } from './template-params.js';
import type { WorkBranchRule } from './work-branch.js';

export type NodeKind = 'issue' | 'period' | 'resource' | 'squad' | 'template';

export const NODE_KINDS: readonly NodeKind[] = [
  'issue',
  'period',
  'resource',
  'squad',
  'template',
];

export type AttributeType =
  | 'string'
  | 'text'
  | 'int'
  | 'float'
  | 'bool'
  | 'date'
  | 'enum'
  | 'array';

export interface AttributeDto {
  name: string;
  type: AttributeType;
  description?: string;
  required?: boolean;
  default?: unknown;
  /** Allowed values; present only for `enum`. */
  values?: string[];
}

export interface TypeDto {
  name: string;
  kind: NodeKind;
  label: string;
  /** Folder depth this type must sit at, which is its index in the hierarchy. */
  depth: number;
  attributes: AttributeDto[];
  /** True for a resource type that describes a pool rather than a person. */
  generic: boolean;
  /**
   * True for an issue type whose work is taken whole: it carries work even when
   * it has children, and what is nested inside it does not.
   */
  atomic: boolean;
  /**
   * True for an issue type whose body holds a question set (`questions.ts`).
   * Absent in a file that `lpm export` wrote before the flag existed.
   */
  questions?: boolean;
  /**
   * True for an issue type with `rollup: review`: when every child is
   * terminal, the issue waits for review instead of closing. Absent in a file
   * that `lpm export` wrote before the key existed.
   */
  gated?: boolean;
  /** The rule for the work branch of an issue type (`work-branch.ts`). Absent when the type has none. */
  branch?: WorkBranchRule;
}

export interface StatusDto {
  id: string;
  label: string;
  terminal: boolean;
  active: boolean;
  /**
   * True for a status of the review gate (`review: true`). Absent in a file
   * that `lpm export` wrote before the key existed.
   */
  review?: boolean;
}

export interface ConfigDto {
  /** Directory name of the checkout the server was started in. */
  boardName: string;
  statuses: StatusDto[];
  defaultStatus: string;
  /** Every declared type, in every namespace, keyed by name. */
  types: Record<string, TypeDto>;
  /** Type names allowed at each depth, per namespace. Index is the depth. */
  hierarchy: Record<NodeKind, string[][]>;
  hasPeriods: boolean;
  hasResources: boolean;
  hasSquads: boolean;
  /** Attribute name the board ranks work by, or an empty string. */
  priorityAttribute: string;
  /** Attribute name the board measures effort with, or an empty string. */
  effortAttribute: string;
  /**
   * How the board plans, as it is in force — `queue` on a board with no period
   * types. Board truth, read from `planning:` in config.yml, so every view and
   * every teammate works the same queue. A file `lpm export` wrote before this
   * existed has none; read it through `plansWithPeriods`.
   */
  planning: Planning;
  /**
   * The ids of the issues that the queue does not offer, as the key
   * `queue_excluded` in config.yml holds them. An excluded issue also excludes
   * every issue inside it. Absent in a file that `lpm export` wrote before the
   * key existed. Read it with `queueScopeOf`.
   */
  queueExcluded?: string[];
  /**
   * The ids of the issues that the queue offers although an ancestor is
   * excluded, as the key `queue_included` in config.yml holds them. Absent in
   * a file that `lpm export` wrote before the key existed. Read it with
   * `queueScopeOf`.
   */
  queueIncluded?: string[];
}

/** The two lists that decide which issues the queue offers. Each is empty when the config holds none. */
export function queueScopeOf(
  config: Pick<ConfigDto, 'queueExcluded' | 'queueIncluded'>,
): QueueScopeLists {
  return { excluded: config.queueExcluded ?? [], included: config.queueIncluded ?? [] };
}

/**
 * How a board decides what happens next.
 *
 * `periods` plans with the calendar: increments, sprints, and the drawer's
 * Periods and Gantt tabs. `queue` reads the whole board as one increment holding
 * one sprint holding everything — the queue ignores every period and the app
 * stops drawing them — while every document keeps its `period:`, so switching
 * back is lossless.
 */
export type Planning = 'periods' | 'queue';

/**
 * Whether the app should show the timeline at all: period badges, period
 * fields, the Periods and Gantt tabs. A board planning by queue has them on
 * disk and out of sight. Absent `planning` is an older export, which planned
 * with its periods because nothing else existed.
 */
export function plansWithPeriods(config: Pick<ConfigDto, 'hasPeriods' | 'planning'>): boolean {
  return config.hasPeriods && config.planning !== 'queue';
}

export interface NodeDtoBase {
  kind: NodeKind;
  id: string;
  type: string;
  title: string;
  body: string;
  parentId: string | null;
  depth: number;
  attributes: Record<string, unknown>;
  created?: string;
  updated?: string;
  author?: string;
}

export interface IssueDto extends NodeDtoBase {
  kind: 'issue';
  status: string;
  assignee: string | null;
  period: string | null;
  /**
   * Why work on this issue has stopped — `blocked`, `paused` or `help` — or
   * null when it has not. Raised and cleared straight through rather than
   * queued in a view, so this field is never patched: see `FLAG_REASONS`.
   */
  flag: string | null;
  dependsOn: string[];
  relatesTo: string[];
  /** Files this issue is about, as written: paths, optionally with a line range. */
  relatedFiles: string[];
  /**
   * The actions this issue holds in its `_actions.md`, for the badge on its
   * card. Written straight through rather than queued, so never patched.
   * @see src/shared/actions.ts
   */
  actions: ActionBadgeDto[];
  /** The actions of other issues whose trigger reads this issue. */
  actionTriggers: ActionTriggerRefDto[];
  /**
   * The completion conditions of this issue. Absent when it has none, and in a
   * board file that an older version exported. @see src/shared/condition-gate.ts
   */
  conditions?: IssueConditionsDto;
}

/**
 * Why an issue somebody started has stopped.
 *
 * The engine's own copy is `FLAG_REASONS` in `core/model/types.ts`; this folder
 * imports nothing, so the list lives twice on purpose. They must agree, or the
 * canvas and `lpm flag list` will call the same flag two different things.
 */
export const FLAG_REASONS = ['blocked', 'paused', 'help'] as const;

export type FlagReason = (typeof FLAG_REASONS)[number];

const FLAG_LABELS: Record<string, string> = {
  blocked: 'Blocked',
  paused: 'Paused',
  help: 'Needs help',
  // Not a reason anybody may raise: the roll-up's word for a container standing
  // in front of stopped work. @see src/shared/flag-rollup.ts
  [DERIVED_FLAG]: 'Stopped inside',
};

/**
 * The label a flag is shown with; an unrecognized one is shown as written.
 *
 * `src/core/model/types.ts` carries the same list and the same function for the
 * engine (with a `isFlagReason` guard before the lookup). They must agree, or
 * the canvas and `lpm flag list` will call the same flag two different things.
 */
export function flagLabel(flag: string): string {
  return FLAG_LABELS[flag] ?? flag;
}

export interface PeriodDto extends NodeDtoBase {
  kind: 'period';
  starts?: string;
  ends?: string;
  /**
   * The switch over the dates: `true` runs this period whatever the calendar
   * says, `false` parks it, absent lets the dates decide. Absent is the normal
   * case, so read it through `periodStance` rather than as a boolean.
   */
  active?: boolean;
  /** Id of the squad that owns this period, or null. */
  squad: string | null;
}

export interface ResourceDto extends NodeDtoBase {
  kind: 'resource';
  capacity: number;
  covers: string[];
  /** True when this resource's type is a pool. Denormalized from the type. */
  generic: boolean;
}

export interface SquadDto extends NodeDtoBase {
  kind: 'squad';
  members: string[];
}

/**
 * A registry template on the wire.
 *
 * It carries an *issue* type name in `type`, which is the whole reason the
 * canvas can draw the registry with no new components: a template of a feature
 * resolves through `config.types` to the same label, icon and attributes a
 * feature has. `folder` is the one type only the registry uses.
 */
export interface TemplateDto extends NodeDtoBase {
  kind: 'template';
  description: string;
  /** What this template asks for. Only a root declares any. */
  params: ParamDefs;
  /** True when this is the template somebody instantiates, rather than part of one. */
  root: boolean;
  dependsOn: string[];
  relatesTo: string[];
  relatedFiles: string[];
  /**
   * The actions this template holds in its `_actions.md`. They never fire:
   * `lpm template apply` copies them onto the issues it creates.
   */
  actions: ActionBadgeDto[];
}

export type NodeDto = IssueDto | PeriodDto | ResourceDto | SquadDto | TemplateDto;

/** One entry in a document's work log. */
export interface CommentDto {
  /** 1-based position, which is also the order it was written. */
  index: number;
  at: string;
  author: string;
  body: string;
}

/**
 * One document of the board library (`.lpm/library/<id>.md`), as the list of
 * `GET /api/library` returns it: without the body.
 */
export interface LibraryEntryDto {
  /** The path below `.lpm/library` without `.md`, for example `prompts/code-review`. */
  id: string;
  title: string;
  description: string;
  /** The file, relative to the folder that holds the board folder. */
  path: string;
  /** The modification time of the file, as an ISO date. */
  updated: string;
}

/** One library document with its body, as `GET /api/library/:id` returns it. */
export interface LibraryDocDto extends LibraryEntryDto {
  body: string;
  /** Send it back with an update. The server refuses the update with 409 when the file holds another one. */
  revision: string;
  /** The ids of the issues and templates that reference the document. */
  referencedBy: string[];
}

/** What `GET /api/library` returns: the documents without their bodies, and every folder. */
export interface LibraryListDto {
  /** Sorted by id. */
  documents: LibraryEntryDto[];
  /** Every folder below `.lpm/library`, also an empty one, sorted by path, for example `prompts/review`. */
  folders: string[];
}

/** What `DELETE /api/library-folders/:path` returns. */
export interface LibraryFolderRemovalDto {
  folder: string;
  /** The documents that the delete removed. */
  removed: string[];
  /** The issues and templates that still reference a removed document. */
  referencedBy: string[];
}

/** What `POST /api/library/:id/move` returns. */
export interface LibraryMoveResultDto {
  /** `document` when the id named a document, `folder` when it named a folder. */
  kind: 'document' | 'folder';
  /** Each document that moved, with its old and its new id. A folder move moves several. */
  moved: { from: string; to: string }[];
  /** The issues and templates whose references the move rewrote. */
  rewritten: string[];
  /** The issues and templates that still reference an old id, because the request kept the references. */
  stale: string[];
}

/** What an edit of a library document sends. A key that is absent keeps its value. */
export interface LibraryDocPatch {
  title?: string;
  description?: string;
  body?: string;
  revision?: string;
}

export interface ProblemDto {
  level: 'error' | 'warn';
  path: string;
  message: string;
}

/** Everything the app needs about a board, in one response. */
export interface BoardSnapshot {
  config: ConfigDto;
  issues: IssueDto[];
  periods: PeriodDto[];
  resources: ResourceDto[];
  squads: SquadDto[];
  /** The template registry. Empty on a board that has never written one. */
  templates: TemplateDto[];
  problems: ProblemDto[];
  /** Set every time the board is read, to spot a snapshot going stale. */
  readAt: string;
}

export function isIssue(node: NodeDto): node is IssueDto {
  return node.kind === 'issue';
}

export function isPeriod(node: NodeDto): node is PeriodDto {
  return node.kind === 'period';
}

export function isResource(node: NodeDto): node is ResourceDto {
  return node.kind === 'resource';
}

export function isSquad(node: NodeDto): node is SquadDto {
  return node.kind === 'squad';
}

export function isTemplate(node: NodeDto): node is TemplateDto {
  return node.kind === 'template';
}

/**
 * Every node in a snapshot, in one list.
 *
 * `src/core/validation/shared.ts` carries the same function for the engine,
 * flattening a `LoadedBoard` instead of a `BoardSnapshot`. They must agree
 * on the order; the two data shapes are the reason they stay duplicated.
 */
export function allNodes(snapshot: BoardSnapshot): NodeDto[] {
  return [
    ...snapshot.issues,
    ...snapshot.periods,
    ...snapshot.resources,
    ...snapshot.squads,
    ...snapshot.templates,
  ];
}

/**
 * Type names a document of `kind` may take at `depth`.
 *
 * `src/core/config/lookup.ts` carries the same function for the engine,
 * routing through `hierarchyFor` rather than accessing `config.hierarchy`
 * directly. They must agree; the two config shapes are the reason they stay
 * duplicated.
 */
export function typesAtDepth(config: ConfigDto, kind: NodeKind, depth: number): string[] {
  return config.hierarchy[kind][depth] ?? [];
}

export function typeLabel(config: ConfigDto, type: string): string {
  return config.types[type]?.label ?? type;
}

export function statusOf(config: ConfigDto, id: string): StatusDto | undefined {
  return config.statuses.find((status) => status.id === id);
}

/**
 * What `GET /api/health` answers: the server is up, which board it serves, and
 * which unfinished features it was started with.
 *
 * `experimental` is `lpm ui --experimental`. Without it the server registers
 * no tracker routes (`/api/remotes*`) and the web app shows no tracker surface
 * at all — the Sync tab holds git sharing alone. It is a property of the
 * running server rather than of the board, so it lives here and never in a
 * snapshot or a view.
 */
export interface ServerInfoDto {
  ok: true;
  /** The project folder of the board. For a hub, the folder that holds the central boards. */
  root: string;
  experimental: boolean;
  /** True for the hub that `lpm ui` serves outside a board: it lists central boards and serves none. */
  hub?: boolean;
}

/** What `GET /api/hub` answers on the hub. A board server answers 404 there. */
export interface HubInfoDto {
  hub: true;
  /** The central store: the key `central_store` of the user settings. */
  store: string;
  /** `<store>/.lpm_central`. */
  boardsDir: string;
}

/**
 * One project of the project index, as `GET /api/projects` answers it on a
 * board server and on the hub. The same shape as `ProjectEntry` in the engine.
 */
export interface ProjectEntryDto {
  name: string;
  /** The project folder, or null for a central board without `project.json`. */
  root: string | null;
  /** The board folder. `POST /api/projects/open` and `/reveal` name the project by it. */
  lpmDir: string;
  store: 'local' | 'central';
  keyPrefix: string | null;
  /** ISO time of the last command that recorded the project, or null. */
  lastUsed: string | null;
  state: 'ok' | 'project missing' | 'missing';
}

/**
 * One backup in `<central_store>/.lpm_backups`, as `GET /api/projects/backups`
 * answers it. The same shape as `BoardBackup` in the engine.
 */
export interface BoardBackupDto {
  /** The folder name, for example `shop_backup`. `POST /api/projects/restore` names the backup by it. */
  name: string;
  dir: string;
  /** The project folder. Each project has one backup at most. */
  projectPath: string;
  /** The ISO time of the backup. */
  createdAt: string;
  /** Where the board was at the time of the backup. */
  source: 'local' | 'central';
  sourceDir: string;
  keyPrefix: string | null;
  files: number;
  bytes: number;
}

/** What `GET /api/projects/backups` answers. */
export interface BackupListDto {
  /** The key `central_store` of the user settings, or null when it is absent. */
  store: string | null;
  /** `<store>/.lpm_backups`, or null. */
  backupsDir: string | null;
  backups: BoardBackupDto[];
}

/** The three operations that a server runs in the background. */
export type StoreJobKind = 'move' | 'backup' | 'restore';

/**
 * One background operation of a server: a move between the project and the
 * central store, a backup, or a restore. `GET /api/projects/jobs` lists them.
 */
export interface StoreJobDto {
  id: string;
  kind: StoreJobKind;
  /** The project folder of the board. The page finds the row of the job by it. */
  root: string;
  /** The target store of a move, or null. */
  to: 'local' | 'central' | null;
  state: 'running' | 'done' | 'failed';
  /** The step that runs: `backup`, `copy` or `restore`. Null before the first report. */
  step: 'backup' | 'copy' | 'restore' | null;
  /** `copy` while the files are copied, then `compare` while the copy is checked. */
  phase: 'copy' | 'compare' | null;
  /** The position of the step, from 1. */
  stepIndex: number;
  stepCount: number;
  /** The bytes of the phase that are done, and the bytes of the phase. */
  done: number;
  total: number;
  /** The result on success, or the error on failure. Null while the job runs. */
  message: string | null;
  /** The warnings of a finished job, such as a folder that could not be deleted, or the hints of a failure. */
  notes: string[];
  startedAt: string;
  finishedAt: string | null;
}

/** What `GET /api/projects/self` answers on a board server: where its own board is. */
export interface BoardStoreInfoDto {
  name: string;
  root: string;
  lpmDir: string;
  store: 'local' | 'central';
  /** The key `central_store` of the user settings, or null. */
  centralStore: string | null;
  /** The backup of this board, or null. */
  backup: BoardBackupDto | null;
  /** The background job of this board that runs or ended last, or null. */
  job: StoreJobDto | null;
}

/** One board on the landing page of the hub: `GET /api/hub/boards` answers a list of these. */
export interface CentralBoardDto {
  name: string;
  lpmDir: string;
  keyPrefix: string | null;
  projectPath: string | null;
  /** False when the project folder is gone or its pointer names another board. */
  pointerOk: boolean;
  error: string | null;
}

/**
 * What `GET /api/me` answers: who this checkout says is working — the same
 * identity `lpm task next` uses (`LPM_USER`, then the profile, then
 * `.lpm/local.json`). Like `ServerInfoDto` it belongs to the running server and
 * never to a snapshot, because `lpm export` publishes snapshots and a published
 * board must not carry whoever happened to export it.
 */
export interface CurrentUserDto {
  /** The roster resource the reference names, or null when it names nobody. */
  id: string | null;
  /** The reference as written, or null when no user is set. */
  ref: string | null;
}

/**
 * What `GET /api/queue` answers: the engine's own sequence for one resource or
 * for the whole team — `simulateQueue`, which is `lpm task next` asked again
 * after every step. The queue panel numbers its cards by it, so the order a
 * reviewer reads in the browser is the order developers and agents will be
 * handed work in, and not a second opinion about it.
 *
 * It answers for the board on disk. Work the browser has not pushed yet is not
 * in it, which the panel says rather than guessing a position for.
 */
export interface QueueSequenceDto {
  /** The resource the sequence is for, or null for the whole team. */
  resource: string | null;
  planning: Planning;
  /** The sequence, first step first. */
  steps: QueueStepDto[];
  /** Open work units the sequence never reaches, and why. */
  skipped: QueueSkipDto[];
}

export interface QueueStepDto {
  id: string;
  /** 1-based position in the sequence. */
  order: number;
  /** Already in progress when the sequence was worked out. */
  started: boolean;
  /**
   * `review` for a gated parent offered for review. Absent in a file that
   * `lpm export` wrote before reviews existed, which means `work`.
   */
  stage?: 'work' | 'review';
}

export interface QueueSkipDto {
  id: string;
  /** `SkipReason` in `board/simulate.ts`: flagged, active, routing, squad, parked, blocked, scope, ready. */
  reason: string;
  /** Unfinished blockers left at the end, for `blocked`. */
  blockedBy: string[];
}

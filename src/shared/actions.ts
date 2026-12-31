/**
 * Actions: a command or a prompt that an issue holds, and that light-plan
 * fires once when a condition on the board holds.
 *
 * An issue keeps its actions in `_actions.md` beside its own document. The
 * frontmatter key `actions` holds a list of definitions, and each definition
 * holds its run state in the key `fired`. The body holds the run log.
 * `src/core/storage/actions.ts` reads and writes that file, and this module
 * defines what one entry of the list may contain.
 *
 * The condition is a state of the board, not an event. `lpm actions run`
 * evaluates each condition against the board as it is, and fires each action
 * whose condition holds and whose key `fired` is absent. An action whose
 * condition already holds when somebody adds it fires on the next run.
 *
 * This module imports nothing, so the server, the CLI and the web app parse a
 * definition with the same rules and describe it with the same words.
 * @see docs/actions.md
 */

import type { DateTest, ValueTest } from './action-conditions.js';
import {
  dateTestToRecord,
  describeDateTest,
  describeValueTest,
  parseDateTest,
  parseValueTest,
  valueTestToRecord,
} from './action-conditions.js';

/** When an action runs: `manual` waits for `lpm actions run`, `auto` also runs after each write. */
export const ACTION_MODES = ['manual', 'auto'] as const;
export type ActionMode = (typeof ACTION_MODES)[number];

/** The mode of a definition that names none. */
export const DEFAULT_ACTION_MODE: ActionMode = 'manual';

/**
 * The folder where the command of an action runs. `project` is the project
 * folder of the board. `workspace` is the folder where the files of the work
 * change, which is the git worktree of an agent that has one.
 */
export const ACTION_FOLDERS = ['project', 'workspace'] as const;
export type ActionFolder = (typeof ACTION_FOLDERS)[number];

/** The folder of a definition that names none. */
export const DEFAULT_ACTION_FOLDER: ActionFolder = 'project';

/**
 * The keys that one entry of `actions` can hold. An unknown key is a problem,
 * because a typo in `run_in` would otherwise run the command in the project
 * folder, and the command can still end with exit code 0.
 */
const ACTION_KEYS: readonly string[] = ['id', 'title', 'mode', 'when', 'run_in', 'run', 'prompt', 'timeout', 'fired'];

/**
 * The issues a trigger reads, named by their relation to the issue that holds
 * the action. `upstream` reads the issues in `depends_on`, `downstream` reads
 * the issues whose `depends_on` names the holder, `parent` reads the parent
 * issue, and `children` reads the issues directly inside the holder.
 */
export const ACTION_RELATIONS = ['self', 'upstream', 'downstream', 'parent', 'children'] as const;
export type ActionRelation = (typeof ACTION_RELATIONS)[number];

/** The source of a definition that names none. */
export const DEFAULT_ACTION_SOURCE: ActionRelation = 'self';

/** `all`: every source issue must meet the condition. `any`: one is enough. */
export const ACTION_MATCHES = ['all', 'any'] as const;
export type ActionMatch = (typeof ACTION_MATCHES)[number];

/** The value of `when.flag` that accepts every flag, the roll-up flag included. */
export const ANY_FLAG = 'any';

/**
 * What a run recorded in the key `fired`. `running` is the claim that a runner
 * writes before it starts a command, so that a second runner does not start
 * the same command. `delivered` records an action that has a prompt and no
 * command.
 */
export const ACTION_RESULTS = ['running', 'ok', 'failed', 'delivered'] as const;
export type ActionResult = (typeof ACTION_RESULTS)[number];

/** Seconds a command may run before the runner stops it, when the definition names no `timeout`. */
export const DEFAULT_ACTION_TIMEOUT = 300;

/** An action id: lower-case letters, digits, `-` and `_`, starting with a letter or a digit. */
export const ACTION_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

export interface ActionTrigger {
  /** A relation to the holder, or a list of issue ids (template ids, on a template). */
  source: ActionRelation | string[];
  /** Status ids. A source issue meets the trigger when its status is one of them. Empty: any status. */
  status: string[];
  /** Flag reasons, or `[ANY_FLAG]`. A source issue meets the trigger when its flag is one of them. Empty: flag not read. */
  flag: string[];
  /** Attribute name -> the test its value must pass. Empty: no attribute read. */
  attributes: Record<string, ValueTest>;
  /** Date field -> the test the date must pass. Empty: no date read. @see BUILTIN_DATE_FIELDS */
  dates: Record<string, DateTest>;
  match: ActionMatch;
}

/** The run state of an action, as the key `fired` stores it. */
export interface ActionFired {
  /** ISO timestamp of the run. */
  at: string;
  /** Who ran it: the resource of the checkout, or the git identity. */
  by: string;
  result: ActionResult;
  /** The exit code of the command, or null when there was no command or it did not exit. */
  exitCode: number | null;
  /** The source issues that met the trigger when the action fired. */
  sources: string[];
}

/** One entry of the key `actions`, parsed. */
export interface ActionDef {
  id: string;
  /** What the action does, in a few words. The id when the file names no title. */
  title: string;
  mode: ActionMode;
  when: ActionTrigger;
  /** The folder of the command: the key `run_in`. An action without a command holds the default. */
  runIn: ActionFolder;
  /** A shell command, run in the folder that `runIn` names. */
  run: string | null;
  /** Instructions for the agent or the person who runs the action. */
  prompt: string | null;
  /** Seconds the command may run. */
  timeout: number;
  /** Absent until the action fires. `lpm actions reset` removes it. */
  fired: ActionFired | null;
}

/**
 * Where an action stands, for a badge and a list.
 *
 * - `waiting`: the trigger does not hold.
 * - `due`: the trigger holds and the next run fires the action.
 * - `approval`: the trigger holds, but nobody on this checkout approved the command.
 * - `running`, `done`, `failed`: the key `fired` holds a run.
 */
export const ACTION_STATES = ['waiting', 'due', 'approval', 'running', 'done', 'failed'] as const;
export type ActionState = (typeof ACTION_STATES)[number];

export function actionState(action: ActionDef, met: boolean, approved: boolean): ActionState {
  if (action.fired) {
    if (action.fired.result === 'running') return 'running';
    return action.fired.result === 'failed' ? 'failed' : 'done';
  }
  if (!met) return 'waiting';
  return action.run && !approved ? 'approval' : 'due';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** A list written as a list or as one comma-separated string. */
function textList(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
  }
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value.map((item) => item.trim()).filter(Boolean);
  }
  return null;
}

function oneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

function parseTrigger(raw: unknown, problems: string[]): ActionTrigger {
  const trigger: ActionTrigger = {
    source: DEFAULT_ACTION_SOURCE,
    status: [],
    flag: [],
    attributes: {},
    dates: {},
    match: 'all',
  };
  if (!isRecord(raw)) {
    problems.push('The key "when" must hold "source" and a "status", a "flag", "attributes" or "dates".');
    return trigger;
  }

  const source = raw.source;
  if (source !== undefined) {
    if (oneOf(ACTION_RELATIONS, source)) trigger.source = source;
    else {
      const ids = textList(source);
      // A lower-case word is a relation with a typo ("upsteam"), never an issue id.
      const typo = typeof source === 'string' && /^[a-z]+$/.test(source.trim());
      if (ids && ids.length && !typo) {
        trigger.source = ids;
      } else {
        problems.push(
          `"when.source" must be one of ${ACTION_RELATIONS.join(', ')}, or a list of issue ids.`,
        );
      }
    }
  }

  const status = textList(raw.status);
  if (status === null) problems.push('"when.status" must be a status id or a list of them.');
  else trigger.status = status;

  const flag = textList(raw.flag);
  if (flag === null) problems.push(`"when.flag" must be a flag reason, a list of them, or "${ANY_FLAG}".`);
  else trigger.flag = flag;

  if (raw.match !== undefined) {
    if (oneOf(ACTION_MATCHES, raw.match)) trigger.match = raw.match;
    else problems.push(`"when.match" must be ${ACTION_MATCHES.join(' or ')}.`);
  }

  if (raw.attributes !== undefined && raw.attributes !== null) {
    if (!isRecord(raw.attributes)) problems.push('"when.attributes" must map attribute names to tests.');
    else {
      for (const [name, value] of Object.entries(raw.attributes)) {
        const test = parseValueTest(name, value, problems);
        if (test) trigger.attributes[name] = test;
      }
    }
  }
  if (raw.dates !== undefined && raw.dates !== null) {
    if (!isRecord(raw.dates)) problems.push('"when.dates" must map date fields to tests.');
    else {
      for (const [field, value] of Object.entries(raw.dates)) {
        const test = parseDateTest(field, value, problems);
        if (test) trigger.dates[field] = test;
      }
    }
  }

  const named = trigger.status.length + trigger.flag.length + Object.keys(trigger.attributes).length + Object.keys(trigger.dates).length;
  // A test that did not parse has its own problem already, so it still counts as named.
  const entries = (value: unknown): number => (isRecord(value) ? Object.keys(value).length : 0);
  const unreadable = entries(raw.attributes) + entries(raw.dates) > 0;
  if (!named && !unreadable) {
    problems.push('"when" must name a "status", a "flag", "attributes" or "dates".');
  }
  return trigger;
}

function parseFired(raw: unknown, problems: string[]): ActionFired | null {
  if (raw === undefined || raw === null) return null;
  if (!isRecord(raw) || !text(raw.at) || !oneOf(ACTION_RESULTS, raw.result)) {
    problems.push(
      `"fired" must hold "at" and a "result" (${ACTION_RESULTS.join(', ')}). Run \`lpm actions reset\` to clear it.`,
    );
    // The action still counts as fired: a damaged record must not run a command a second time.
    return { at: text(isRecord(raw) ? raw.at : null) ?? '', by: '', result: 'failed', exitCode: null, sources: [] };
  }
  const code = raw.exit_code;
  return {
    at: text(raw.at)!,
    by: text(raw.by) ?? '',
    result: raw.result,
    exitCode: typeof code === 'number' && Number.isInteger(code) ? code : null,
    sources: textList(raw.sources) ?? [],
  };
}

export interface ParsedAction {
  /** Null when the entry has no usable id. */
  action: ActionDef | null;
  /** Each sentence says what is wrong with the entry. Empty for a valid entry. */
  problems: string[];
}

/**
 * Parse one entry of the key `actions`.
 *
 * An entry with problems still returns its definition when it has an id, so
 * that a list can show it and `lpm actions reset` can clear it. The runner
 * fires only an entry with no problems.
 */
export function parseAction(raw: unknown): ParsedAction {
  const problems: string[] = [];
  if (!isRecord(raw)) return { action: null, problems: ['An action must be a mapping with an "id".'] };

  const id = text(raw.id);
  if (!id) return { action: null, problems: ['An action has no "id".'] };
  if (!ACTION_ID_PATTERN.test(id)) {
    problems.push(`The id "${id}" must use lower-case letters, digits, "-" and "_".`);
  }

  let mode: ActionMode = DEFAULT_ACTION_MODE;
  if (raw.mode !== undefined) {
    if (oneOf(ACTION_MODES, raw.mode)) mode = raw.mode;
    else problems.push(`"mode" must be ${ACTION_MODES.join(' or ')}.`);
  }

  const unknown = Object.keys(raw).filter((key) => raw[key] !== undefined && !ACTION_KEYS.includes(key));
  if (unknown.length) {
    problems.push(`Unknown key "${unknown.join('", "')}". An action can hold ${ACTION_KEYS.join(', ')}.`);
  }

  const run = text(raw.run);
  const prompt = text(raw.prompt);
  if (raw.run !== undefined && raw.run !== null && typeof raw.run !== 'string') problems.push('"run" must be text.');
  if (raw.prompt !== undefined && raw.prompt !== null && typeof raw.prompt !== 'string') problems.push('"prompt" must be text.');
  if (!run && !prompt) problems.push('An action must have a "run" command, a "prompt", or both.');

  let runIn: ActionFolder = DEFAULT_ACTION_FOLDER;
  if (raw.run_in !== undefined) {
    if (!oneOf(ACTION_FOLDERS, raw.run_in)) problems.push(`"run_in" must be ${ACTION_FOLDERS.join(' or ')}.`);
    else if (!run) problems.push('"run_in" needs a "run" command, because it names the folder of the command.');
    else runIn = raw.run_in;
  }
  if (runIn === 'workspace' && mode === 'auto') {
    problems.push(
      '"run_in: workspace" needs "mode: manual". The next write of any person or agent fires an auto action, so its folder would depend on who made that write.',
    );
  }

  let timeout = DEFAULT_ACTION_TIMEOUT;
  if (raw.timeout !== undefined) {
    if (typeof raw.timeout === 'number' && Number.isInteger(raw.timeout) && raw.timeout > 0) timeout = raw.timeout;
    else problems.push('"timeout" must be a whole number of seconds above 0.');
  }

  return {
    action: {
      id,
      title: text(raw.title) ?? id,
      mode,
      when: parseTrigger(raw.when, problems),
      runIn,
      run,
      prompt,
      timeout,
      fired: parseFired(raw.fired, problems),
    },
    problems,
  };
}

/**
 * The YAML mapping of a definition, in the order a person reads it. Keys at
 * their default are left out, so a file written by light-plan stays as short
 * as one written by hand.
 */
export function actionToRecord(action: ActionDef): Record<string, unknown> {
  const when: Record<string, unknown> = { source: action.when.source };
  if (action.when.status.length) when.status = action.when.status;
  if (action.when.flag.length) when.flag = action.when.flag;
  if (Object.keys(action.when.attributes).length) {
    when.attributes = Object.fromEntries(
      Object.entries(action.when.attributes).map(([name, test]) => [name, valueTestToRecord(test)]),
    );
  }
  if (Object.keys(action.when.dates).length) {
    when.dates = Object.fromEntries(
      Object.entries(action.when.dates).map(([field, test]) => [field, dateTestToRecord(test)]),
    );
  }
  if (action.when.match !== 'all') when.match = action.when.match;

  const record: Record<string, unknown> = { id: action.id };
  if (action.title !== action.id) record.title = action.title;
  record.mode = action.mode;
  record.when = when;
  if (action.runIn !== DEFAULT_ACTION_FOLDER) record.run_in = action.runIn;
  if (action.run) record.run = action.run;
  if (action.prompt) record.prompt = action.prompt;
  if (action.timeout !== DEFAULT_ACTION_TIMEOUT) record.timeout = action.timeout;
  if (action.fired) record.fired = firedToRecord(action.fired);
  return record;
}

export function firedToRecord(fired: ActionFired): Record<string, unknown> {
  const record: Record<string, unknown> = { at: fired.at, by: fired.by, result: fired.result };
  if (fired.exitCode !== null) record.exit_code = fired.exitCode;
  if (fired.sources.length) record.sources = fired.sources;
  return record;
}

function sourceWords(source: ActionTrigger['source'], match: ActionMatch): string {
  if (Array.isArray(source)) {
    if (source.length === 1) return source[0]!;
    return `${match === 'all' ? 'each of' : 'one of'} ${source.join(', ')}`;
  }
  switch (source) {
    case 'self':
      return 'this issue';
    case 'parent':
      return 'the parent issue';
    case 'upstream':
      return match === 'all' ? 'every upstream issue' : 'one upstream issue';
    case 'downstream':
      return match === 'all' ? 'every downstream issue' : 'one downstream issue';
    case 'children':
      return match === 'all' ? 'every child issue' : 'one child issue';
  }
}

/**
 * The trigger in one line: "when every upstream issue is done", "when this
 * issue is in_progress, where needed_by is on or before today+2".
 */
export function describeTrigger(trigger: ActionTrigger): string {
  const states: string[] = [];
  if (trigger.status.length) states.push(`is ${trigger.status.join(' or ')}`);
  if (trigger.flag.length) {
    states.push(
      trigger.flag.includes(ANY_FLAG) ? 'is flagged' : `is flagged ${trigger.flag.join(' or ')}`,
    );
  }
  const tests = [
    ...Object.entries(trigger.attributes).map(([name, test]) => describeValueTest(name, test)),
    ...Object.entries(trigger.dates).map(([field, test]) => describeDateTest(field, test)),
  ];
  const source = sourceWords(trigger.source, trigger.match);
  if (!tests.length) return `when ${source} ${states.join(' and ')}`;
  if (!states.length) return `when ${source} meets: ${tests.join(' and ')}`;
  return `when ${source} ${states.join(' and ')}, where ${tests.join(' and ')}`;
}

/** The command that fires an action from the worktree of its issue, for a hint and for the brief. */
export function runActionCommand(issue: string, action: string): string {
  return `lpm actions run ${issue} ${action}`;
}

// -- what crosses the wire ---------------------------------------------------

/** One action on an issue card: enough for the badge and its tooltip. */
export interface ActionBadgeDto {
  id: string;
  title: string;
  mode: ActionMode;
  state: ActionState;
}

/** An action of another issue whose trigger reads this issue. */
export interface ActionTriggerRefDto {
  /** The issue that holds the action. */
  issue: string;
  action: string;
  title: string;
  mode: ActionMode;
  state: ActionState;
}

/** One action with everything the panel shows. */
export interface ActionDto {
  id: string;
  title: string;
  mode: ActionMode;
  when: ActionTrigger;
  /** `describeTrigger(when)`, so every front end prints the same sentence. */
  trigger: string;
  runIn: ActionFolder;
  run: string | null;
  prompt: string | null;
  timeout: number;
  fired: ActionFired | null;
  state: ActionState;
  /** True when the trigger holds on the board now. */
  met: boolean;
  /** The source issues the trigger reads now. */
  sources: string[];
  /** The source issues that meet the condition now. */
  matched: string[];
  /** False when the action has a command that nobody on this checkout approved. */
  approved: boolean;
  /** What is wrong with the definition. The runner does not fire an action with problems. */
  problems: string[];
}

/** The workspace of a process that serves the board for its full life, such as `lpm ui`. */
export interface ActionWorkspaceDto {
  folder: string;
  /** The git branch that the folder is on. Null outside a repository, or when no branch is checked out. */
  branch: string | null;
}

/** One entry of the run log in the body of `_actions.md`. */
export interface ActionLogEntryDto {
  at: string;
  action: string;
  /** A value of `ActionResult`, or `reset`. */
  result: string;
  /** The markdown below the heading: who, the exit code, the output, the prompt. */
  text: string;
}

/** The actions of one issue, for its panel. */
export interface IssueActionsDto {
  issue: string;
  actions: ActionDto[];
  /** Oldest first. */
  log: ActionLogEntryDto[];
  /** Problems with the file itself, such as YAML that does not parse. */
  problems: string[];
}

/** Every action on the board, for the Actions tab. */
export interface BoardActionDto extends ActionDto {
  issue: string;
  issueTitle: string;
}

export interface BoardActionsDto {
  actions: BoardActionDto[];
  /** False when this checkout runs no commands: see `LPM_AUTO_ACTIONS`. */
  autoEnabled: boolean;
}

/** A definition as the panel and the MCP tool send it. Absent keys take their defaults. */
export interface ActionInputDto {
  id: string;
  title?: string;
  mode?: ActionMode;
  when: {
    source?: ActionRelation | string[];
    status?: string[];
    flag?: string[];
    /** Attribute name -> a value, a list of values, or a mapping of operators. */
    attributes?: Record<string, unknown>;
    /** Date field -> a date reference, or a mapping of operators. */
    dates?: Record<string, unknown>;
    match?: ActionMatch;
  };
  /** Only with a command. Absent: the project folder. */
  run_in?: ActionFolder;
  run?: string | null;
  prompt?: string | null;
  timeout?: number;
}

/**
 * What one run did to one action.
 *
 * - `ok`, `failed`, `delivered`: the action fired and the key `fired` records it.
 * - `approval`: the trigger holds, but the command is not approved. Nothing ran.
 * - `taken`: another runner fired the action first. Nothing ran.
 * - `due`: a dry run found the action due. Nothing ran.
 * - `needs_issue`: the action is due and its command runs in the workspace, but
 *   the run named no issue. Nothing ran, and the action stays due.
 */
export const ACTION_OUTCOMES = ['ok', 'failed', 'delivered', 'approval', 'taken', 'due', 'needs_issue'] as const;
export type ActionOutcome = (typeof ACTION_OUTCOMES)[number];

export interface ActionRunDto {
  issue: string;
  issueTitle: string;
  action: string;
  title: string;
  mode: ActionMode;
  outcome: ActionOutcome;
  /** The source issues that met the trigger. */
  sources: string[];
  /** The prompt of the action, for the agent or the person who ran it. Null with `needs_issue`. */
  prompt: string | null;
  /**
   * The folder where the command ran, or where it would run after an approval
   * or without `dryRun`. Null without a command, and with `needs_issue`.
   */
  folder: string | null;
  exitCode: number | null;
  /** What the command wrote to stdout and stderr, shortened to the last part. */
  output: string;
  /** Why the command did not run or did not finish, such as a timeout. */
  error: string | null;
}

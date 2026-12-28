/**
 * Completion conditions: what must be true before an issue closes.
 *
 * An issue keeps its conditions in `_conditions.md` beside its own document.
 * The frontmatter key `conditions` holds the list of definitions. The key
 * `baseline` holds the state of the project at the start of the work, and the
 * key `record` says that the conditions passed or that a person overrode them.
 * `src/core/storage/conditions.ts` reads and writes that file, and this module
 * defines what it may contain.
 *
 * An issue in the first end state that has conditions and no record is
 * "unverified". The record decides this, not the path that closed the issue.
 *
 * This module imports nothing, so the server, the CLI and the web app parse a
 * definition with the same rules and describe it with the same words.
 * @see docs/conditions.md
 */

/**
 * - `files`: reads which files changed since the baseline.
 * - `command`: passes when the command ends with exit code 0.
 * - `measure`: the command prints one number, and the number meets each limit.
 */
export const CONDITION_KINDS = ['files', 'command', 'measure'] as const;
export type ConditionKind = (typeof CONDITION_KINDS)[number];

/** Seconds a command may run when the definition names no `timeout`. */
export const DEFAULT_CONDITION_TIMEOUT = 300;

/** A condition id: lower-case letters, digits, `-` and `_`, starting with a letter or a digit. */
export const CONDITION_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

/** One entry of the key `conditions`, merged with the definition that `use` names. */
export interface ConditionDef {
  id: string;
  /** The id when neither the entry nor the definition has a title. */
  title: string;
  kind: ConditionKind;
  /** The definition in `.lpm/config.yml` that the entry uses, or null. */
  use: string | null;
  /** `files`: globs. Enough matching files must be new, modified or renamed. */
  changed: string[];
  /** `files`: globs. No matching file may be new, modified, renamed or deleted. */
  unchanged: string[];
  /** `command` and `measure`: a shell command, run in the workspace. */
  run: string | null;
  /** Seconds the command may run. */
  timeout: number;
  /** `files`: how many files must change. `measure`: the smallest number that passes. */
  atLeast: number | null;
  /** `measure`: the largest number that passes. */
  atMost: number | null;
  /** `measure`: how much larger than the number of the baseline the result must be. */
  increasesBy: number | null;
}

/** An entry as YAML holds it, in `_conditions.md` or under `conditions` in `.lpm/config.yml`. */
export type ConditionRecord = Record<string, unknown>;

/** The keys that an entry and a definition can both hold. */
const SHARED_KEYS = [
  'title',
  'kind',
  'changed',
  'unchanged',
  'run',
  'timeout',
  'at_least',
  'at_most',
  'increases_by',
] as const;

/** The keys that mean something for each kind. Any other key is a mistake. */
const KEYS_OF_KIND: Record<ConditionKind, readonly string[]> = {
  files: ['changed', 'unchanged', 'at_least'],
  command: ['run', 'timeout'],
  measure: ['run', 'timeout', 'at_least', 'at_most', 'increases_by'],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function globs(raw: Record<string, unknown>, key: string, problems: string[]): string[] {
  const value = raw[key];
  if (value === undefined || value === null) return [];
  const list = typeof value === 'string' ? [value] : value;
  if (Array.isArray(list) && list.every((item) => typeof item === 'string')) {
    const found = list.map((item) => item.trim()).filter(Boolean);
    if (found.length) return found;
  }
  problems.push(`"${key}" must be a path pattern or a list of them.`);
  return [];
}

function numberOf(raw: Record<string, unknown>, key: string, problems: string[]): number | null {
  const value = raw[key];
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  problems.push(`"${key}" must be a number.`);
  return null;
}

export interface ParsedCondition {
  /** Null when the entry has no usable id or no kind. */
  condition: ConditionDef | null;
  /** Each sentence says what is wrong with the entry. Empty for a valid entry. */
  problems: string[];
}

/**
 * Parse one entry of the key `conditions`. `definitions` holds the key
 * `conditions` of `.lpm/config.yml`.
 *
 * A key of the entry replaces the same key of the definition. The entry cannot
 * replace `run` or `kind`: a team reviews the command one time, in the config.
 * An unknown key is a problem, because a typo in `increases_by` would otherwise
 * remove the limit without a message.
 */
export function parseCondition(
  raw: unknown,
  definitions: Record<string, ConditionRecord> = {},
): ParsedCondition {
  if (!isRecord(raw)) return { condition: null, problems: ['A condition must be a mapping with an "id".'] };
  const problems: string[] = [];

  const use = text(raw.use);
  if (raw.use !== undefined && !use) problems.push('"use" must name a condition of .lpm/config.yml.');
  // `id` is optional with `use`: the entry then takes the name of the definition.
  const id = text(raw.id) ?? use;
  if (!id) return { condition: null, problems: ['A condition has no "id".'] };
  if (!CONDITION_ID_PATTERN.test(id)) {
    problems.push(`The id "${id}" must use lower-case letters, digits, "-" and "_".`);
  }

  let merged = raw;
  if (use) {
    const definition = Object.hasOwn(definitions, use) ? definitions[use] : undefined;
    if (!definition) {
      problems.push(`"use" names "${use}", which .lpm/config.yml does not define under "conditions".`);
      return { condition: null, problems };
    }
    for (const key of ['run', 'kind']) {
      if (raw[key] !== undefined) problems.push(`"${key}" cannot be set together with "use".`);
    }
    merged = { ...definition, ...raw, run: definition.run, kind: definition.kind };
  }

  const known: readonly string[] = ['id', 'use', ...SHARED_KEYS];
  for (const key of Object.keys(raw)) {
    if (!known.includes(key)) problems.push(`"${key}" is not a key of a condition.`);
  }

  const kind = merged.kind;
  if (typeof kind !== 'string' || !(CONDITION_KINDS as readonly string[]).includes(kind)) {
    problems.push(`"kind" must be one of ${CONDITION_KINDS.join(', ')}.`);
    return { condition: null, problems };
  }
  const condition: ConditionDef = {
    id,
    title: text(merged.title) ?? id,
    kind: kind as ConditionKind,
    use,
    changed: globs(merged, 'changed', problems),
    unchanged: globs(merged, 'unchanged', problems),
    run: text(merged.run),
    timeout: DEFAULT_CONDITION_TIMEOUT,
    atLeast: numberOf(merged, 'at_least', problems),
    atMost: numberOf(merged, 'at_most', problems),
    increasesBy: numberOf(merged, 'increases_by', problems),
  };

  for (const key of SHARED_KEYS) {
    if (key === 'title' || key === 'kind') continue;
    if (merged[key] === undefined || merged[key] === null) continue;
    if (!KEYS_OF_KIND[condition.kind].includes(key)) {
      problems.push(`"${key}" has no meaning for the kind "${condition.kind}".`);
    }
  }

  if (merged.timeout !== undefined && merged.timeout !== null) {
    const timeout = merged.timeout;
    if (typeof timeout === 'number' && Number.isInteger(timeout) && timeout > 0) condition.timeout = timeout;
    else problems.push('"timeout" must be a whole number of seconds above 0.');
  }

  if (condition.kind === 'files') {
    const { changed, unchanged, atLeast } = condition;
    if ((merged.changed == null) === (merged.unchanged == null)) {
      problems.push('A condition of the kind "files" must have "changed" or "unchanged", and not both.');
    }
    if (atLeast !== null && (!Number.isInteger(atLeast) || atLeast < 1)) {
      problems.push('"at_least" must be a whole number above 0 for the kind "files".');
    }
    if (atLeast !== null && unchanged.length && !changed.length) {
      problems.push('"at_least" has no meaning with "unchanged".');
    }
  } else {
    if (!condition.run) problems.push(`A condition of the kind "${condition.kind}" must have a "run" command.`);
    if (
      condition.kind === 'measure' &&
      condition.atLeast === null &&
      condition.atMost === null &&
      condition.increasesBy === null
    ) {
      problems.push('A condition of the kind "measure" must have "increases_by", "at_least" or "at_most".');
    }
  }
  return { condition, problems };
}

/**
 * What is wrong with one definition of `.lpm/config.yml`. A definition can
 * leave out the limits, because the issue that uses it adds them.
 */
export function definitionProblems(name: string, raw: unknown): string[] {
  if (!CONDITION_ID_PATTERN.test(name)) {
    return [`the name must use lower-case letters, digits, "-" and "_"`];
  }
  if (!isRecord(raw)) return ['must be a mapping with a "kind"'];
  const known: readonly string[] = SHARED_KEYS;
  const unknown = Object.keys(raw).filter((key) => !known.includes(key));
  if (unknown.length) return unknown.map((key) => `"${key}" is not a key of a condition`);
  // With a limit, a complete `measure` has no problem left that the issue must solve.
  const complete =
    raw.kind === 'measure' && raw.at_least == null && raw.at_most == null && raw.increases_by == null
      ? { ...raw, at_least: 0 }
      : raw;
  return parseCondition({ ...complete, id: name }).problems;
}

/** The YAML mapping of an entry, in the order a person reads it. Absent values are left out. */
export function conditionToRecord(input: ConditionInputDto): ConditionRecord {
  const record: ConditionRecord = {};
  const put = (key: string, value: unknown): void => {
    if (value !== undefined && value !== null) record[key] = value;
  };
  put('id', input.id);
  put('title', input.title);
  put('use', input.use);
  put('kind', input.kind);
  put('changed', input.changed);
  put('unchanged', input.unchanged);
  put('run', input.run);
  put('timeout', input.timeout);
  put('increases_by', input.increases_by);
  put('at_least', input.at_least);
  put('at_most', input.at_most);
  return record;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** What must be true, in one line: "`docs/guide.md` changes". */
export function describeCondition(condition: ConditionDef): string {
  const list = (patterns: string[]): string => patterns.map((pattern) => `\`${pattern}\``).join(', ');
  switch (condition.kind) {
    case 'files':
      return condition.unchanged.length
        ? `no file in ${list(condition.unchanged)} changes`
        : `at least ${plural(condition.atLeast ?? 1, 'file')} in ${list(condition.changed)} changes`;
    case 'command':
      return `\`${condition.run ?? ''}\` ends with exit code 0`;
    case 'measure': {
      const limits: string[] = [];
      if (condition.increasesBy !== null) {
        limits.push(
          condition.increasesBy === 0
            ? 'does not decrease'
            : `increases by at least ${condition.increasesBy} from the start of the work`,
        );
      }
      if (condition.atLeast !== null) limits.push(`is at least ${condition.atLeast}`);
      if (condition.atMost !== null) limits.push(`is at most ${condition.atMost}`);
      return `the number that \`${condition.run ?? ''}\` prints ${limits.join(' and ')}`;
    }
  }
}

/** The number a `measure` condition needs, given the number at the start: "144 needed". */
export function neededNumber(condition: ConditionDef, start: number | null): string {
  const least = [
    condition.atLeast,
    condition.increasesBy !== null && start !== null ? start + condition.increasesBy : null,
  ].filter((value): value is number => value !== null);
  const parts: string[] = [];
  if (least.length) parts.push(`${Math.max(...least)} needed`);
  if (condition.atMost !== null) parts.push(`${condition.atMost} allowed at most`);
  return parts.join(', ');
}

// -- the baseline and the record ----------------------------------------------

/** The state of the project at the start of the work, as the key `baseline` holds it. */
export interface ConditionBaseline {
  /** ISO timestamp. */
  at: string;
  by: string;
  /** The git commit of the workspace, or null outside a git repository. */
  commit: string | null;
  /**
   * Path -> SHA-256 digest, for each file that was already different from
   * `commit`. `deleted` stands for a file that was absent. Without this, the
   * uncommitted work of an earlier issue would count as work of this one.
   */
  dirty: Record<string, string>;
  /** Condition id -> the number that its command printed. */
  numbers: Record<string, number>;
}

/** The digest of a file that was deleted before the work started. */
export const DELETED_DIGEST = 'deleted';

export function parseBaseline(raw: unknown): ConditionBaseline | null {
  if (!isRecord(raw)) return null;
  const at = raw.at instanceof Date ? raw.at.toISOString() : text(raw.at);
  if (!at) return null;
  const dirty: Record<string, string> = {};
  if (isRecord(raw.dirty)) {
    for (const [file, digest] of Object.entries(raw.dirty)) if (typeof digest === 'string') dirty[file] = digest;
  }
  const numbers: Record<string, number> = {};
  if (isRecord(raw.numbers)) {
    for (const [id, value] of Object.entries(raw.numbers)) if (typeof value === 'number') numbers[id] = value;
  }
  return { at, by: text(raw.by) ?? '', commit: text(raw.commit), dirty, numbers };
}

export function baselineToRecord(baseline: ConditionBaseline): Record<string, unknown> {
  const record: Record<string, unknown> = { at: baseline.at, by: baseline.by };
  if (baseline.commit) record.commit = baseline.commit;
  if (Object.keys(baseline.dirty).length) record.dirty = baseline.dirty;
  if (Object.keys(baseline.numbers).length) record.numbers = baseline.numbers;
  return record;
}

/**
 * The result of one condition.
 *
 * - `passed`: the condition is true.
 * - `failed`: the condition is false.
 * - `approval`: nobody on this computer approved the command, so it did not run.
 * - `error`: there is no answer, for example no baseline or a timeout.
 */
export const CONDITION_RESULTS = ['passed', 'failed', 'approval', 'error'] as const;
export type ConditionResult = (typeof CONDITION_RESULTS)[number];

export interface ConditionOutcomeDto {
  id: string;
  title: string;
  result: ConditionResult;
  /** Why, in one line. */
  reason: string;
  /** The last part of the output of a command that did not pass. */
  output?: string;
  /** True when a person overrode the result. */
  overridden?: boolean;
}

/** Why an issue counts as verified, as the key `record` holds it. */
export interface CompletionRecord {
  at: string;
  by: string;
  result: 'passed' | 'overridden';
  /** Why a person overrode a condition. */
  comment: string | null;
  conditions: { id: string; result: ConditionResult; reason: string; overridden?: boolean }[];
}

/**
 * True when the key `record` says that the conditions passed or were
 * overridden. It reads only `result`: a person can write the record by hand,
 * and light-plan accepts it. @see docs/conditions.md
 */
export function isCompletionRecord(raw: unknown): boolean {
  return isRecord(raw) && (raw.result === 'passed' || raw.result === 'overridden');
}

export function completionToRecord(record: CompletionRecord): Record<string, unknown> {
  return {
    at: record.at,
    by: record.by,
    result: record.result,
    ...(record.comment ? { comment: record.comment } : {}),
    conditions: record.conditions.map(({ id, result, reason, overridden }) => ({
      id,
      result,
      reason,
      ...(overridden ? { overridden: true } : {}),
    })),
  };
}

// -- what crosses the wire ---------------------------------------------------

/** What an issue card needs to know about the conditions of its issue. */
export interface IssueConditionsDto {
  /** How many conditions the issue has. */
  count: number;
  /** True when the file has a record. It matters only in the first end state. */
  verified: boolean;
}

/** A definition as the CLI and the MCP tool send it, in the spelling of the file. */
export interface ConditionInputDto {
  id: string;
  title?: string;
  use?: string;
  kind?: ConditionKind;
  changed?: string[];
  unchanged?: string[];
  run?: string;
  timeout?: number;
  increases_by?: number;
  at_least?: number;
  at_most?: number;
}

/** One condition with everything a list shows. */
export interface ConditionDto {
  id: string;
  title: string;
  kind: ConditionKind;
  use: string | null;
  /** `describeCondition`, so every front end prints the same sentence. */
  requires: string;
  run: string | null;
  /** False when the condition has a command that nobody on this computer approved. */
  approved: boolean;
  problems: string[];
}

/** The result of a check. */
export interface ConditionReportDto {
  issue: string;
  /** True when every condition passed or was overridden. */
  complete: boolean;
  conditions: ConditionOutcomeDto[];
}

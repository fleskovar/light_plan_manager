import type {
  ActionDto,
  ActionFolder,
  ActionInputDto,
  ActionMatch,
  ActionMode,
  ActionRelation,
  DateOperator,
  DateTest,
  Scalar,
  ValueTest,
} from '$shared';
import { DEFAULT_ACTION_FOLDER, DEFAULT_ACTION_TIMEOUT, describeTrigger, parseAction } from '$shared';

/** The source choice of the form: a relation, or `issues` for a list of ids. */
export type SourceChoice = ActionRelation | 'issues';

export const SOURCE_CHOICES: readonly { id: SourceChoice; label: string }[] = [
  { id: 'self', label: 'This issue' },
  { id: 'upstream', label: 'Upstream issues (depends on)' },
  { id: 'downstream', label: 'Downstream issues' },
  { id: 'parent', label: 'Parent issue' },
  { id: 'children', label: 'Child issues' },
  { id: 'issues', label: 'These issues…' },
];

/**
 * The operators of an attribute row. `set` and `empty` are the two values of
 * the test `set`, because the form shows them as two choices.
 */
export type AttributeOperator = 'in' | 'not_in' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'set' | 'empty';

export const ATTRIBUTE_OPERATORS: readonly { id: AttributeOperator; label: string }[] = [
  { id: 'in', label: 'is one of' },
  { id: 'not_in', label: 'is none of' },
  { id: 'gte', label: '≥' },
  { id: 'gt', label: '>' },
  { id: 'lte', label: '≤' },
  { id: 'lt', label: '<' },
  { id: 'contains', label: 'contains' },
  { id: 'set', label: 'is set' },
  { id: 'empty', label: 'is empty' },
];

export const DATE_OPERATOR_CHOICES: readonly { id: DateOperator; label: string }[] = [
  { id: 'before', label: 'is before' },
  { id: 'on_or_before', label: 'is on or before' },
  { id: 'on', label: 'is on' },
  { id: 'on_or_after', label: 'is on or after' },
  { id: 'after', label: 'is after' },
];

export interface AttributeRow {
  name: string;
  op: AttributeOperator;
  /** Text as typed. A list operator splits it on commas. */
  value: string;
}

export interface DateRow {
  field: string;
  op: DateOperator;
  /** YYYY-MM-DD, today, today+N or today-N. */
  value: string;
}

/** A typed value back to its type: `true`, `false` and numbers are read as such. */
function scalar(text: string): Scalar {
  const value = text.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value !== '' && Number.isFinite(Number(value)) ? Number(value) : value;
}

/** One row per operator of each test, so a test with two bounds shows as two rows. */
export function attributeRows(tests: Record<string, ValueTest>): AttributeRow[] {
  const rows: AttributeRow[] = [];
  for (const [name, test] of Object.entries(tests)) {
    if (test.set !== undefined) rows.push({ name, op: test.set ? 'set' : 'empty', value: '' });
    if (test.in) rows.push({ name, op: 'in', value: test.in.join(', ') });
    if (test.not_in) rows.push({ name, op: 'not_in', value: test.not_in.join(', ') });
    if (test.contains !== undefined) rows.push({ name, op: 'contains', value: String(test.contains) });
    for (const op of ['gt', 'gte', 'lt', 'lte'] as const) {
      if (test[op] !== undefined) rows.push({ name, op, value: String(test[op]) });
    }
  }
  return rows;
}

/**
 * The rows as the mapping that `when.attributes` holds. A bound that is not a
 * number is sent as text, so that `parseAction` names the problem.
 */
export function attributeTests(rows: readonly AttributeRow[]): Record<string, unknown> {
  const tests: Record<string, Record<string, unknown>> = {};
  for (const row of rows) {
    const name = row.name.trim();
    if (!name) continue;
    const test = (tests[name] ??= {});
    switch (row.op) {
      case 'set':
      case 'empty':
        test.set = row.op === 'set';
        break;
      case 'in':
      case 'not_in':
        test[row.op] = row.value.split(',').map((part) => part.trim()).filter(Boolean).map(scalar);
        break;
      case 'contains':
        test.contains = scalar(row.value);
        break;
      default: {
        const number = Number(row.value);
        test[row.op] = row.value.trim() && Number.isFinite(number) ? number : row.value;
      }
    }
  }
  return tests;
}

export function dateRows(tests: Record<string, DateTest>): DateRow[] {
  return Object.entries(tests).flatMap(([field, test]) =>
    (Object.entries(test) as [DateOperator, string][]).map(([op, value]) => ({ field, op, value })),
  );
}

export function dateTests(rows: readonly DateRow[]): Record<string, unknown> {
  const tests: Record<string, Record<string, string>> = {};
  for (const row of rows) {
    const field = row.field.trim();
    if (!field) continue;
    (tests[field] ??= {})[row.op] = row.value.trim();
  }
  return tests;
}

/**
 * The state of the form that adds or changes an action, in `ActionForm.svelte`.
 *
 * The form sends an `ActionInputDto`, and the server refuses a definition that
 * `parseAction` refuses. `problems` runs the same `parseAction` from
 * `$shared`, so the form names a problem before anything is sent.
 */
export class ActionFormState {
  /** The id of the action being changed, or null for a new action. */
  editing = $state<string | null>(null);
  id = $state('');
  title = $state('');
  mode = $state<ActionMode>('manual');
  source = $state<SourceChoice>('upstream');
  /** Issue ids separated by commas, read when `source` is `issues`. */
  sourceIds = $state('');
  status = $state<string[]>([]);
  flag = $state<string[]>([]);
  attributes = $state<AttributeRow[]>([]);
  dates = $state<DateRow[]>([]);
  match = $state<ActionMatch>('all');
  runIn = $state<ActionFolder>(DEFAULT_ACTION_FOLDER);
  run = $state('');
  prompt = $state('');
  timeout = $state(String(DEFAULT_ACTION_TIMEOUT));
  /** The input as `load` left it, as JSON. `dirty` compares the form with it. */
  #baseline = $state('');

  constructor() {
    this.#baseline = JSON.stringify(this.toInput());
  }

  /** True when the form differs from what `load` put in it. */
  get dirty(): boolean {
    return JSON.stringify(this.toInput()) !== this.#baseline;
  }

  /** Fill the form from an action, or empty it for a new one. */
  load(action?: ActionDto): void {
    this.editing = action?.id ?? null;
    this.id = action?.id ?? '';
    this.title = action && action.title !== action.id ? action.title : '';
    this.mode = action?.mode ?? 'manual';
    const source = action?.when.source ?? 'upstream';
    this.source = Array.isArray(source) ? 'issues' : source;
    this.sourceIds = Array.isArray(source) ? source.join(', ') : '';
    this.status = [...(action?.when.status ?? [])];
    this.flag = [...(action?.when.flag ?? [])];
    this.attributes = attributeRows(action?.when.attributes ?? {});
    this.dates = dateRows(action?.when.dates ?? {});
    this.match = action?.when.match ?? 'all';
    this.runIn = action?.runIn ?? DEFAULT_ACTION_FOLDER;
    this.run = action?.run ?? '';
    this.prompt = action?.prompt ?? '';
    this.timeout = String(action?.timeout ?? DEFAULT_ACTION_TIMEOUT);
    this.#baseline = JSON.stringify(this.toInput());
  }

  toggle(list: 'status' | 'flag', value: string): void {
    const current = this[list];
    this[list] = current.includes(value) ? current.filter((entry) => entry !== value) : [...current, value];
  }

  addAttribute(name: string): void {
    this.attributes = [...this.attributes, { name, op: 'in', value: '' }];
  }

  addDate(field: string): void {
    this.dates = [...this.dates, { field, op: 'on_or_before', value: 'today' }];
  }

  removeRow(list: 'attributes' | 'dates', index: number): void {
    if (list === 'attributes') this.attributes = this.attributes.filter((_, at) => at !== index);
    else this.dates = this.dates.filter((_, at) => at !== index);
  }

  toInput(): ActionInputDto {
    const ids = this.sourceIds
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    const timeout = Number(this.timeout);
    return {
      id: this.id.trim(),
      title: this.title.trim() || undefined,
      mode: this.mode,
      when: {
        source: this.source === 'issues' ? ids : this.source,
        status: this.status,
        flag: this.flag,
        attributes: attributeTests(this.attributes),
        dates: dateTests(this.dates),
        match: this.match,
      },
      // Only a command has a folder. The default goes without the key, as in the file.
      run_in: this.run.trim() && this.runIn !== DEFAULT_ACTION_FOLDER ? this.runIn : undefined,
      run: this.run.trim() || null,
      prompt: this.prompt.trim() || null,
      timeout: Number.isFinite(timeout) ? timeout : undefined,
    };
  }

  /** What `parseAction` refuses in the input, in its own words. */
  get problems(): string[] {
    const input = this.toInput();
    const problems = parseAction({ ...input, run: input.run ?? undefined, prompt: input.prompt ?? undefined }).problems;
    if (this.source === 'issues' && !input.when.source?.length) {
      problems.push('Name at least one issue id.');
    }
    return problems;
  }

  /** The trigger in one sentence, as the CLI and the panel print it. */
  get sentence(): string {
    const input = this.toInput();
    const source = input.when.source;
    const parsed = parseAction({ id: 'preview', when: input.when, prompt: 'x' }).action;
    return describeTrigger({
      ...(parsed?.when ?? { status: [], flag: [], attributes: {}, dates: {}, match: 'all' }),
      source: Array.isArray(source) ? (source.length ? source : ['…']) : (source ?? 'self'),
    });
  }
}

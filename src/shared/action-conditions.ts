/**
 * The attribute tests and the date tests of an action trigger.
 *
 * `when.attributes` maps an attribute name to a value test, and `when.dates`
 * maps a date field to a date test. A source issue meets the trigger only when
 * it passes every test. This module parses the tests, evaluates them against a
 * value, and describes them in words. It imports nothing, so the engine and the
 * web form apply the same rules. @see docs/actions.md
 */

export type Scalar = string | number | boolean;

/** The operators of a value test. Every operator that a test names must hold. */
export const VALUE_OPERATORS = ['in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'contains', 'set'] as const;
export type ValueOperator = (typeof VALUE_OPERATORS)[number];

export interface ValueTest {
  /** The value equals one of these. For a list attribute: one element does. */
  in?: Scalar[];
  /** The value equals none of these. For a list attribute: no element does. */
  not_in?: Scalar[];
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
  /** A list attribute holds this element, or a text attribute holds this text. */
  contains?: Scalar;
  /** `true`: the attribute has a value. `false`: it is empty or absent. */
  set?: boolean;
}

/** The operators of a date test. */
export const DATE_OPERATORS = ['before', 'after', 'on', 'on_or_before', 'on_or_after'] as const;
export type DateOperator = (typeof DATE_OPERATORS)[number];

/** Each operator compares the date with a reference: `YYYY-MM-DD`, `today`, `today+N` or `today-N` days. */
export type DateTest = Partial<Record<DateOperator, string>>;

/**
 * The date fields every issue has. `created` and `updated` are its own
 * timestamps. `period.starts` and `period.ends` are the dates of the period
 * it is scheduled in. Any attribute of the type `date` is a date field too.
 */
export const BUILTIN_DATE_FIELDS = ['created', 'updated', 'period.starts', 'period.ends'] as const;

const DATE_REF = /^(?:\d{4}-\d{2}-\d{2}|today(?:[+-]\d+)?)$/;

function isScalar(value: unknown): value is Scalar {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isDateRef(value: unknown): value is string {
  return typeof value === 'string' && DATE_REF.test(value.trim());
}

/**
 * Parse the test of one attribute. A scalar or a list is short for `in`.
 * Returns null, and adds a problem, for a test that cannot be read.
 */
export function parseValueTest(name: string, raw: unknown, problems: string[]): ValueTest | null {
  if (isScalar(raw)) return { in: [raw] };
  if (Array.isArray(raw)) {
    if (raw.length && raw.every(isScalar)) return { in: raw };
    problems.push(`"when.attributes.${name}" must be a value, a list of values, or a mapping of operators.`);
    return null;
  }
  if (!isRecord(raw) || !Object.keys(raw).length) {
    problems.push(`"when.attributes.${name}" must be a value, a list of values, or a mapping of operators.`);
    return null;
  }
  const test: ValueTest = {};
  let ok = true;
  const bad = (message: string): void => {
    problems.push(`"when.attributes.${name}.${message}`);
    ok = false;
  };
  for (const [key, value] of Object.entries(raw)) {
    switch (key) {
      case 'in':
      case 'not_in': {
        const list = isScalar(value) ? [value] : value;
        if (Array.isArray(list) && list.length && list.every(isScalar)) test[key] = list;
        else bad(`${key}" must be a value or a list of values.`);
        break;
      }
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        if (typeof value === 'number' && Number.isFinite(value)) test[key] = value;
        else bad(`${key}" must be a number.`);
        break;
      case 'contains':
        if (isScalar(value)) test.contains = value;
        else bad('contains" must be a value.');
        break;
      case 'set':
        if (typeof value === 'boolean') test.set = value;
        else bad('set" must be true or false.');
        break;
      default:
        bad(`${key}" is not an operator. Use ${VALUE_OPERATORS.join(', ')}.`);
    }
  }
  return ok ? test : null;
}

/** Parse the test of one date field. A reference alone is short for `on`. */
export function parseDateTest(field: string, raw: unknown, problems: string[]): DateTest | null {
  if (isDateRef(raw)) return { on: raw.trim() };
  if (!isRecord(raw) || !Object.keys(raw).length) {
    problems.push(`"when.dates.${field}" must be a date or a mapping of ${DATE_OPERATORS.join(', ')}.`);
    return null;
  }
  const test: DateTest = {};
  let ok = true;
  for (const [key, value] of Object.entries(raw)) {
    if (!(DATE_OPERATORS as readonly string[]).includes(key)) {
      problems.push(`"when.dates.${field}.${key}" is not an operator. Use ${DATE_OPERATORS.join(', ')}.`);
      ok = false;
    } else if (!isDateRef(value)) {
      problems.push(`"when.dates.${field}.${key}" must be YYYY-MM-DD, today, today+N or today-N.`);
      ok = false;
    } else {
      test[key as DateOperator] = value.trim();
    }
  }
  return ok ? test : null;
}

/** The calendar date that a reference names, for `today` as `YYYY-MM-DD`. */
export function resolveDateRef(ref: string, today: string): string {
  const match = /^today(?:([+-])(\d+))?$/.exec(ref.trim());
  if (!match) return ref.trim();
  const date = new Date(`${today}T00:00:00Z`);
  const days = match[2] ? Number(match[2]) * (match[1] === '-' ? -1 : 1) : 0;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function same(a: unknown, b: Scalar): boolean {
  return a !== null && a !== undefined && String(a) === String(b);
}

function hasValue(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return false;
  return !(Array.isArray(value) && value.length === 0);
}

/** True when `value`, an attribute value of a source issue, passes `test`. */
export function meetsValueTest(value: unknown, test: ValueTest): boolean {
  const items: unknown[] = Array.isArray(value) ? value : [value];
  if (test.set !== undefined && hasValue(value) !== test.set) return false;
  if (test.in && !items.some((item) => test.in!.some((wanted) => same(item, wanted)))) return false;
  if (test.not_in && items.some((item) => test.not_in!.some((unwanted) => same(item, unwanted)))) return false;
  if (test.contains !== undefined) {
    const contains = Array.isArray(value)
      ? value.some((item) => same(item, test.contains!))
      : typeof value === 'string' && value.includes(String(test.contains));
    if (!contains) return false;
  }
  const bounds = [test.gt, test.gte, test.lt, test.lte];
  if (bounds.some((bound) => bound !== undefined)) {
    const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
    if (!Number.isFinite(number)) return false;
    if (test.gt !== undefined && !(number > test.gt)) return false;
    if (test.gte !== undefined && !(number >= test.gte)) return false;
    if (test.lt !== undefined && !(number < test.lt)) return false;
    if (test.lte !== undefined && !(number <= test.lte)) return false;
  }
  return true;
}

/**
 * True when `date` passes `test`. `date` is `YYYY-MM-DD` or an ISO timestamp,
 * of which the date part counts. A source issue with no such date fails.
 */
export function meetsDateTest(date: string | null | undefined, test: DateTest, today: string): boolean {
  const day = typeof date === 'string' ? date.slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  for (const [operator, ref] of Object.entries(test) as [DateOperator, string][]) {
    const other = resolveDateRef(ref, today);
    const holds =
      operator === 'before' ? day < other
      : operator === 'after' ? day > other
      : operator === 'on' ? day === other
      : operator === 'on_or_before' ? day <= other
      : day >= other;
    if (!holds) return false;
  }
  return true;
}

/** The YAML form of a value test: a lone `in` is written as its value or its list. */
export function valueTestToRecord(test: ValueTest): unknown {
  const keys = Object.keys(test);
  if (keys.length === 1 && test.in) return test.in.length === 1 ? test.in[0] : test.in;
  return { ...test };
}

/** The YAML form of a date test: a lone `on` is written as its reference. */
export function dateTestToRecord(test: DateTest): unknown {
  const keys = Object.keys(test);
  return keys.length === 1 && test.on ? test.on : { ...test };
}

const VALUE_WORDS: Record<Exclude<ValueOperator, 'in' | 'not_in' | 'contains' | 'set'>, string> = {
  gt: 'is above',
  gte: 'is at least',
  lt: 'is below',
  lte: 'is at most',
};

/** "priority is high or critical", "story_points is at least 5". */
export function describeValueTest(name: string, test: ValueTest): string {
  const parts: string[] = [];
  if (test.set !== undefined) parts.push(test.set ? `${name} is set` : `${name} is empty`);
  if (test.in) parts.push(`${name} is ${test.in.join(' or ')}`);
  if (test.not_in) parts.push(`${name} is not ${test.not_in.join(' or ')}`);
  if (test.contains !== undefined) parts.push(`${name} contains ${test.contains}`);
  for (const operator of ['gt', 'gte', 'lt', 'lte'] as const) {
    if (test[operator] !== undefined) parts.push(`${name} ${VALUE_WORDS[operator]} ${test[operator]}`);
  }
  return parts.join(' and ');
}

const DATE_WORDS: Record<DateOperator, string> = {
  before: 'is before',
  after: 'is after',
  on: 'is on',
  on_or_before: 'is on or before',
  on_or_after: 'is on or after',
};

/** "needed_by is on or before today+2". */
export function describeDateTest(field: string, test: DateTest): string {
  return (Object.entries(test) as [DateOperator, string][])
    .map(([operator, ref]) => `${field} ${DATE_WORDS[operator]} ${ref}`)
    .join(' and ');
}

import { BoardError } from '../core/index.js';
import type { DateOperator, DateTest, Scalar, ValueTest } from '../shared/index.js';
import { isDateRef } from '../shared/index.js';

/**
 * The flags `--attr` and `--date` of `lpm actions add` and `edit`, read into
 * the tests of `when.attributes` and `when.dates`. Each flag holds one test:
 *
 *   --attr "priority=high,critical"    in
 *   --attr "priority!=low"             not_in
 *   --attr "story_points>=5"           gte (also >, <, <=)
 *   --attr "labels~backend"            contains
 *   --attr "reviewer?"                 set: true
 *   --attr "!reviewer?"                set: false
 *   --date "needed_by<=today+2"        on_or_before (also <, >, >=, =)
 *
 * Several flags on one name add up: `--attr "points>=3" --attr "points<8"`.
 * @see docs/actions.md
 */

function scalar(text: string): Scalar {
  const value = text.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value !== '' && Number.isFinite(Number(value)) ? Number(value) : value;
}

function number(name: string, text: string): number {
  const value = Number(text.trim());
  if (!text.trim() || !Number.isFinite(value)) {
    throw new BoardError(`--attr "${name}" compares with "${text}", which is not a number`);
  }
  return value;
}

const ATTR = /^(!?)([A-Za-z0-9_.-]+)\s*(\?|>=|<=|!=|>|<|=|~)\s*(.*)$/s;

/** Read the `--attr` flags. Returns undefined when none was given, and `{}` for `--attr ""`. */
export function parseAttrFlags(flags: string[] | undefined): Record<string, ValueTest> | undefined {
  if (flags === undefined) return undefined;
  const tests: Record<string, ValueTest> = {};
  for (const flag of flags) {
    if (!flag.trim()) continue;
    const match = ATTR.exec(flag.trim());
    if (!match) {
      throw new BoardError(`Cannot read --attr "${flag}"`, [
        'Write name=value, name!=value, name>=n, name<n, name~text or name?.',
      ]);
    }
    const [, negate, name, operator, rest] = match as unknown as [string, string, string, string, string];
    const test = (tests[name] ??= {});
    if (negate && operator !== '?') throw new BoardError(`--attr "${flag}": "!" goes only before "name?"`);
    switch (operator) {
      case '?':
        test.set = !negate;
        break;
      case '=':
        test.in = rest.split(',').map(scalar);
        break;
      case '!=':
        test.not_in = rest.split(',').map(scalar);
        break;
      case '~':
        test.contains = scalar(rest);
        break;
      case '>':
        test.gt = number(name, rest);
        break;
      case '>=':
        test.gte = number(name, rest);
        break;
      case '<':
        test.lt = number(name, rest);
        break;
      case '<=':
        test.lte = number(name, rest);
        break;
    }
  }
  return tests;
}

const DATE = /^([A-Za-z0-9_.-]+)\s*(>=|<=|>|<|=)\s*(.+)$/;

const DATE_OPERATOR: Record<string, DateOperator> = {
  '<': 'before',
  '>': 'after',
  '=': 'on',
  '<=': 'on_or_before',
  '>=': 'on_or_after',
};

/** Read the `--date` flags. Returns undefined when none was given, and `{}` for `--date ""`. */
export function parseDateFlags(flags: string[] | undefined): Record<string, DateTest> | undefined {
  if (flags === undefined) return undefined;
  const tests: Record<string, DateTest> = {};
  for (const flag of flags) {
    if (!flag.trim()) continue;
    const match = DATE.exec(flag.trim());
    if (!match || !isDateRef(match[3]!.trim())) {
      throw new BoardError(`Cannot read --date "${flag}"`, [
        'Write field<date, field<=date, field=date, field>=date or field>date.',
        'A date is YYYY-MM-DD, today, today+N or today-N.',
      ]);
    }
    const test = (tests[match[1]!] ??= {});
    test[DATE_OPERATOR[match[2]!]!] = match[3]!.trim();
  }
  return tests;
}

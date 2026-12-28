import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic.js';
import { parseFrontmatter, stringifyFrontmatter } from './frontmatter.js';

/**
 * The completion conditions of one issue, in `_conditions.md` beside its
 * `_issue.md`.
 *
 * The frontmatter holds three keys. `conditions` is the list of definitions,
 * `baseline` is the state of the project at the start of the work, and `record`
 * says that the conditions passed or that a person overrode them. The body is
 * free text that light-plan keeps and does not read.
 *
 * The file is separate from `_issue.md` for the same reasons as `_actions.md`:
 * light-plan writes the baseline and the record while a person edits the
 * issue, and a board without conditions loads as it did before.
 *
 * This module knows the file layout. `src/shared/conditions.ts` knows what each
 * key may contain.
 * @see docs/conditions.md
 */
export const CONDITIONS_FILE = '_conditions.md';

export function conditionsFilePath(dir: string): string {
  return path.join(dir, CONDITIONS_FILE);
}

export function hasConditionFile(dir: string): boolean {
  return existsSync(conditionsFilePath(dir));
}

export interface ConditionFile {
  /**
   * The entries of the key `conditions` as the YAML holds them. A writer
   * changes one entry and writes the others back unchanged.
   */
  raw: unknown[];
  /** The key `baseline` as the YAML holds it, or undefined. */
  baseline: unknown;
  /** The key `record` as the YAML holds it, or undefined. */
  record: unknown;
  body: string;
  /** Why the file could not be read, or null. A file with an error is never written. */
  error: string | null;
}

/** Turn the parsed frontmatter into a `ConditionFile`. The board loader calls it with a cached parse. */
export function conditionFileOf(data: Record<string, unknown>, body: string): ConditionFile {
  const list = data.conditions;
  const error =
    list !== undefined && list !== null && !Array.isArray(list) ? 'The key "conditions" must hold a list.' : null;
  return {
    raw: Array.isArray(list) ? [...(list as unknown[])] : [],
    baseline: data.baseline ?? undefined,
    record: data.record ?? undefined,
    body,
    error,
  };
}

/** Read the file in `dir`, or return null when the folder has none. */
export function readConditionFile(dir: string): ConditionFile | null {
  let text: string;
  try {
    text = readFileSync(conditionsFilePath(dir), 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed = parseFrontmatter(text);
    return conditionFileOf(parsed.data, parsed.body);
  } catch (error) {
    return {
      raw: [],
      baseline: undefined,
      record: undefined,
      body: '',
      error: `The frontmatter is not valid YAML: ${(error as Error).message}`,
    };
  }
}

/** Write the file in `dir`, or delete it when it holds no condition and no text. */
export function writeConditionFile(dir: string, file: Omit<ConditionFile, 'error'>): void {
  if (!file.raw.length && !file.body.trim()) {
    rmSync(conditionsFilePath(dir), { force: true });
    return;
  }
  const data: Record<string, unknown> = { conditions: file.raw };
  if (file.baseline !== undefined) data.baseline = file.baseline;
  if (file.record !== undefined) data.record = file.record;
  writeFileAtomic(conditionsFilePath(dir), stringifyFrontmatter(data, file.body));
}

import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic.js';
import { parseFrontmatter, stringifyFrontmatter } from './frontmatter.js';

/**
 * The actions of one issue, in `_actions.md` beside its `_issue.md`.
 *
 * The frontmatter key `actions` holds the list of definitions. Each definition
 * holds its run state in the key `fired`. The body holds the run log: one
 * entry per run and per reset, oldest first, each under a heading that starts
 * with the timestamp.
 *
 * The file is separate from `_issue.md` for two reasons. A runner writes the
 * run state while a person edits the issue, and two writers of two files never
 * conflict, on one checkout or through git. And `load.ts` opens only the
 * document of each folder, so a board without actions loads as it did before.
 *
 * This module knows the file layout. `src/shared/actions.ts` knows what an
 * entry may contain.
 * @see docs/actions.md
 */
export const ACTIONS_FILE = '_actions.md';

export function actionsFilePath(dir: string): string {
  return path.join(dir, ACTIONS_FILE);
}

export function hasActionFile(dir: string): boolean {
  return existsSync(actionsFilePath(dir));
}

export interface ActionFile {
  /**
   * The entries of the key `actions` as the YAML holds them. A writer changes
   * one entry and writes the others back unchanged, so an entry with a typo is
   * never dropped by a run of another entry.
   */
  raw: unknown[];
  /** The run log. */
  body: string;
  /** Why the file could not be read, or null. A file with an error is never written. */
  error: string | null;
}

/** Read the file in `dir`, or return null when the folder has none. */
export function readActionFile(dir: string): ActionFile | null {
  const file = actionsFilePath(dir);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed = parseFrontmatter(text);
    const list = parsed.data.actions;
    if (list !== undefined && list !== null && !Array.isArray(list)) {
      return { raw: [], body: parsed.body, error: 'The key "actions" must hold a list.' };
    }
    return { raw: (list as unknown[] | undefined) ?? [], body: parsed.body, error: null };
  } catch (error) {
    return { raw: [], body: '', error: `The frontmatter is not valid YAML: ${(error as Error).message}` };
  }
}

/** Write the file in `dir`, or delete it when it holds no action and no log. */
export function writeActionFile(dir: string, file: { raw: unknown[]; body: string }): void {
  if (!file.raw.length && !file.body.trim()) {
    rmSync(actionsFilePath(dir), { force: true });
    return;
  }
  writeFileAtomic(actionsFilePath(dir), stringifyFrontmatter({ actions: file.raw }, file.body));
}

export interface ActionLogEntry {
  at: string;
  action: string;
  /** A run result, or `reset`. */
  result: string;
  text: string;
}

/** A heading strict enough that output in an entry cannot be read as one: the timestamp comes first. */
const HEADING = /^##[ \t]+(\d{4}-\d{2}-\d{2}T[0-9:.]+Z)[ \t]+—[ \t]+(\S+)[ \t]+—[ \t]+(\S+)[ \t]*$/;

/** The entries of a run log, oldest first. Text before the first heading is ignored. */
export function readActionLog(body: string): ActionLogEntry[] {
  const entries: ActionLogEntry[] = [];
  let current: ActionLogEntry | null = null;
  const lines: string[] = [];
  let fence: string | null = null;

  const flush = (): void => {
    if (!current) return;
    current.text = lines.join('\n').trim();
    entries.push(current);
    lines.length = 0;
  };

  for (const line of body.split(/\r?\n/)) {
    // A heading inside a fenced block is output, never a new entry.
    const opener = /^(~{3,}|`{3,})/.exec(line)?.[1];
    if (opener) {
      if (fence === null) fence = opener;
      else if (line.trim() === fence) fence = null;
    }
    const match = fence === null ? HEADING.exec(line) : null;
    if (match) {
      flush();
      current = { at: match[1]!, action: match[2]!, result: match[3]!, text: '' };
      continue;
    }
    if (current) lines.push(line);
  }
  flush();
  return entries;
}

/** A fence longer than any run of `~` that starts a line of `text`, so the text cannot close it. */
function fenceFor(text: string): string {
  let longest = 2;
  for (const match of text.matchAll(/^~+/gm)) longest = Math.max(longest, match[0].length);
  return '~'.repeat(longest + 1);
}

export interface ActionLogInput {
  at: string;
  action: string;
  result: string;
  /** Lines of plain text under the heading. */
  lines: string[];
  /** Command output, written in a fenced block. */
  output?: string;
  /** The prompt, written as a quotation. */
  prompt?: string | null;
}

/** The body with one more entry at the end. */
export function appendActionLog(body: string, entry: ActionLogInput): string {
  const parts = [`## ${entry.at} — ${entry.action} — ${entry.result}`, ''];
  if (entry.lines.length) parts.push(entry.lines.join('\n'), '');
  if (entry.prompt) {
    parts.push(entry.prompt.split(/\r?\n/).map((line) => (line ? `> ${line}` : '>')).join('\n'), '');
  }
  if (entry.output?.trim()) {
    const fence = fenceFor(entry.output);
    parts.push(`${fence}text`, entry.output.trimEnd(), fence, '');
  }
  const previous = body.trimEnd();
  return `${previous ? `${previous}\n\n` : ''}${parts.join('\n').trimEnd()}\n`;
}

/**
 * True when a folder below `boardDir` holds an `_actions.md`. A walk of the
 * folder names with no parse, so that the auto pass after a write costs a
 * board without actions almost nothing.
 */
export function anyActionFile(boardDir: string): boolean {
  const pending = [boardDir];
  while (pending.length) {
    const dir = pending.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) pending.push(path.join(dir, entry.name));
      else if (entry.name === ACTIONS_FILE) return true;
    }
  }
  return false;
}

import { readFileSync } from 'node:fs';
import { loadBoard } from '../board/load.js';
import { queueExcludedOf } from '../config/lookup.js';
import { parseConfigText } from '../config/schema.js';
import { BoardError } from '../errors.js';
import { writeFileAtomic } from '../storage/atomic.js';
import type { BoardPaths } from '../storage/paths.js';
import { CONFIG_FILE, LPM_DIR } from '../storage/paths.js';
import { withBoardWrite } from './git-sync.js';

/**
 * Choosing which parts of the plan the queue offers.
 *
 * `setQueueExcluded` writes the key `queue_excluded` in `.lpm/config.yml`. The
 * key holds a list of issue ids. When the key is absent, the list is empty and
 * the queue offers the whole board. `queueExcludedOf` in `config/lookup.ts`
 * reads the key, and `isExcludedFromQueue` in `board/tasks/ranking.ts` acts on
 * it.
 *
 * An excluded issue also excludes every issue inside it. So an excluded epic
 * removes each story under it from `lpm task next`, MCP `next_tasks`,
 * `lpm queue simulate`, `lpm queue agent` and the queue panel of `lpm ui`.
 * The documents do not change. An excluded issue stays reachable by id, for
 * example with `lpm task start <id>` or `lpm open <id>`.
 *
 * The config is edited as text, as `setPlanning` edits it. The first exclusion
 * appends one commented line. An empty list removes that line with its
 * comment, so the file is byte for byte as it was before. A line that a person
 * wrote by hand is replaced in place, and its comments stay. On a board shared
 * through git, the change is committed and pushed like any other write.
 */

export interface SetQueueExcludedResult {
  /** The ids in the key after the call. */
  excluded: string[];
  /** The ids in the key before the call. */
  previous: string[];
  /** False when the key already held this list and nothing was written. */
  changed: boolean;
}

/** The comment that the first exclusion writes above the key. */
const QUEUE_EXCLUDED_COMMENT =
  '\n# The issues that the queue does not offer, with every issue inside them.\n' +
  '# Edit the list in the queue panel of `lpm ui`, or with `lpm queue exclude`.\n';

/** A top-level `queue_excluded:` key, as one flow line or as a block list. */
const QUEUE_EXCLUDED_KEY = /^queue_excluded:[^\n]*(?:\n[ \t]+-[^\n]*)*\n?/m;

/**
 * The config text with the key `queue_excluded` set to `ids`, touching nothing
 * but the key. An empty list removes the key. Exported for
 * `boardTemplateText`, which removes the key from a template.
 */
export function configWithQueueExcluded(text: string, ids: readonly string[]): string {
  const line = ids.length ? `queue_excluded: [${ids.join(', ')}]\n` : '';
  const match = QUEUE_EXCLUDED_KEY.exec(text);
  if (match) {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    // The comment that this module wrote goes with the key. A comment that a
    // person wrote stays.
    if (!line && before.endsWith(QUEUE_EXCLUDED_COMMENT)) {
      return before.slice(0, -QUEUE_EXCLUDED_COMMENT.length) + after;
    }
    return before + line + after;
  }
  if (!line) return text;
  return `${text}${text.endsWith('\n') ? '' : '\n'}${QUEUE_EXCLUDED_COMMENT}${line}`;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * Replace the list of issues that the queue does not offer.
 *
 * Each new id must name an issue on the board. An id that the key already
 * holds can stay after its issue is deleted. The list is stored without
 * duplicates, in the order given. Writes nothing when the key already holds
 * the list.
 */
export function setQueueExcluded(paths: BoardPaths, ids: readonly string[]): SetQueueExcludedResult {
  const board = loadBoard(paths);
  const previous = [...queueExcludedOf(board.config)];
  const excluded: string[] = [];
  const unknown: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (!id || excluded.includes(id)) continue;
    const issue = board.byId.get(id) ?? board.byId.get(id.toUpperCase());
    // An id that the key already held stays, even when it names no issue any
    // more: `lpm check` reports it, and refusing it here would block every edit.
    if (issue) {
      if (!excluded.includes(issue.id)) excluded.push(issue.id);
    } else if (previous.includes(id)) excluded.push(id);
    else unknown.push(id);
  }
  if (unknown.length) {
    throw new BoardError(`No issue with id ${unknown.map((id) => `"${id}"`).join(', ')}`, [
      'The queue can exclude issues only. Run `lpm ls` to list the ids.',
    ]);
  }
  if (sameList(previous, excluded)) return { excluded, previous, changed: false };

  withBoardWrite(
    paths,
    excluded.length ? `exclude ${excluded.join(', ')} from the queue` : 'offer the whole board in the queue',
    () => {
      const next = configWithQueueExcluded(readFileSync(paths.configPath, 'utf8'), excluded);
      const parsed = parseConfigText(next);
      if (!parsed.config || !sameList(queueExcludedOf(parsed.config), excluded)) {
        throw new BoardError(`${LPM_DIR}/${CONFIG_FILE} would not validate`, [
          ...parsed.errors,
          'Check the `queue_excluded:` key in .lpm/config.yml by hand.',
        ]);
      }
      writeFileAtomic(paths.configPath, next);
    },
    board.config,
  );
  return { excluded, previous, changed: true };
}

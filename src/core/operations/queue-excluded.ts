import { readFileSync } from 'node:fs';
import type { QueueScopeLists } from '../../shared/queue-scope.js';
import { effectiveInclusions } from '../../shared/queue-scope.js';
import type { LoadedBoard } from '../board/load.js';
import { loadBoard } from '../board/load.js';
import { queueExcludedOf, queueIncludedOf } from '../config/lookup.js';
import { parseConfigText } from '../config/schema.js';
import { BoardError } from '../errors.js';
import { writeFileAtomic } from '../storage/atomic.js';
import type { BoardPaths } from '../storage/paths.js';
import { CONFIG_FILE, LPM_DIR } from '../storage/paths.js';
import { withBoardWrite } from './git-sync.js';

/**
 * Choosing which parts of the plan the queue offers.
 *
 * `setQueueScope` writes two keys in `.lpm/config.yml`. Each key holds a list
 * of issue ids, and an absent key is an empty list.
 *
 * - `queue_excluded` lists the issues that the queue does not offer. An
 *   excluded issue also excludes every issue inside it.
 * - `queue_included` lists the exceptions: issues that the queue offers
 *   although an ancestor is excluded.
 *
 * `queueExcludedOf` and `queueIncludedOf` in `config/lookup.ts` read the keys.
 * `isExcludedFromQueue` in `board/tasks/ranking.ts` acts on them, with the rule
 * of `src/shared/queue-scope.ts`.
 *
 * So an excluded epic removes each story under it from `lpm task next`, MCP
 * `next_tasks`, `lpm queue simulate`, `lpm queue agent` and the queue panel of
 * `lpm ui`. The documents do not change. An excluded issue stays reachable by
 * id, for example with `lpm task start <id>` or `lpm open <id>`.
 *
 * The config is edited as text, as `setPlanning` edits it. The first id of a
 * key appends one commented line. An empty list removes that line with its
 * comment, so the file is byte for byte as it was before. A line that a person
 * wrote by hand is replaced in place, and its comments stay. On a board shared
 * through git, the change is committed and pushed like any other write.
 */

export interface SetQueueScopeResult extends QueueScopeLists {
  /** The two lists before the call. */
  previous: QueueScopeLists;
  /** False when the keys already held these lists and nothing was written. */
  changed: boolean;
}

export interface SetQueueExcludedResult {
  /** The ids in the key after the call. */
  excluded: string[];
  /** The ids in the key before the call. */
  previous: string[];
  /** False when the key already held this list and nothing was written. */
  changed: boolean;
}

/** A key of this module, with the comment that its first id writes above it. */
interface ListKey {
  comment: string;
  /** The top-level key, as one flow line or as a block list. */
  pattern: RegExp;
  name: string;
}

const EXCLUDED: ListKey = {
  name: 'queue_excluded',
  comment:
    '\n# The issues that the queue does not offer, with every issue inside them.\n' +
    '# Edit the list in the queue panel of `lpm ui`, or with `lpm queue exclude`.\n',
  pattern: /^queue_excluded:[^\n]*(?:\n[ \t]+-[^\n]*)*\n?/m,
};

const INCLUDED: ListKey = {
  name: 'queue_included',
  comment:
    '\n# The issues that the queue offers although `queue_excluded` covers them.\n' +
    '# Edit the list in the queue panel of `lpm ui`, or with `lpm queue include`.\n',
  pattern: /^queue_included:[^\n]*(?:\n[ \t]+-[^\n]*)*\n?/m,
};

/** The config text with one key set to `ids`. An empty list removes the key. */
function configWithList(text: string, key: ListKey, ids: readonly string[]): string {
  const line = ids.length ? `${key.name}: [${ids.join(', ')}]\n` : '';
  const match = key.pattern.exec(text);
  if (match) {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    // The comment that this module wrote goes with the key. A comment that a
    // person wrote stays.
    if (!line && before.endsWith(key.comment)) {
      return before.slice(0, -key.comment.length) + after;
    }
    return before + line + after;
  }
  if (!line) return text;
  return `${text}${text.endsWith('\n') ? '' : '\n'}${key.comment}${line}`;
}

/**
 * The config text with the keys `queue_excluded` and `queue_included` set to
 * `lists`, touching nothing but the two keys. Exported for
 * `boardTemplateText`, which removes both keys from a template.
 */
export function configWithQueueScope(text: string, lists: QueueScopeLists): string {
  return configWithList(configWithList(text, EXCLUDED, lists.excluded), INCLUDED, lists.included);
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * The ids as the board writes them, without duplicates. An id that the key
 * already held stays, even when it names no issue any more: `lpm check`
 * reports it, and refusing it here would block every edit. Any other unknown
 * id goes to `unknown`.
 */
function resolveIds(
  board: LoadedBoard,
  ids: readonly string[],
  previous: readonly string[],
  unknown: string[],
): string[] {
  const resolved: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (!id) continue;
    const issue = board.byId.get(id) ?? board.byId.get(id.toUpperCase());
    const name = issue?.id ?? (previous.includes(id) ? id : null);
    if (name === null) unknown.push(id);
    else if (!resolved.includes(name)) resolved.push(name);
  }
  return resolved;
}

/**
 * Replace the two lists that choose what the queue offers.
 *
 * Each new id must name an issue on the board. An id that a key already holds
 * can stay after its issue is deleted. The lists are stored without
 * duplicates, in the order given. An id of `included` with no excluded
 * ancestor changes nothing, so the call leaves it out. Writes nothing when the
 * keys already hold the lists.
 */
export function setQueueScope(paths: BoardPaths, lists: QueueScopeLists): SetQueueScopeResult {
  const board = loadBoard(paths);
  const previous: QueueScopeLists = {
    excluded: [...queueExcludedOf(board.config)],
    included: [...queueIncludedOf(board.config)],
  };
  const unknown: string[] = [];
  const excluded = resolveIds(board, lists.excluded, previous.excluded, unknown);
  const included = effectiveInclusions(
    { excluded, included: resolveIds(board, lists.included, previous.included, unknown) },
    (id) => board.byId.get(id)?.parentId,
  );
  if (unknown.length) {
    throw new BoardError(`No issue with id ${unknown.map((id) => `"${id}"`).join(', ')}`, [
      'The queue can exclude and include issues only. Run `lpm ls` to list the ids.',
    ]);
  }
  if (sameList(previous.excluded, excluded) && sameList(previous.included, included)) {
    return { excluded, included, previous, changed: false };
  }

  const exceptions = included.length ? `, except ${included.join(', ')}` : '';
  withBoardWrite(
    paths,
    excluded.length
      ? `exclude ${excluded.join(', ')} from the queue${exceptions}`
      : 'offer the whole board in the queue',
    () => {
      const next = configWithQueueScope(readFileSync(paths.configPath, 'utf8'), { excluded, included });
      const { config, errors } = parseConfigText(next);
      if (
        !config ||
        !sameList(queueExcludedOf(config), excluded) ||
        !sameList(queueIncludedOf(config), included)
      ) {
        throw new BoardError(`${LPM_DIR}/${CONFIG_FILE} would not validate`, [
          ...errors,
          'Check the keys `queue_excluded` and `queue_included` in .lpm/config.yml by hand.',
        ]);
      }
      writeFileAtomic(paths.configPath, next);
    },
    board.config,
  );
  return { excluded, included, previous, changed: true };
}

/**
 * Replace the list of issues that the queue does not offer, and keep the
 * exceptions that still apply. @see setQueueScope
 */
export function setQueueExcluded(paths: BoardPaths, ids: readonly string[]): SetQueueExcludedResult {
  const { config } = loadBoard(paths);
  const result = setQueueScope(paths, { excluded: ids, included: queueIncludedOf(config) });
  return {
    excluded: [...result.excluded],
    previous: [...result.previous.excluded],
    changed: result.changed,
  };
}

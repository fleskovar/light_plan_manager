import type { BoardPaths } from '../../core/index.js';
import {
  BoardError,
  deleteView,
  listViewIds,
  readView,
  viewExists,
  viewIdFor,
  writeView,
} from '../../core/index.js';
import type { ViewDocument, ViewMode, ViewSummary } from '../../shared/index.js';
import { compactChanges, emptyView, summarize } from '../../shared/index.js';
import { parseView } from './schema.js';

/**
 * Reading and writing views, with the two rules the app relies on: a view is
 * always compacted on the way in and out, and a view never keeps a member that
 * the board no longer has.
 */

export function listViews(paths: BoardPaths): ViewSummary[] {
  return listViewIds(paths)
    .map((id) => {
      try {
        return summarize(parseView(readView(paths, id), id));
      } catch {
        // The list skips a view file that does not parse, so the app still opens.
        return null;
      }
    })
    .filter((entry): entry is ViewSummary => entry !== null)
    .sort((a, b) => b.updated.localeCompare(a.updated));
}

export function loadView(paths: BoardPaths, id: string): ViewDocument {
  return parseView(readView(paths, id), id);
}

/** The part of a board that `pruneView` reads. A `LoadedBoard` and a `BoardSnapshot` both have it. */
export interface DrawnIds {
  issues: readonly { id: string }[];
  templates: readonly { id: string }[];
}

/**
 * Drop members and layout entries whose documents are gone. A view is a way of
 * looking at the board, so the board wins whenever the two disagree.
 */
export function pruneView(view: ViewDocument, board: DrawnIds): ViewDocument {
  // Whichever collection the view is a canvas over. A registry view whose
  // members were checked against the issues would come back empty every time.
  const drawn = view.mode === 'templates' ? board.templates : board.issues;
  const known = new Set(drawn.map((node) => node.id));
  const pending = new Set(
    view.changes.filter((change) => change.kind === 'create').map((change) => change.id),
  );
  const alive = (id: string): boolean => known.has(id) || pending.has(id);

  const members = view.members.filter(alive);
  const layout = Object.fromEntries(Object.entries(view.layout).filter(([id]) => alive(id)));
  if (!view.levelLayouts) return { ...view, members, layout };
  const levelLayouts = Object.fromEntries(
    Object.entries(view.levelLayouts).map(([level, entries]) => [
      level,
      Object.fromEntries(Object.entries(entries).filter(([id]) => alive(id))),
    ]),
  );
  return { ...view, members, layout, levelLayouts };
}

export function saveView(paths: BoardPaths, view: ViewDocument): ViewDocument {
  const stored: ViewDocument = {
    ...view,
    changes: compactChanges(view.changes),
    updated: new Date().toISOString(),
  };
  writeView(paths, stored.id, stored);
  return stored;
}

/**
 * Write a view that already has a file, and refuse a view that has none.
 *
 * The autosave of the web app calls this function. A second browser window can
 * hold a view that the first window deleted. Without the refusal, the autosave
 * of the second window writes the deleted file again.
 */
export function updateView(paths: BoardPaths, view: ViewDocument): ViewDocument {
  if (!viewExists(paths, view.id)) {
    throw new BoardError(`No view "${view.id}"`, ['Another window deleted this view.']);
  }
  return saveView(paths, view);
}

/**
 * Give the keys of `display` in every view file the new names of renamed issue
 * types. `renames` maps an old type name to its new name, as
 * `editBoardConfig` returns it. Without this, a level that a view draws as
 * badges turns back into nodes when its type gets another name.
 *
 * The field `updated` of a rewritten view stays, so the order of the view list
 * does not change. A view file that does not parse is left alone.
 */
export function renameViewTypes(paths: BoardPaths, renames: Record<string, string>): void {
  if (!Object.keys(renames).length) return;
  for (const id of listViewIds(paths)) {
    let view: ViewDocument;
    try {
      view = loadView(paths, id);
    } catch {
      continue;
    }
    if (!Object.keys(view.display).some((type) => type in renames)) continue;
    const display = Object.fromEntries(
      Object.entries(view.display).map(([type, mode]) => [renames[type] ?? type, mode]),
    );
    writeView(paths, id, { ...view, display });
  }
}

const sameName = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The id for a new view: the slug of the name, or the slug with a number when
 * a file already uses the slug. A renamed view keeps its id, so the slug of a
 * free name can belong to another view.
 */
function freeViewId(paths: BoardPaths, name: string): string {
  const slug = viewIdFor(name);
  if (!viewExists(paths, slug)) return slug;
  for (let suffix = 2; ; suffix += 1) {
    const id = `${slug}-${suffix}`;
    if (!viewExists(paths, id)) return id;
  }
}

export function createView(
  paths: BoardPaths,
  name: string,
  mode: ViewMode = 'board',
  description = '',
): ViewDocument {
  const trimmed = name.trim();
  if (!trimmed) throw new BoardError('A view needs a name');
  const taken = listViews(paths).find((view) => sameName(view.name, trimmed));
  if (taken) {
    throw new BoardError(`A view called "${taken.name}" already exists`, [
      'Pick another name, or open the existing view.',
    ]);
  }
  const view = emptyView(freeViewId(paths, trimmed), trimmed, undefined, description.trim());
  return saveView(paths, { ...view, mode });
}

export function removeView(paths: BoardPaths, id: string): void {
  if (!viewExists(paths, id)) throw new BoardError(`No view "${id}"`);
  deleteView(paths, id);
}

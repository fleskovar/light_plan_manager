import { realpathSync } from 'node:fs';
import path from 'node:path';
import { samePath } from '../storage/central.js';
import { gitMainWorktree, gitTopLevel } from '../storage/git.js';
import type { BoardPaths } from '../storage/paths.js';

/**
 * The workspace: the folder where the files of the work change. The commands of
 * conditions run there, and so do the commands of actions with
 * `run_in: workspace`. Both runners select the folder with this rule.
 * @see docs/conditions.md
 */

/**
 * The workspace of a command that runs in `cwd`: the git worktree when `cwd` is
 * in one that uses this board, else the project folder of the board.
 *
 * A worktree can use a board in two ways: through `lpm worktree link`, or
 * because it is a folder below the main checkout. `paths.root` is the main
 * checkout in both cases, and the work is not there.
 */
export function defaultWorkspace(paths: BoardPaths, cwd: string = process.cwd()): string {
  if (paths.linkedFrom) return paths.linkedFrom;
  const top = gitTopLevel(cwd);
  if (!top) return paths.root;
  const main = gitMainWorktree(cwd);
  const project = gitTopLevel(paths.root);
  if (!main || !project || samePath(top, main) || !samePath(main, project)) return paths.root;
  // The project can be a folder inside the repository. git answers with real paths.
  const inside = path.relative(real(main), real(paths.root));
  return inside.startsWith('..') ? paths.root : path.join(top, inside);
}

function real(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return path.resolve(folder);
  }
}

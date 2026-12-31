import type { BoardPaths, LoadedBoard } from '../../core/index.js';
import {
  approveActions,
  defaultWorkspace,
  findIssue,
  findRegistryTemplate,
  gitBranch,
  readIssueActions,
  removeAction,
  resetAction,
  runActions,
  saveAction,
} from '../../core/index.js';
import type { ActionInputDto, ActionMode, ActionRunDto, ActionWorkspaceDto, IssueActionsDto } from '../../shared/index.js';
import { emptyIssueActions, toBoardActions, toIssueActions } from '../../sync/index.js';
import { readBoard } from '../board-cache.js';
import { pullBeforeWrite } from '../git.js';
import { HttpError, readJson, sendJson } from '../http/respond.js';
import type { Router } from '../http/router.js';

/**
 * Actions, like comments and flags, are written immediately rather than
 * queued in the view.
 *
 * A view replays its queued changes over the board when it is pushed. The
 * runner writes the run state of an action into the same file at any moment,
 * so a definition replayed from a view could write over a run that happened
 * since. Each route here reads `_actions.md` again under the board lock and
 * changes one entry.
 *
 * The routes that save an action approve its command for this checkout. The
 * person at the browser typed or read the command, which is what an approval
 * records. The MCP tools never approve.
 */
export function actionRoutes(router: Router, paths: BoardPaths): void {
  const actionsOf = (board: LoadedBoard, id: string): IssueActionsDto => {
    // A template holds actions too. They never fire: `lpm template apply` copies them.
    const holder = findIssue(board, id) ?? findRegistryTemplate(board, id);
    if (!holder) throw new HttpError(404, `No issue or template with id "${id}"`);
    const entry = readIssueActions(board, holder);
    return entry ? toIssueActions(entry) : emptyIssueActions(holder.id);
  };

  /** After a write, the panel shows the file as it is on disk now. */
  const reply = (id: string): IssueActionsDto => actionsOf(readBoard(paths), id);

  router.get('/api/actions', ({ res }) => {
    sendJson(res, 200, toBoardActions(readBoard(paths)));
  });

  // `lpm ui` usually runs in the main checkout, and the work can be in a
  // worktree. The web app shows this folder before it fires an action there.
  router.get('/api/actions/workspace', ({ res }) => {
    const folder = defaultWorkspace(paths);
    const workspace: ActionWorkspaceDto = { folder, branch: gitBranch(folder) };
    sendJson(res, 200, workspace);
  });

  router.post('/api/actions/run', async ({ req, res }) => {
    const body = await readJson<{ mode?: ActionMode }>(req);
    pullBeforeWrite(paths);
    const runs: ActionRunDto[] = await runActions(readBoard(paths), { mode: body.mode });
    sendJson(res, 200, { runs });
  });

  router.get('/api/documents/:id/actions', ({ res, params }) => {
    sendJson(res, 200, actionsOf(readBoard(paths), params.id!));
  });

  router.post('/api/documents/:id/actions', async ({ req, res, params }) => {
    const body = await readJson<{ action?: ActionInputDto }>(req);
    if (!body.action?.id) throw new HttpError(400, 'An action needs an id');
    pullBeforeWrite(paths);
    saveAction(readBoard(paths), params.id!, body.action, { as: 'create', approve: true });
    sendJson(res, 201, reply(params.id!));
  });

  router.put('/api/documents/:id/actions/:action', async ({ req, res, params }) => {
    const body = await readJson<{ action?: ActionInputDto }>(req);
    if (!body.action) throw new HttpError(400, 'Send the action to save');
    pullBeforeWrite(paths);
    saveAction(readBoard(paths), params.id!, { ...body.action, id: params.action! }, { as: 'update', approve: true });
    sendJson(res, 200, reply(params.id!));
  });

  router.delete('/api/documents/:id/actions/:action', ({ res, params }) => {
    pullBeforeWrite(paths);
    removeAction(readBoard(paths), params.id!, params.action!);
    sendJson(res, 200, reply(params.id!));
  });

  router.post('/api/documents/:id/actions/:action/run', async ({ req, res, params }) => {
    const body = await readJson<{ force?: boolean }>(req);
    pullBeforeWrite(paths);
    const runs = await runActions(readBoard(paths), {
      issue: params.id!,
      action: params.action!,
      force: body.force === true,
    });
    sendJson(res, 200, { runs, actions: reply(params.id!) });
  });

  router.post('/api/documents/:id/actions/:action/reset', ({ res, params }) => {
    pullBeforeWrite(paths);
    resetAction(readBoard(paths), params.id!, params.action!);
    sendJson(res, 200, reply(params.id!));
  });

  router.post('/api/documents/:id/actions/:action/approve', ({ res, params }) => {
    approveActions(readBoard(paths), params.id!, params.action!);
    sendJson(res, 200, reply(params.id!));
  });
}

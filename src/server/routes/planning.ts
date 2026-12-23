import type { BoardPaths } from '../../core/index.js';
import {
  findResource,
  planningOf,
  queueExcludedOf,
  queueIncludedOf,
  setPlanning,
  setQueueScope,
  simulateQueue,
} from '../../core/index.js';
import type { Planning, QueueSequenceDto } from '../../shared/index.js';
import { toQueueSequence } from '../../sync/dto.js';
import { pullBeforeWrite } from '../git.js';
import { readBoard, readBoardShared } from '../board-cache.js';
import { HttpError, readJson, sendJson } from '../http/respond.js';
import type { Router } from '../http/router.js';

/**
 * The queue the panel down the left edge reads, and the switch above it.
 *
 * `GET /api/queue` is the engine's sequence — `simulateQueue`, which is
 * `lpm task next` asked again after every step — so the panel numbers its
 * cards in the order developers and agents will actually be handed the work.
 * Mirroring that ranking in the browser was tried and drifted (the panel left
 * out the schedule and the column); asking the engine cannot.
 *
 * `PUT /api/planning` switches the board between its periods and one queue.
 * Like a flag it is written straight through rather than queued in a view: it
 * is board config, not a change to the plan, and `setPlanning` touches no
 * document.
 *
 * `PUT /api/queue/excluded` replaces the lists that choose what the queue
 * offers. The body is `{ "ids": ["LP-3"], "included": ["LP-9"] }`.
 * `setQueueScope` writes `ids` to the key `queue_excluded` and `included` to the
 * key `queue_included` in `.lpm/config.yml`, and touches no document. Without
 * `included`, the stored exceptions stay. The response holds the lists in force
 * afterwards.
 */
export function planningRoutes(router: Router, paths: BoardPaths): void {
  router.get('/api/queue', async ({ res, query }) => {
    const board = await readBoardShared(paths);
    const wanted = query.get('resource');
    // The editor shows the whole board whoever is looking, as the panel always
    // has: no profile scope, and nothing parked asked back for.
    const resource = wanted ? findResource(board, wanted) : null;
    if (wanted && !resource) throw new HttpError(404, `No resource with id "${wanted}"`);
    const body: QueueSequenceDto = toQueueSequence(board, simulateQueue(board, resource));
    sendJson(res, 200, body);
  });

  router.put('/api/planning', async ({ req, res }) => {
    const body = await readJson<{ planning?: string }>(req);
    if (body.planning !== 'periods' && body.planning !== 'queue') {
      throw new HttpError(400, 'planning must be "periods" or "queue"');
    }
    pullBeforeWrite(paths);
    const result = setPlanning(paths, body.planning);
    const planning: Planning = planningOf(readBoard(paths).config);
    sendJson(res, 200, { planning, changed: result.changed });
  });

  router.put('/api/queue/excluded', async ({ req, res }) => {
    const body = await readJson<{ ids?: unknown; included?: unknown }>(req);
    const { ids, included } = body;
    if (!isIdList(ids)) throw new HttpError(400, 'ids must be a list of issue ids');
    if (included !== undefined && !isIdList(included)) {
      throw new HttpError(400, 'included must be a list of issue ids');
    }
    pullBeforeWrite(paths);
    const result = setQueueScope(paths, {
      excluded: ids,
      included: included ?? queueIncludedOf(readBoard(paths).config),
    });
    const { config } = readBoard(paths);
    sendJson(res, 200, {
      queueExcluded: [...queueExcludedOf(config)],
      queueIncluded: [...queueIncludedOf(config)],
      changed: result.changed,
    });
  });
}

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === 'string');
}

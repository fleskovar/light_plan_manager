import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { BoardPaths, Issue, LoadedBoard } from '../src/core/index.js';
import {
  ACTIONS_FILE,
  boardActions,
  checkBoard,
  createIssue,
  createPeriod,
  createTemplate,
  findIssue,
  linkIssue,
  moveNode,
  readActionLog,
  readIssueActions,
  runActions,
  saveAction,
  updateNode,
} from '../src/core/index.js';
import type { ActionInputDto, Plan } from '../src/shared/index.js';
import {
  counterFactory,
  describeTrigger,
  parseAction,
  planDuplicate,
  planInstantiate,
  resolveDateRef,
} from '../src/shared/index.js';
import { parseAttrFlags, parseDateFlags } from '../src/cli/action-flags.js';
import { boardView } from '../src/cli/plan.js';
import { applyChanges, toSnapshot } from '../src/sync/index.js';
import { cleanupBoards, makeBoard, reload } from './helpers.js';

afterAll(cleanupBoards);

/**
 * The attribute and date tests of a trigger, and the actions that `lpm copy`
 * and `lpm template apply` carry. The board is the one `test/actions.test.ts`
 * uses: program > epic > feature > two stories, LP-5 depends on LP-4.
 */
function seed(): BoardPaths {
  const paths = makeBoard('scrum', 'LP');
  createIssue(reload(paths), { type: 'program', title: 'Platform' });
  createIssue(reload(paths), { type: 'epic', title: 'Checkout', parentId: 'LP-1' });
  createIssue(reload(paths), { type: 'feature', title: 'Guest flow', parentId: 'LP-2' });
  createIssue(reload(paths), { type: 'user_story', title: 'Guest pays', parentId: 'LP-3' });
  createIssue(reload(paths), { type: 'user_story', title: 'Guest gets a receipt', parentId: 'LP-3' });
  const board = reload(paths);
  linkIssue(board, findIssue(board, 'LP-5')!, { dependsOn: ['LP-4'] });
  return paths;
}

function issue(paths: BoardPaths, id: string): { board: LoadedBoard; issue: Issue } {
  const board = reload(paths);
  return { board, issue: findIssue(board, id)! };
}

function add(paths: BoardPaths, id: string, input: ActionInputDto): void {
  saveAction(reload(paths), id, input, { as: 'create', approve: true });
}

function finish(paths: BoardPaths, id: string): void {
  const { board, issue: target } = issue(paths, id);
  moveNode(board, target, { status: 'done' });
}

function actionsOf(paths: BoardPaths, id: string) {
  const { board, issue: holder } = issue(paths, id);
  return readIssueActions(board, holder)!;
}

function apply(paths: BoardPaths, plan: Plan): void {
  if (!plan.ok) throw new Error(plan.error);
  expect(applyChanges(paths, plan.changes).failures).toEqual([]);
}

describe('attribute and date tests', () => {
  let paths: BoardPaths;
  beforeEach(() => {
    paths = seed();
  });

  function setAttributes(id: string, attributes: Record<string, unknown>): void {
    const { board, issue: target } = issue(paths, id);
    updateNode(board, target, { attributes });
  }

  it('reads a list, a bound, a list element and an empty value', () => {
    add(paths, 'LP-5', {
      id: 'big',
      when: {
        source: 'upstream',
        attributes: { priority: ['high', 'critical'], story_points: { gte: 5 }, labels: { contains: 'backend' } },
      },
      prompt: 'Review the big upstream story.',
    });
    expect(actionsOf(paths, 'LP-5').actions[0]!.met).toBe(false);
    setAttributes('LP-4', { priority: 'high', story_points: 8, labels: ['backend', 'api'] });
    expect(actionsOf(paths, 'LP-5').actions[0]!.met).toBe(true);
    setAttributes('LP-4', { story_points: 3 });
    expect(actionsOf(paths, 'LP-5').actions[0]!.met).toBe(false);

    add(paths, 'LP-4', { id: 'sized', when: { source: 'self', attributes: { story_points: { set: true } } }, prompt: 'Sized.' });
    expect(actionsOf(paths, 'LP-4').actions[0]!.met).toBe(true);
  });

  it('reads the dates of the period against today', () => {
    const increment = createPeriod(reload(paths), { type: 'increment', title: 'PI 1', starts: '2026-08-03', ends: '2026-10-30' });
    const period = createPeriod(reload(paths), {
      type: 'sprint',
      title: 'Sprint 1',
      parentId: increment.id,
      starts: '2026-08-03',
      ends: '2026-08-14',
    });
    const scheduled = issue(paths, 'LP-4');
    moveNode(scheduled.board, scheduled.issue, { period: period.id });
    add(paths, 'LP-4', {
      id: 'overrun',
      when: { source: 'self', dates: { 'period.ends': { before: 'today' } } },
      prompt: 'The sprint ended before this story did.',
    });
    add(paths, 'LP-4', {
      id: 'soon',
      when: { source: 'self', dates: { 'period.ends': { on_or_before: 'today+3', after: 'today' } } },
      prompt: 'Three days left.',
    });

    const metOn = (today: string): string[] => {
      const board = reload(paths);
      return readIssueActions(board, findIssue(board, 'LP-4')!, undefined, { today })!
        .actions.filter((held) => held.met)
        .map((held) => held.action.id);
    };
    expect(metOn('2026-08-10')).toEqual([]);
    expect(metOn('2026-08-12')).toEqual(['soon']);
    expect(metOn('2026-08-15')).toEqual(['overrun']);
  });

  it('fires a date trigger on the day the runner is told it is', async () => {
    add(paths, 'LP-4', { id: 'old', when: { source: 'self', dates: { created: { before: 'today-30' } } }, prompt: 'Stale.' });
    expect(await runActions(reload(paths), { today: '2000-01-01' })).toEqual([]);
    expect((await runActions(reload(paths), { today: '2099-01-01' }))[0]!.outcome).toBe('delivered');
  });

  it('refuses an attribute that no type declares and a field that is not a date', () => {
    const board = reload(paths);
    expect(() =>
      saveAction(board, 'LP-5', { id: 'a', when: { attributes: { colour: 'red' } }, prompt: 'x' }, { as: 'create' }),
    ).toThrow(/reads a field the board does not have/);
    expect(() =>
      saveAction(board, 'LP-5', { id: 'a', when: { dates: { priority: 'today' } }, prompt: 'x' }, { as: 'create' }),
    ).toThrow(/reads a field the board does not have/);
  });

  it('names a bad test in the words of parseAction', () => {
    const parsed = parseAction({ id: 'a', when: { attributes: { story_points: { gte: 'five' } }, dates: { created: 'soon' } }, prompt: 'x' });
    expect(parsed.problems.join(' ')).toMatch(/story_points.gte" must be a number/);
    expect(parsed.problems.join(' ')).toMatch(/"when.dates.created" must be a date/);
  });

  it('describes the tests and resolves a relative date', () => {
    const when = parseAction({
      id: 'a',
      when: {
        source: 'self',
        status: 'in_progress',
        attributes: { story_points: { gte: 5 } },
        dates: { 'period.ends': { on_or_before: 'today+2' } },
      },
      prompt: 'x',
    }).action!.when;
    expect(describeTrigger(when)).toBe(
      'when this issue is in_progress, where story_points is at least 5 and period.ends is on or before today+2',
    );
    expect(resolveDateRef('today+2', '2026-12-30')).toBe('2027-01-01');
    expect(resolveDateRef('today-1', '2026-03-01')).toBe('2026-02-28');
  });

  it('reads the --attr and --date flags of the CLI', () => {
    expect(parseAttrFlags(['priority=high,critical', 'points>=3', 'points<8', 'labels~api', '!reviewer?'])).toEqual({
      priority: { in: ['high', 'critical'] },
      points: { gte: 3, lt: 8 },
      labels: { contains: 'api' },
      reviewer: { set: false },
    });
    expect(parseDateFlags(['needed_by<=today+2', 'created>2026-01-01'])).toEqual({
      needed_by: { on_or_before: 'today+2' },
      created: { after: '2026-01-01' },
    });
    expect(parseAttrFlags([''])).toEqual({});
    expect(() => parseDateFlags(['needed_by<=soon'])).toThrow(/Cannot read --date/);
  });
});

describe('copying actions', () => {
  it('copies the actions of each copied issue, with their run state, and points them at the copies', async () => {
    const paths = seed();
    add(paths, 'LP-5', { id: 'inside', when: { source: ['LP-4'], status: ['done'] }, prompt: 'LP-4 is done.' });
    add(paths, 'LP-5', { id: 'outside', when: { source: ['LP-3'], status: ['done'] }, prompt: 'The feature is done.' });
    add(paths, 'LP-5', { id: 'once', when: { source: 'self', status: ['backlog'] }, prompt: 'Fired already.' });
    await runActions(reload(paths), { issue: 'LP-5', action: 'once' });

    apply(paths, planDuplicate(boardView(reload(paths)), counterFactory(), ['LP-4', 'LP-5']));
    const board = reload(paths);
    const story4 = board.issues.find((entry) => entry.title === 'Guest pays (copy)')!;
    const story5 = board.issues.find((entry) => entry.title === 'Guest gets a receipt (copy)')!;

    const copied = readIssueActions(board, story5)!;
    const byId = Object.fromEntries(copied.actions.map((entry) => [entry.action.id, entry.action]));
    expect(byId.inside!.when.source).toEqual([story4.id]);
    expect(byId.outside!.when.source).toEqual(['LP-3']);
    expect(byId.once!.fired).toMatchObject({ result: 'delivered' });
    const log = readActionLog(copied.log);
    expect(log.map((entry) => entry.result)).toEqual(['delivered', 'copied']);

    // The copy waits for the copy of LP-4, not for LP-4.
    const inside = (): boolean => actionsOf(paths, story5.id).actions.find((entry) => entry.action.id === 'inside')!.met;
    finish(paths, 'LP-4');
    expect(inside()).toBe(false);
    finish(paths, story4.id);
    expect(inside()).toBe(true);
  });

  it('names the source of the actions on the create, so the working copy can show them', () => {
    const paths = seed();
    add(paths, 'LP-5', { id: 'a', when: { source: 'self', status: ['done'] }, prompt: 'A.' });
    const plan = planDuplicate(boardView(reload(paths)), counterFactory(), ['LP-5']);
    const first = plan.ok ? plan.changes[0] : undefined;
    expect(first?.kind === 'create' ? first.patch.actionsFrom : undefined).toMatchObject({ from: 'LP-5' });
  });

  it('copies the actions of a template onto the issues it creates, with the parameters filled in', async () => {
    const paths = seed();
    const folder = createTemplate(reload(paths), { type: 'folder', title: 'Delivery' });
    const epicSlot = createTemplate(reload(paths), { type: 'folder', title: 'Epic slot', parentId: folder.id });
    const feature = createTemplate(reload(paths), {
      type: 'feature',
      title: '{{name}} flow',
      parentId: epicSlot.id,
      params: { name: { type: 'string', required: true } },
    });
    const build = createTemplate(reload(paths), { type: 'user_story', title: 'Build {{name}}', parentId: feature.id });
    const ship = createTemplate(reload(paths), { type: 'user_story', title: 'Ship {{name}}', parentId: feature.id });
    add(paths, ship.id, {
      id: 'release-notes',
      title: 'Notes for {{name}}',
      when: { source: [build.id], status: ['done'] },
      prompt: 'Write the release notes for {{name}}.',
    });

    // A template holds actions and never fires them.
    expect(boardActions(reload(paths)).map((entry) => entry.holder.id)).not.toContain(ship.id);
    expect(toSnapshot(reload(paths)).templates.find((entry) => entry.id === ship.id)!.actions).toHaveLength(1);

    apply(paths, planInstantiate(boardView(reload(paths)), counterFactory(), feature.id, { parentId: 'LP-2', params: { name: 'Refunds' } }));
    const board = reload(paths);
    const built = board.issues.find((entry) => entry.title === 'Build Refunds')!;
    const shipped = board.issues.find((entry) => entry.title === 'Ship Refunds')!;
    const [held] = readIssueActions(board, shipped)!.actions;
    expect(held!.action).toMatchObject({
      title: 'Notes for Refunds',
      prompt: 'Write the release notes for Refunds.',
      when: { source: [built.id] },
    });

    finish(paths, built.id);
    const runs = await runActions(reload(paths));
    expect(runs.map((run) => `${run.issue}:${run.outcome}`)).toEqual([`${shipped.id}:delivered`]);
  });

  it('checks the actions of a template like those of an issue', () => {
    const paths = seed();
    const folder = createTemplate(reload(paths), { type: 'folder', title: 'Delivery' });
    const epic = createTemplate(reload(paths), { type: 'epic', title: 'E', parentId: folder.id });
    writeFileSync(
      path.join(reload(paths).templatesById.get(epic.id)!.dir, ACTIONS_FILE),
      '---\nactions:\n  - id: a\n    when:\n      attributes:\n        colour: red\n    prompt: x\n---\n',
      'utf8',
    );
    const messages = checkBoard(reload(paths)).map((problem) => problem.message);
    expect(messages.some((message) => message.includes('no issue type declares the attribute "colour"'))).toBe(true);
  });

  it('refuses actions on a registry folder', () => {
    const paths = seed();
    const folder = createTemplate(reload(paths), { type: 'folder', title: 'Delivery' });
    expect(() => add(paths, folder.id, { id: 'a', when: { status: ['done'] }, prompt: 'x' })).toThrow(/registry folder/);
  });
});

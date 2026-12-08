import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BoardPaths, Issue, LoadedBoard } from '../src/core/index.js';
import {
  ACTIONS_FILE,
  approveActions,
  boardActions,
  checkBoard,
  commandDigest,
  createIssue,
  enableAutoActions,
  findIssue,
  flagIssue,
  linkIssue,
  moveNode,
  readActionFile,
  readActionLog,
  readIssueActions,
  readLocal,
  removeAction,
  resetAction,
  runActions,
  saveAction,
  settleAutoActions,
} from '../src/core/index.js';
import type { ActionInputDto } from '../src/shared/index.js';
import { describeTrigger, parseAction } from '../src/shared/index.js';
import { createMcpServer } from '../src/mcp/index.js';
import { toSnapshot } from '../src/sync/index.js';
import { cleanupBoards, makeBoard, reload } from './helpers.js';

afterAll(cleanupBoards);

/** A command that prints its argument, in a form that cmd.exe and sh both run. */
const echo = (text: string): string => `node -e "console.log('${text}', process.env.LPM_ACTION_SOURCES)"`;

/**
 * program > epic > feature > two stories, and LP-5 depends on LP-4. The
 * actions in these tests live on LP-5 and watch LP-4, the way "commit when the
 * previous story is done" does.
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

function add(paths: BoardPaths, id: string, input: ActionInputDto, approve = true): void {
  saveAction(reload(paths), id, input, { as: 'create', approve });
}

function finish(paths: BoardPaths, id: string): void {
  const { board, issue: target } = issue(paths, id);
  moveNode(board, target, { status: 'done' });
}

function actionsOf(paths: BoardPaths, id: string) {
  const { board, issue: holder } = issue(paths, id);
  return readIssueActions(board, holder)!;
}

describe('parseAction', () => {
  it('fills the defaults and keeps the definition short when written back', () => {
    const parsed = parseAction({ id: 'docs', when: { status: 'done' }, prompt: 'Write the docs.' });
    expect(parsed.problems).toEqual([]);
    expect(parsed.action).toMatchObject({
      id: 'docs',
      title: 'docs',
      mode: 'manual',
      when: { source: 'self', status: ['done'], flag: [], match: 'all' },
      run: null,
      timeout: 300,
      fired: null,
    });
  });

  it('names each problem of a broken entry, and keeps the entry so it can be shown', () => {
    const parsed = parseAction({ id: 'Bad Id', mode: 'sometimes', when: { source: 'upsteam' } });
    expect(parsed.action?.id).toBe('Bad Id');
    expect(parsed.problems.join(' ')).toMatch(/lower-case/);
    expect(parsed.problems.join(' ')).toMatch(/"mode"/);
    // A lower-case word is a misspelt relation, never an issue id.
    expect(parsed.problems.join(' ')).toMatch(/"when.source"/);
    expect(parsed.problems.join(' ')).toMatch(/"run" command, a "prompt"/);
    expect(parsed.problems.join(' ')).toMatch(/"status", a "flag"/);
  });

  it('reads issue ids as an explicit source', () => {
    expect(parseAction({ id: 'a', when: { source: 'LP-7, LP-9', flag: 'help' }, prompt: 'x' }).action?.when.source).toEqual([
      'LP-7',
      'LP-9',
    ]);
  });

  it('treats a damaged run record as a failed run, so a command never runs twice', () => {
    const parsed = parseAction({ id: 'a', when: { status: 'done' }, run: 'x', fired: 'yes' });
    expect(parsed.action?.fired?.result).toBe('failed');
    expect(parsed.problems.join(' ')).toMatch(/lpm actions reset/);
  });

  it('describes a trigger in one sentence', () => {
    const when = parseAction({ id: 'a', when: { source: 'upstream', status: 'done' }, prompt: 'x' }).action!.when;
    expect(describeTrigger(when)).toBe('when every upstream issue is done');
    const flagged = parseAction({ id: 'a', when: { source: ['LP-7'], flag: 'help' }, prompt: 'x' }).action!.when;
    expect(describeTrigger(flagged)).toBe('when LP-7 is flagged help');
  });
});

describe('triggers', () => {
  let paths: BoardPaths;
  beforeEach(() => {
    paths = seed();
  });

  it('waits for every upstream issue, and holds once the last one is done', () => {
    add(paths, 'LP-5', { id: 'next', when: { source: 'upstream', status: ['done'] }, prompt: 'Start.' });
    expect(actionsOf(paths, 'LP-5').actions[0]!.state).toBe('waiting');
    finish(paths, 'LP-4');
    const held = actionsOf(paths, 'LP-5').actions[0]!;
    expect(held.state).toBe('due');
    expect(held.matched.map((entry) => entry.id)).toEqual(['LP-4']);
  });

  it('never holds for an empty source set under "all"', () => {
    add(paths, 'LP-4', { id: 'next', when: { source: 'upstream', status: ['done'] }, prompt: 'Start.' });
    expect(actionsOf(paths, 'LP-4').actions[0]!.met).toBe(false);
  });

  it('reads the parent, the children, the downstream issues and a flag', () => {
    add(paths, 'LP-3', { id: 'kids', when: { source: 'children', status: ['done'], match: 'any' }, prompt: 'One is done.' });
    add(paths, 'LP-4', { id: 'down', when: { source: 'downstream', flag: ['help'] }, prompt: 'Help LP-5.' });
    add(paths, 'LP-5', { id: 'up', when: { source: 'parent', status: ['in_progress'] }, prompt: 'Parent started.' });

    finish(paths, 'LP-4');
    const { board, issue: target } = issue(paths, 'LP-5');
    moveNode(board, target, { status: 'in_progress' });
    const flagged = issue(paths, 'LP-5');
    flagIssue(flagged.board, flagged.issue, { reason: 'help', comment: 'Need the receipt layout.' });

    expect(actionsOf(paths, 'LP-3').actions[0]!.met).toBe(true);
    expect(actionsOf(paths, 'LP-4').actions[0]!.met).toBe(true);
    // The roll-up moved the feature to in_progress when its first story finished.
    expect(actionsOf(paths, 'LP-5').actions[0]!.met).toBe(true);
  });

  it('refuses a status, a flag or an issue the board does not have', () => {
    const board = reload(paths);
    expect(() => saveAction(board, 'LP-5', { id: 'a', when: { status: ['shipped'] }, prompt: 'x' }, { as: 'create' })).toThrow(
      /Unknown status "shipped"/,
    );
    expect(() => saveAction(board, 'LP-5', { id: 'a', when: { flag: ['sleepy'] }, prompt: 'x' }, { as: 'create' })).toThrow(
      /Unknown flag/,
    );
    expect(() =>
      saveAction(board, 'LP-5', { id: 'a', when: { source: ['LP-99'], status: ['done'] }, prompt: 'x' }, { as: 'create' }),
    ).toThrow(/No issue with id "LP-99"/);
  });
});

describe('running actions', () => {
  let paths: BoardPaths;
  beforeEach(() => {
    paths = seed();
  });

  it('delivers a prompt once and records it', async () => {
    add(paths, 'LP-5', { id: 'docs', when: { source: 'upstream', status: ['done'] }, prompt: 'Write the docs for LP-4.' });
    expect(await runActions(reload(paths))).toEqual([]);

    finish(paths, 'LP-4');
    const runs = await runActions(reload(paths));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ issue: 'LP-5', action: 'docs', outcome: 'delivered', prompt: 'Write the docs for LP-4.' });

    expect(actionsOf(paths, 'LP-5').actions[0]!.action.fired).toMatchObject({ result: 'delivered', sources: ['LP-4'] });
    expect(await runActions(reload(paths))).toEqual([]);
  });

  it('runs an approved command in the project folder and logs its output', async () => {
    add(paths, 'LP-5', { id: 'commit', when: { source: 'upstream', status: ['done'] }, run: echo('committed') });
    finish(paths, 'LP-4');

    const [run] = await runActions(reload(paths));
    expect(run).toMatchObject({ outcome: 'ok', exitCode: 0 });
    expect(run!.output).toContain('committed LP-4');

    const entry = actionsOf(paths, 'LP-5');
    expect(entry.actions[0]!.action.fired).toMatchObject({ result: 'ok', exitCode: 0 });
    const log = readActionLog(entry.log);
    expect(log.map((item) => [item.action, item.result])).toEqual([['commit', 'ok']]);
    expect(log[0]!.text).toContain('committed LP-4');
  });

  it('records a failing command as failed, and does not run it again', async () => {
    add(paths, 'LP-5', { id: 'broken', when: { source: 'self', status: ['backlog'] }, run: 'node -e "process.exit(3)"' });
    const [run] = await runActions(reload(paths));
    expect(run).toMatchObject({ outcome: 'failed', exitCode: 3 });
    expect(await runActions(reload(paths))).toEqual([]);
  });

  it('stops a command that runs past its timeout', async () => {
    add(paths, 'LP-5', {
      id: 'slow',
      when: { source: 'self', status: ['backlog'] },
      run: 'node -e "setTimeout(() => {}, 60000)"',
      timeout: 1,
    });
    const [run] = await runActions(reload(paths));
    expect(run!.outcome).toBe('failed');
    expect(run!.error).toMatch(/did not finish in 1 seconds/);
  });

  it('runs no command that nobody on this checkout approved', async () => {
    // An agent through MCP, a teammate through git or a hand edit: no approval.
    add(paths, 'LP-5', { id: 'commit', when: { source: 'self', status: ['backlog'] }, run: echo('x') }, false);
    const [run] = await runActions(reload(paths));
    expect(run!.outcome).toBe('approval');
    expect(actionsOf(paths, 'LP-5').actions[0]!.action.fired).toBeNull();

    expect(approveActions(reload(paths), 'LP-5', 'commit')).toHaveLength(1);
    expect(readLocal(paths).approved_commands).toContain(commandDigest(echo('x')));
    expect((await runActions(reload(paths)))[0]!.outcome).toBe('ok');
  });

  it('fires again after a reset, and the log records the reset', async () => {
    add(paths, 'LP-5', { id: 'docs', when: { source: 'self', status: ['backlog'] }, prompt: 'Again.' });
    await runActions(reload(paths));
    expect(resetAction(reload(paths), 'LP-5', 'docs')).toEqual(['docs']);
    expect((await runActions(reload(paths)))[0]!.outcome).toBe('delivered');
    const results = readActionLog(actionsOf(paths, 'LP-5').log).map((item) => item.result);
    expect(results).toEqual(['delivered', 'reset', 'delivered']);
  });

  it('fires a forced action whose trigger does not hold, and only the one named', async () => {
    add(paths, 'LP-5', { id: 'a', when: { source: 'upstream', status: ['done'] }, prompt: 'A.' });
    add(paths, 'LP-5', { id: 'b', when: { source: 'upstream', status: ['done'] }, prompt: 'B.' });
    const runs = await runActions(reload(paths), { issue: 'LP-5', action: 'a', force: true });
    expect(runs.map((run) => run.action)).toEqual(['a']);
    await expect(runActions(reload(paths), { action: 'a' })).rejects.toThrow(/Name the issue/);
  });

  it('runs a command once when two runners start together', async () => {
    add(paths, 'LP-5', { id: 'once', when: { source: 'self', status: ['backlog'] }, run: 'node -e "setTimeout(() => {}, 300)"' });
    // Both load the board before either runs, the way two agent hooks do.
    // The first writes its claim before its command starts, so the second
    // finds the action running (or, between its read and its claim, taken).
    const first = reload(paths);
    const second = reload(paths);
    const runs = (await Promise.all([runActions(first), runActions(second)])).flat();
    expect(runs.filter((run) => run.outcome === 'ok')).toHaveLength(1);
    expect(runs.every((run) => run.outcome === 'ok' || run.outcome === 'taken')).toBe(true);
    expect(readActionLog(actionsOf(paths, 'LP-5').log)).toHaveLength(1);
  });

  it('keeps an entry it cannot parse when it records the run of another entry', async () => {
    add(paths, 'LP-5', { id: 'good', when: { source: 'self', status: ['backlog'] }, prompt: 'Good.' });
    const { issue: holder } = issue(paths, 'LP-5');
    const file = path.join(holder.dir, ACTIONS_FILE);
    writeFileSync(file, readFileSync(file, 'utf8').replace('actions:\n', 'actions:\n  - id: Typo Here\n    mode: whenever\n'), 'utf8');

    await runActions(reload(paths));
    const raw = readActionFile(holder.dir)!.raw as { id: string }[];
    expect(raw.map((entry) => entry.id)).toEqual(['Typo Here', 'good']);
    expect(checkBoard(reload(paths)).some((problem) => problem.message.includes('"mode" must be'))).toBe(true);
  });

  it('removes the file when the last action goes and nothing ran', () => {
    add(paths, 'LP-5', { id: 'a', when: { status: ['done'] }, prompt: 'A.' });
    removeAction(reload(paths), 'LP-5', 'a');
    expect(readActionFile(issue(paths, 'LP-5').issue.dir)).toBeNull();
  });
});

describe('the auto pass', () => {
  let paths: BoardPaths;
  let stop: () => void = () => {};
  beforeEach(() => {
    paths = seed();
  });
  afterEach(() => stop());

  it('fires the due auto actions after a write, and leaves the manual ones', async () => {
    add(paths, 'LP-5', { id: 'commit', mode: 'auto', when: { source: 'upstream', status: ['done'] }, run: echo('auto') });
    add(paths, 'LP-5', { id: 'docs', when: { source: 'upstream', status: ['done'] }, prompt: 'Write the docs.' });
    const reported: string[] = [];
    stop = enableAutoActions({ report: (runs) => reported.push(...runs.map((run) => `${run.action}:${run.outcome}`)) });
    await settleAutoActions();

    finish(paths, 'LP-4');
    const runs = await settleAutoActions();
    expect(runs.map((run) => `${run.action}:${run.outcome}`)).toEqual(['commit:ok']);
    expect(reported).toEqual(['commit:ok']);
    expect(actionsOf(paths, 'LP-5').actions.find((held) => held.action.id === 'docs')!.state).toBe('due');
  });

  it('does not answer its own write with another pass', async () => {
    add(paths, 'LP-5', { id: 'note', mode: 'auto', when: { source: 'self', status: ['backlog'] }, prompt: 'Noted.' });
    let passes = 0;
    stop = enableAutoActions({ report: () => (passes += 1) });
    resetAction(reload(paths), 'LP-5');
    await settleAutoActions();
    await settleAutoActions();
    expect(passes).toBe(1);
  });
});

describe('the wire and the check', () => {
  it('marks the holder and the issues its trigger reads', () => {
    const paths = seed();
    add(paths, 'LP-5', { id: 'next', when: { source: 'upstream', status: ['done'] }, prompt: 'Start.' });
    const snapshot = toSnapshot(reload(paths));
    const byId = Object.fromEntries(snapshot.issues.map((entry) => [entry.id, entry]));
    expect(byId['LP-5']!.actions).toEqual([{ id: 'next', title: 'next', mode: 'manual', state: 'waiting' }]);
    expect(byId['LP-4']!.actionTriggers).toEqual([
      { issue: 'LP-5', action: 'next', title: 'next', mode: 'manual', state: 'waiting' },
    ]);
    expect(byId['LP-3']!.actions).toEqual([]);
  });

  it('warns about a trigger that names a status the board does not have', () => {
    const paths = seed();
    const { issue: holder } = issue(paths, 'LP-5');
    writeFileSync(
      path.join(holder.dir, ACTIONS_FILE),
      '---\nactions:\n  - id: a\n    when:\n      status: [shipped]\n    prompt: x\n---\n',
      'utf8',
    );
    const problems = checkBoard(reload(paths)).filter((problem) => problem.path.endsWith(ACTIONS_FILE));
    expect(problems.map((problem) => problem.level)).toEqual(['warn']);
    expect(problems[0]!.message).toMatch(/unknown status "shipped"/);
    expect(boardActions(reload(paths))).toHaveLength(1);
  });

  it('reads a run log whose output holds a heading', () => {
    const log = readActionLog(
      '## 2026-11-28T10:00:00.000Z — a — ok\n\n~~~text\n## 2026-11-28T10:00:01.000Z — b — ok\n~~~\n\n## 2026-11-28T10:00:02.000Z — a — reset\n\n- Reset.\n',
    );
    expect(log.map((entry) => entry.result)).toEqual(['ok', 'reset']);
  });
});

describe('the MCP tools', () => {
  async function connect(paths: BoardPaths): Promise<Client> {
    const server = createMcpServer(paths, { user: null });
    const client = new Client({ name: 'test', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return client;
  }

  async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
    const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { texts: result.content.map((part) => part.text), isError: result.isError === true };
  }

  it('saves an action with a command that waits for a person, and fires prompts', async () => {
    const paths = seed();
    const client = await connect(paths);

    const saved = await call(client, 'save_action', {
      issue: 'LP-5',
      id: 'commit',
      when: { source: 'upstream', status: ['done'] },
      run: echo('mcp'),
    });
    expect(saved.isError).toBe(false);
    expect(JSON.parse(saved.texts[0]!)).toMatchObject({ approved: false });

    await call(client, 'save_action', { issue: 'LP-5', id: 'docs', when: { source: 'upstream', status: ['done'] }, prompt: 'Docs.' });
    finish(paths, 'LP-4');
    const ran = await call(client, 'run_actions', {});
    const runs = (JSON.parse(ran.texts[0]!) as { runs: { action: string; outcome: string }[] }).runs;
    expect(runs.map((run) => `${run.action}:${run.outcome}`)).toEqual(['commit:approval', 'docs:delivered']);

    const listed = await call(client, 'list_actions', { issue: 'LP-5' });
    expect(JSON.parse(listed.texts[0]!).log).toHaveLength(1);
  });

  it('adds the auto actions a write fired to the reply of that write', async () => {
    const paths = seed();
    add(paths, 'LP-5', { id: 'hello', mode: 'auto', when: { source: 'upstream', status: ['done'] }, prompt: 'Say hello.' });
    const stop = enableAutoActions();
    try {
      const client = await connect(paths);
      const reply = await call(client, 'finish_task', { id: 'LP-4' });
      expect(reply.isError).toBe(false);
      expect(reply.texts.at(-1)).toMatch(/This change fired auto actions:\n- LP-5 hello \(hello\): delivered\n {2}Prompt: Say hello\./);
    } finally {
      stop();
    }
  });
});

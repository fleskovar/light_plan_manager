import { describe, expect, it } from 'vitest';
import type { ActionBadgeDto, ActionDto, ActionRunDto, BoardActionDto, IssueActionsDto, NodeDto } from '$shared';
import { firedBetween } from '$lib/board/actions.js';
import {
  ActionFormState,
  attributeRows,
  attributeTests,
  dateRows,
  dateTests,
} from '$features/actions/action-form.svelte.js';
import type { WorkingNodes } from '$lib/board/working.js';
import { applyChange } from '$lib/board/working.js';
import {
  actionMark,
  asksForFolder,
  declaredAttributes,
  firedTogether,
  holdsActions,
  runDueNotice,
  triggerMarkTitle,
} from '$features/actions/model.js';
import { WorkspaceRun } from '$features/actions/workspace-run.svelte.js';
import { ActionsEditor } from '$features/actions/actions-editor.svelte.js';
import { actionsHash, parseRoute } from '$lib/app/router.svelte.js';
import { actionsWindowName } from '$lib/app/actions-window.js';
import { config, issue, period, resource, template } from './fixtures.js';

const badge = (id: string, state: ActionBadgeDto['state'], mode: ActionBadgeDto['mode'] = 'manual'): ActionBadgeDto => ({
  id,
  title: id,
  mode,
  state,
});

describe('actionMark', () => {
  it('shows nothing for an issue with no actions', () => {
    expect(actionMark([])).toBeNull();
  });

  it('takes its tone from the state that needs attention first', () => {
    expect(actionMark([badge('a', 'done'), badge('b', 'waiting')])!.tone).toBe('waiting');
    expect(actionMark([badge('a', 'due'), badge('b', 'approval')])!.tone).toBe('approval');
    expect(actionMark([badge('a', 'approval'), badge('b', 'failed')])!.tone).toBe('failed');
  });

  it('names every action in its tooltip', () => {
    const mark = actionMark([badge('commit', 'due', 'auto'), badge('docs', 'done')])!;
    expect(mark.count).toBe(2);
    expect(mark.title).toBe('2 actions\ncommit (auto): due\ndocs (manual): done');
  });

  it('names the actions a change can fire', () => {
    expect(triggerMarkTitle([{ issue: 'LP-5', action: 'a', title: 'Commit', mode: 'auto', state: 'waiting' }])).toBe(
      'A change to this issue can fire:\nLP-5 Commit (auto): waiting',
    );
  });
});

describe('firedBetween', () => {
  const nodes = (...entries: NodeDto[]): Record<string, NodeDto> => Object.fromEntries(entries.map((node) => [node.id, node]));

  it('reports an action that reached done or failed since the last read', () => {
    const before = nodes(issue('LP-5', 'user_story', null, { actions: [badge('a', 'due'), badge('b', 'running'), badge('c', 'done')] }));
    const after = nodes(issue('LP-5', 'user_story', null, { actions: [badge('a', 'done'), badge('b', 'failed'), badge('c', 'done')] }));
    expect(firedBetween(before, after)).toEqual([
      { issue: 'LP-5', action: 'a', title: 'a', state: 'done' },
      { issue: 'LP-5', action: 'b', title: 'b', state: 'failed' },
    ]);
  });

  it('reports nothing for an issue or an action the last read did not have', () => {
    const after = nodes(issue('LP-5', 'user_story', null, { actions: [badge('a', 'done')] }));
    expect(firedBetween({}, after)).toEqual([]);
    expect(firedBetween(nodes(issue('LP-5', 'user_story', null)), after)).toEqual([]);
  });
});

describe('ActionFormState', () => {
  const action: ActionDto = {
    id: 'commit',
    title: 'Commit the story',
    mode: 'auto',
    when: { source: ['LP-4', 'LP-6'], status: ['done'], flag: [], attributes: {}, dates: {}, match: 'any' },
    trigger: '',
    runIn: 'project',
    run: 'git commit -am x',
    prompt: null,
    timeout: 60,
    fired: null,
    state: 'waiting',
    met: false,
    sources: [],
    matched: [],
    approved: true,
    problems: [],
  };

  it('round-trips an action through the form', () => {
    const form = new ActionFormState();
    form.load(action);
    expect(form.editing).toBe('commit');
    expect(form.source).toBe('issues');
    expect(form.toInput()).toEqual({
      id: 'commit',
      title: 'Commit the story',
      mode: 'auto',
      when: { source: ['LP-4', 'LP-6'], status: ['done'], flag: [], attributes: {}, dates: {}, match: 'any' },
      run: 'git commit -am x',
      prompt: null,
      timeout: 60,
    });
    expect(form.sentence).toBe('when one of LP-4, LP-6 is done');
  });

  it('names the problems that the server would refuse', () => {
    const form = new ActionFormState();
    form.load();
    expect(form.problems.join(' ')).toMatch(/no "id"/);
    form.id = 'docs';
    expect(form.problems.join(' ')).toMatch(/"run" command, a "prompt"/);
    form.prompt = 'Write the docs.';
    expect(form.problems.join(' ')).toMatch(/"status", a "flag"/);
    form.toggle('status', 'done');
    expect(form.problems).toEqual([]);
    form.toggle('status', 'done');
    expect(form.status).toEqual([]);
  });

  it('asks for an id when the source is a list of issues', () => {
    const form = new ActionFormState();
    form.load();
    Object.assign(form, { id: 'a', prompt: 'x', source: 'issues' });
    form.toggle('flag', 'help');
    expect(form.problems).toContain('Name at least one issue id.');
  });
});

describe('attribute and date rows', () => {
  it('round-trips the tests of a trigger through the rows of the form', () => {
    const tests = { priority: { in: ['high', 'critical'] }, story_points: { gte: 5, lt: 13 }, reviewer: { set: false } };
    const rows = attributeRows(tests);
    expect(rows).toEqual([
      { name: 'priority', op: 'in', value: 'high, critical' },
      { name: 'story_points', op: 'gte', value: '5' },
      { name: 'story_points', op: 'lt', value: '13' },
      { name: 'reviewer', op: 'empty', value: '' },
    ]);
    expect(attributeTests(rows)).toEqual(tests);
    const dates = { 'period.ends': { on_or_before: 'today+2', after: 'today' } };
    expect(dateTests(dateRows(dates))).toEqual(dates);
  });

  it('sends a bound that is not a number as text, so the problem is named', () => {
    const form = new ActionFormState();
    form.load();
    Object.assign(form, { id: 'a', prompt: 'x' });
    form.addAttribute('story_points');
    form.attributes[0]!.op = 'gte';
    form.attributes[0]!.value = 'five';
    expect(form.problems.join(' ')).toMatch(/must be a number/);
    form.attributes[0]!.value = '5';
    expect(form.problems).toEqual([]);
    expect(form.sentence).toBe('when every upstream issue meets: story_points is at least 5');
  });
});

describe('a copy in the working copy', () => {
  it('shows the actions of its source before the push', () => {
    const nodes: WorkingNodes = {
      'LP-5': issue('LP-5', 'user_story', null, { actions: [{ id: 'a', title: 'A', mode: 'manual', state: 'done' }] }),
    };
    applyChange(nodes, { kind: 'create', id: 'new:1', nodeKind: 'issue', patch: { type: 'user_story', title: 'Copy', actionsFrom: { from: 'LP-5' } } }, config);
    const copy = nodes['new:1'];
    expect(copy?.kind === 'issue' ? copy.actions.map((action) => action.state) : []).toEqual(['done']);
  });
});

describe('the actions window', () => {
  const definition = (id: string, extra: Partial<ActionDto> = {}): ActionDto => ({
    id,
    title: id,
    mode: 'manual',
    when: { source: 'upstream', status: ['done'], flag: [], attributes: {}, dates: {}, match: 'all' },
    trigger: 'when every upstream issue is done',
    runIn: 'project',
    run: null,
    prompt: `Prompt of ${id}`,
    timeout: 300,
    fired: null,
    state: 'waiting',
    met: false,
    sources: [],
    matched: [],
    approved: true,
    problems: [],
    ...extra,
  });
  const file = (actions: ActionDto[], log: IssueActionsDto['log'] = []): IssueActionsDto => ({
    issue: 'LP-5',
    actions,
    log,
    problems: [],
  });

  it('has an address that parseRoute reads back, and a window name of its own', () => {
    expect(parseRoute(actionsHash('LP-3', 'road map'))).toEqual({ name: 'actions', nodeId: 'LP-3', viewId: 'road map' });
    expect(actionsWindowName('LP-3')).toBe('actions-LP-3');
  });

  it('accepts every issue type and every template that is not a folder', () => {
    for (const type of ['program', 'epic', 'feature', 'user_story', 'bug', 'sub_task']) {
      expect(holdsActions(issue('LP-1', type, null))).toBe(true);
    }
    expect(holdsActions(template('TPL-1', 'feature', null))).toBe(true);
    expect(holdsActions(template('TF-1', 'folder', null))).toBe(false);
    expect(holdsActions(period('SP-1', '2026-11-01', '2026-11-14'))).toBe(false);
    expect(holdsActions(resource('RS-1', 'person'))).toBe(false);
  });

  it('lists each attribute that an issue type declares once, with its type', () => {
    expect(declaredAttributes(config)).toEqual(
      expect.arrayContaining([
        { name: 'story_points', type: 'int' },
        { name: 'priority', type: 'enum' },
        { name: 'severity', type: 'enum' },
      ]),
    );
    expect(declaredAttributes(config).filter((entry) => entry.name === 'story_points')).toHaveLength(1);
  });

  it('opens the form for a new action when the issue holds none', () => {
    const editor = new ActionsEditor();
    editor.receive(file([]));
    expect(editor.creating).toBe(true);
    expect(editor.form.editing).toBeNull();
  });

  it('selects the first action, and switches the form to another one', () => {
    const editor = new ActionsEditor();
    editor.receive(file([definition('commit'), definition('docs')]));
    expect(editor.selected).toBe('commit');
    expect(editor.form.editing).toBe('commit');
    editor.select('docs');
    expect(editor.form.prompt).toBe('Prompt of docs');
  });

  it('reports unsaved changes in the form, and discards them', () => {
    const editor = new ActionsEditor();
    editor.receive(file([definition('commit')]));
    expect(editor.form.dirty).toBe(false);
    editor.form.prompt = 'Something else';
    expect(editor.form.dirty).toBe(true);
    editor.discard();
    expect(editor.form.prompt).toBe('Prompt of commit');
    expect(editor.form.dirty).toBe(false);
  });

  it('keeps unsaved changes when a new read arrives, unless a save asks for the new definition', () => {
    const editor = new ActionsEditor();
    editor.receive(file([definition('commit')]));
    editor.form.prompt = 'Typed';
    editor.receive(file([definition('commit', { state: 'due' })]));
    expect(editor.form.prompt).toBe('Typed');
    editor.saved('commit', file([definition('commit', { prompt: 'Typed' })]));
    expect(editor.form.prompt).toBe('Typed');
    expect(editor.form.dirty).toBe(false);
  });

  it('selects a new action after its save, and the first one left after a removal', () => {
    const editor = new ActionsEditor();
    editor.receive(file([definition('commit')]));
    editor.startNew();
    expect(editor.selected).toBeNull();
    editor.saved('docs', file([definition('commit'), definition('docs')]));
    expect(editor.creating).toBe(false);
    expect(editor.selected).toBe('docs');
    editor.removed(file([definition('commit')]));
    expect(editor.selected).toBe('commit');
  });

  it('shows the run log of the selected action only, newest first', () => {
    const editor = new ActionsEditor();
    const entry = (at: string, action: string) => ({ at, action, result: 'ok', text: '' });
    editor.receive(
      file(
        [definition('commit'), definition('docs')],
        [entry('2026-11-01T10:00:00Z', 'commit'), entry('2026-11-02T10:00:00Z', 'docs'), entry('2026-11-03T10:00:00Z', 'commit')],
      ),
    );
    expect(editor.log.map((line) => line.at)).toEqual(['2026-11-03T10:00:00Z', '2026-11-01T10:00:00Z']);
    editor.startNew();
    expect(editor.log).toEqual([]);
  });
});

describe('an action that runs in the workspace', () => {
  const action = (id: string, extra: Partial<BoardActionDto> = {}): BoardActionDto => ({
    id,
    title: id,
    mode: 'manual',
    when: { source: 'self', status: ['done'], flag: [], attributes: {}, dates: {}, match: 'all' },
    trigger: 'when this issue is done',
    runIn: 'project',
    run: 'make report',
    prompt: null,
    timeout: 300,
    fired: null,
    state: 'due',
    met: true,
    sources: [],
    matched: [],
    approved: true,
    problems: [],
    issue: 'LP-5',
    issueTitle: 'Story',
    ...extra,
  });
  const run = (outcome: ActionRunDto['outcome']): ActionRunDto => ({
    issue: 'LP-5',
    issueTitle: 'Story',
    action: 'a',
    title: 'a',
    mode: 'manual',
    outcome,
    sources: [],
    prompt: null,
    folder: null,
    exitCode: null,
    output: '',
    error: null,
  });

  it('asks for the folder first, and "Run due actions" leaves it out', () => {
    const here = action('here', { runIn: 'workspace' });
    expect(asksForFolder(here)).toBe(true);
    expect(asksForFolder(action('there'))).toBe(false);
    expect(firedTogether([here, action('there'), action('later', { state: 'waiting' })]).map((entry) => entry.id)).toEqual(['there']);
  });

  it('fires only after the person accepts the folder', async () => {
    const ran: string[] = [];
    let issue = 'LP-5';
    const asking = new WorkspaceRun({
      issue: () => issue,
      folder: async () => ({ folder: '/work/shop', branch: 'main' }),
      run: async (target, force) => void ran.push(`${target.id} ${force}`),
      onerror: (error) => {
        throw error;
      },
    });

    await asking.start(action('there'), false);
    expect(ran).toEqual(['there false']);
    expect(asking.asked).toBeNull();

    const here = action('here', { runIn: 'workspace' });
    await asking.start(here, true);
    expect(asking.asked).toMatchObject({ issue: 'LP-5', workspace: { folder: '/work/shop', branch: 'main' } });
    asking.cancel();
    await asking.confirm();
    expect(ran).toEqual(['there false']);

    await asking.start(here, true);
    await asking.confirm();
    expect(ran).toEqual(['there false', 'here true']);
    expect(asking.asked).toBeNull();

    // The person selects a different issue before the server answers.
    const late = asking.start(here, false);
    issue = 'LP-6';
    await late;
    expect(asking.asked).toBeNull();
  });

  it('is not counted as fired in the notice', () => {
    expect(runDueNotice([])).toBe('No action was due');
    expect(runDueNotice([run('ok'), run('approval')])).toBe('Fired 1 action');
    expect(runDueNotice([run('needs_issue')])).toBe('Fired no action. 1 must run from its issue');
    expect(runDueNotice([run('ok'), run('needs_issue'), run('needs_issue')])).toBe('Fired 1 action. 2 must run from their issue');
  });

  it('keeps its folder in the form, and the form names an auto mode as a problem', () => {
    const form = new ActionFormState();
    form.load(action('here', { runIn: 'workspace' }));
    expect(form.toInput().run_in).toBe('workspace');
    expect(form.problems).toEqual([]);
    form.mode = 'auto';
    expect(form.problems.join()).toMatch(/needs "mode: manual"/);
    form.mode = 'manual';
    form.run = '';
    form.prompt = 'Write it.';
    expect(form.toInput().run_in).toBeUndefined();
    expect(form.problems).toEqual([]);
  });
});

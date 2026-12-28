import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { BoardPaths, CompletionOptions } from '../src/core/index.js';
import {
  approveConditions,
  attemptCompletion,
  beginConditions,
  buildInstructions,
  checkConditions,
  claimIssue,
  defaultWorkspace,
  findIssue,
  formatConditionReport,
  listComments,
  parseConfigText,
  readConditionFile,
  readIssueConditions,
  removeCondition,
  saveCondition,
  startWork,
  writeContextTemplate,
} from '../src/core/index.js';
import type { ConditionOutcomeDto } from '../src/shared/index.js';
import { describeCondition, parseCondition } from '../src/shared/index.js';
import { cleanupBoards, reload } from './helpers.js';
import {
  COUNT,
  addCondition,
  commitAll,
  conditionsPath,
  exits,
  git,
  issueOf,
  prints,
  put,
  seedProject,
  statusOf,
} from './support/conditions.js';

afterAll(cleanupBoards);

let paths: BoardPaths;
beforeEach(() => {
  paths = seedProject();
});

const start = (id = 'LP-4') => {
  const { board, issue } = issueOf(paths, id);
  return startWork(board, issue, { assignee: 'RS-1' });
};
const done = (id = 'LP-4', options: CompletionOptions = {}) => {
  const { board, issue } = issueOf(paths, id);
  return attemptCompletion(board, issue, options);
};
const outcomes = async (id = 'LP-4'): Promise<Record<string, ConditionOutcomeDto>> => {
  const { board, issue } = issueOf(paths, id);
  const report = await checkConditions(board, issue);
  return Object.fromEntries(report.conditions.map((outcome) => [outcome.id, outcome]));
};

/** Every file of the board with its text, to prove that nothing was written. */
function boardFiles(): Record<string, string> {
  const found: Record<string, string> = {};
  for (const entry of readdirSync(paths.lpmDir, { recursive: true, encoding: 'utf8' })) {
    const file = path.join(paths.lpmDir, entry);
    if (statSync(file).isFile()) found[entry] = readFileSync(file, 'utf8');
  }
  return found;
}

describe('parseCondition', () => {
  it('reads each kind and describes it in one sentence', () => {
    const describeOne = (raw: unknown) => {
      const { condition, problems } = parseCondition(raw);
      expect(problems).toEqual([]);
      return describeCondition(condition!);
    };
    expect(describeOne({ id: 'a', kind: 'files', changed: 'docs/**' })).toBe('at least 1 file in `docs/**` changes');
    expect(describeOne({ id: 'a', kind: 'files', unchanged: ['x', 'y'] })).toBe('no file in `x`, `y` changes');
    expect(describeOne({ id: 'a', kind: 'command', run: 'npm test' })).toBe('`npm test` ends with exit code 0');
    expect(describeOne({ id: 'a', kind: 'measure', run: 'n', increases_by: 3 })).toMatch(/increases by at least 3/);
  });

  it('reports a typo, because a lost limit would pass without a message', () => {
    const problems = parseCondition({ id: 'a', kind: 'measure', run: 'n', increase_by: 3 }).problems.join(' ');
    expect(problems).toMatch(/"increase_by" is not a key/);
    expect(problems).toMatch(/must have "increases_by", "at_least" or "at_most"/);
  });

  it('merges a definition, and refuses to replace its command', () => {
    const definitions = { count: { kind: 'measure', run: 'n', timeout: 60, at_least: 1 } };
    const { condition, problems } = parseCondition({ use: 'count', at_least: 5 }, definitions);
    expect(problems).toEqual([]);
    expect(condition).toMatchObject({ id: 'count', use: 'count', run: 'n', timeout: 60, atLeast: 5 });
    expect(parseCondition({ use: 'count', run: 'true' }, definitions).problems.join(' ')).toMatch(/"run" cannot be set/);
    expect(parseCondition({ use: 'nothing' }, definitions).problems.join(' ')).toMatch(/does not define/);
  });

  it('validates the definitions of config.yml', () => {
    const text = readFileSync(paths.configPath, 'utf8');
    const valid = `${text}\nconditions:\n  test-count:\n    kind: measure\n    run: n\n`;
    const { config, errors } = parseConfigText(valid);
    expect(errors).toEqual([]);
    expect(config!.conditions!['test-count']).toMatchObject({ run: 'n' });
    expect(parseConfigText(valid.replace('run: n', 'runs: n')).errors.join(' ')).toMatch(/runs/);
  });
});

describe('writing conditions', () => {
  it('keeps an entry with a mistake when another one is saved', () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: 'x' });
    const file = conditionsPath(paths, 'LP-4');
    writeFileSync(file, readFileSync(file, 'utf8').replace('conditions:\n', 'conditions:\n  - id: broken\n    kind: fils\n'));
    addCondition(paths, 'LP-4', { id: 'b', kind: 'command', run: 'y' });
    expect(readConditionFile(path.dirname(file))!.raw).toHaveLength(3);
    const { board, issue } = issueOf(paths, 'LP-4');
    expect(readIssueConditions(board, issue)!.conditions[0]!.problems.join(' ')).toMatch(/"kind" must be one of/);
  });

  it('refuses a duplicate, an unknown id and a closed issue', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(0) });
    expect(() => addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: 'y' })).toThrow(/already has/);
    expect(() => removeCondition(reload(paths), 'LP-4', 'b')).toThrow(/no condition "b"/);
    expect((await done()).complete).toBe(true);
    expect(() => addCondition(paths, 'LP-4', { id: 'b', kind: 'command', run: 'y' })).toThrow(/already "done"/);
  });

  it('removes the file with the last condition', () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: 'x' });
    const file = conditionsPath(paths, 'LP-4');
    removeCondition(reload(paths), 'LP-4', 'a');
    expect(existsSync(file)).toBe(false);
  });

  it('refuses a change after the start for a caller that asks for it', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(0) });
    await start();
    const change = () =>
      saveCondition(reload(paths), 'LP-4', { id: 'b', kind: 'command', run: 'x' }, { as: 'create', beforeStart: true });
    expect(change).toThrow(/has started/);
    expect(() => removeCondition(reload(paths), 'LP-4', 'a', { beforeStart: true })).toThrow(/has started/);
  });

  it('refuses a parent on a board without review statuses', () => {
    paths = seedProject({ gates: false });
    expect(() => addCondition(paths, 'LP-3', { id: 'a', kind: 'command', run: 'x' })).toThrow(/no review statuses/);
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: 'x' });
  });
});

describe('the start', () => {
  it('refuses before the claim when nobody approved the command', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(0) }, false);
    const before = boardFiles();
    await expect(start()).rejects.toThrow(/Nobody on this computer approved/);
    expect(boardFiles()).toEqual(before);

    expect(approveConditions(reload(paths), 'LP-4').map((entry) => entry.condition)).toEqual(['a']);
    expect((await start()).baselines).toEqual(['LP-4']);
    expect(statusOf(paths, 'LP-4')).toBe('in_progress');
  });

  it('keeps the baseline at a handover, and replaces it on request', async () => {
    addCondition(paths, 'LP-4', { id: 'count', kind: 'measure', run: COUNT, increases_by: 3 });
    await start();
    put(paths, 'count.txt', '143\n');
    expect((await start()).baselines).toEqual([]);
    const { board, issue } = issueOf(paths, 'LP-4');
    expect(readIssueConditions(board, issue)!.baseline!.numbers).toEqual({ count: 141 });
    await expect(beginConditions(board, issue)).rejects.toThrow(/already has a baseline/);
    expect((await beginConditions(board, issue, { replace: true })).numbers).toEqual({ count: 143 });
  });

  it('takes the baseline of the parents with the first claim inside them', async () => {
    addCondition(paths, 'LP-3', { id: 'docs', kind: 'files', changed: ['docs/**'] });
    expect((await start('LP-4')).baselines).toEqual(['LP-3']);
    put(paths, 'docs/guide.md', 'new\n');
    expect((await start('LP-5')).baselines).toEqual([]);
    expect((await outcomes('LP-3')).docs!.result).toBe('passed');
  });

  it('keeps the claim when the start cannot be measured, and says so', async () => {
    addCondition(paths, 'LP-4', { id: 'count', kind: 'measure', run: prints('many'), increases_by: 1 });
    const result = await start();
    expect(result.baselines).toEqual([]);
    expect(result.problems.join(' ')).toMatch(/did not print one number/);
    expect(statusOf(paths, 'LP-4')).toBe('in_progress');
    expect((await outcomes()).count).toMatchObject({ result: 'error' });
  });

  it('gives an error and no pass when no claim made a baseline', async () => {
    addCondition(paths, 'LP-4', { id: 'docs', kind: 'files', unchanged: ['docs/**'] });
    const { board, issue } = issueOf(paths, 'LP-4');
    claimIssue(board, issue, { assignee: 'RS-1' });
    expect((await outcomes()).docs).toMatchObject({ result: 'error' });
  });
});

describe('files', () => {
  beforeEach(() => {
    addCondition(paths, 'LP-4', { id: 'src', kind: 'files', changed: ['src/**'] });
    addCondition(paths, 'LP-4', { id: 'docs', kind: 'files', unchanged: ['docs/**'] });
  });
  const results = async () => {
    const found = await outcomes();
    return [found.src!.result, found.docs!.result];
  };

  it('counts committed, uncommitted, new and renamed files', async () => {
    await start();
    expect(await results()).toEqual(['failed', 'passed']);

    put(paths, 'src/a.ts', 'changed\n');
    expect(await results()).toEqual(['passed', 'passed']);
    commitAll(paths.root);
    expect(await results()).toEqual(['passed', 'passed']);
    put(paths, 'src/a.ts', 'a\n');
    expect(await results()).toEqual(['failed', 'passed']);

    put(paths, 'src/new file ü.ts', 'new\n');
    expect(await results()).toEqual(['passed', 'passed']);
    rmSync(path.join(paths.root, 'src/new file ü.ts'));
    renameSync(path.join(paths.root, 'src/b.ts'), path.join(paths.root, 'src/c.ts'));
    expect(await results()).toEqual(['passed', 'passed']);
  });

  it('counts a deleted file for `unchanged` only', async () => {
    await start();
    rmSync(path.join(paths.root, 'src/a.ts'));
    rmSync(path.join(paths.root, 'docs/guide.md'));
    expect(await results()).toEqual(['failed', 'failed']);
  });

  it('ignores a change that was there at the start, until the file changes again', async () => {
    put(paths, 'src/a.ts', 'work of another task\n');
    put(paths, 'docs/guide.md', 'work of another task\n');
    await start();
    expect(await results()).toEqual(['failed', 'passed']);
    // A commit of the old change is not new work either.
    commitAll(paths.root);
    expect(await results()).toEqual(['failed', 'passed']);
    put(paths, 'src/a.ts', 'my work\n');
    put(paths, 'docs/guide.md', 'my work\n');
    expect(await results()).toEqual(['passed', 'failed']);
  });

  it('never counts a file of the board', async () => {
    addCondition(paths, 'LP-4', { id: 'any', kind: 'files', unchanged: ['**'] });
    await start();
    expect((await outcomes()).any!.result).toBe('passed');
  });

  it('respects at_least, and names the files', async () => {
    addCondition(paths, 'LP-4', { id: 'two', kind: 'files', changed: ['src/*.ts'], at_least: 2 });
    await start();
    put(paths, 'src/a.ts', '1\n');
    expect((await outcomes()).two).toMatchObject({ result: 'failed', reason: '1 changed (src/a.ts), 2 needed in src/*.ts' });
    put(paths, 'src/b.ts', '1\n');
    expect((await outcomes()).two).toMatchObject({ result: 'passed', reason: 'src/a.ts, src/b.ts' });
  });

  it('gives an error without a git repository', async () => {
    rmSync(path.join(paths.root, '.git'), { recursive: true });
    await start();
    expect((await outcomes()).src).toMatchObject({ result: 'error' });
  });
});

describe('command and measure', () => {
  it('needs the increase, and reads only stdout', async () => {
    addCondition(paths, 'LP-4', { id: 'count', kind: 'measure', run: COUNT, increases_by: 3 });
    await start();
    put(paths, 'count.txt', '143\n');
    expect((await outcomes()).count).toMatchObject({ result: 'failed', reason: '141 at the start, 143 now, 144 needed' });
    put(paths, 'count.txt', '144\n');
    expect((await outcomes()).count!.result).toBe('passed');
    put(paths, 'count.txt', 'none\n');
    expect((await outcomes()).count).toMatchObject({ result: 'error', reason: 'the command did not print one number' });
  });

  it('compares with fixed limits', async () => {
    addCondition(paths, 'LP-4', { id: 'low', kind: 'measure', run: COUNT, at_most: 140 });
    addCondition(paths, 'LP-4', { id: 'high', kind: 'measure', run: COUNT, at_least: 141 });
    const found = await outcomes();
    expect([found.low!.result, found.high!.result]).toEqual(['failed', 'passed']);
  });

  it('reports the output of a failed command, and stops one that takes too long', async () => {
    addCondition(paths, 'LP-4', { id: 'fails', kind: 'command', run: exits(3) });
    addCondition(paths, 'LP-4', { id: 'slow', kind: 'command', run: 'node -e "setTimeout(()=>{},20000)"', timeout: 1 });
    const found = await outcomes();
    expect(found.fails).toMatchObject({ result: 'failed', reason: 'exit code 3' });
    expect(found.fails!.output).toContain('output of the check');
    expect(found.slow!.result).toBe('error');
  });

  it('never runs a command that nobody approved', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: `node -e "require('fs').writeFileSync('ran','')"` }, false);
    expect((await outcomes()).a!.result).toBe('approval');
    expect(existsSync(path.join(paths.root, 'ran'))).toBe(false);
  });
});

describe('attemptCompletion', () => {
  it('changes no file of the board when it refuses', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(1) });
    await start();
    const before = boardFiles();
    const result = await done('LP-4', { note: { body: 'All done.' } });
    expect(result).toMatchObject({ complete: false, move: null });
    expect(boardFiles()).toEqual(before);
    expect(formatConditionReport(result.report)).toMatch(/LP-4 is not complete. 0 of 1 conditions passed/);
  });

  it('writes the record and the comment when it closes', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(0) });
    await start();
    expect((await done('LP-4', { note: { body: 'All done.' }, by: 'Ada' })).complete).toBe(true);
    expect(statusOf(paths, 'LP-4')).toBe('done');
    const { board, issue } = issueOf(paths, 'LP-4');
    expect(readConditionFile(issue.dir)!.record).toMatchObject({ by: 'Ada', result: 'passed' });
    expect(listComments(board, 'LP-4').map((comment) => comment.body)).toEqual(['All done.']);
  });

  it('closes with an override and a comment, and keeps both', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(1) });
    addCondition(paths, 'LP-4', { id: 'b', kind: 'command', run: exits(2) });
    await expect(done('LP-4', { override: ['a'] })).rejects.toThrow(/needs a comment/);
    await expect(done('LP-4', { override: ['x'], comment: 'why' })).rejects.toThrow(/no condition "x"/);
    expect((await done('LP-4', { override: ['a'], comment: 'why' })).complete).toBe(false);
    expect((await done('LP-4', { override: ['a', 'b'], comment: 'Moved to LP-5' })).complete).toBe(true);
    const { issue } = issueOf(paths, 'LP-4');
    expect(readConditionFile(issue.dir)!.record).toMatchObject({ result: 'overridden', comment: 'Moved to LP-5' });
    expect(issue.body).toMatch(/conditions overridden: a, b/);
  });

  it('refuses when the conditions change during the check', async () => {
    const file = JSON.stringify(conditionsPath(paths, 'LP-4')).replaceAll('"', "'");
    addCondition(paths, 'LP-4', {
      id: 'a',
      kind: 'command',
      run: `node -e "const fs=require('fs');fs.writeFileSync(${file},fs.readFileSync(${file},'utf8').replace('timeout: 60','timeout: 61'))"`,
      timeout: 60,
    });
    await expect(done()).rejects.toThrow(/changed during the check/);
    expect(statusOf(paths, 'LP-4')).not.toBe('done');
  });
});

describe('defaultWorkspace', () => {
  it('is the worktree that the command runs in', () => {
    const other = path.join(paths.root, 'trees', 'one');
    git(paths.root, 'worktree', 'add', '-q', other);
    expect(path.basename(defaultWorkspace(paths, other))).toBe('one');
    expect(defaultWorkspace(paths, paths.root)).toBe(paths.root);
    expect(defaultWorkspace({ ...paths, linkedFrom: other }, paths.root)).toBe(other);
    expect(findIssue(reload(paths), 'LP-4')).toBeTruthy();
  });
});

describe('the brief', () => {
  const HEADING = '## What must pass before LP-4 closes';
  const brief = (): string => {
    const { board, issue } = issueOf(paths, 'LP-4');
    return buildInstructions(board, issue).text;
  };

  it('lists the conditions, and says which command waits for an approval', () => {
    addCondition(paths, 'LP-4', { id: 'docs', kind: 'files', changed: ['docs/**'] });
    addCondition(paths, 'LP-4', { id: 'tests', kind: 'command', run: exits(0) }, false);
    const text = brief();
    expect(text).toContain(HEADING);
    expect(text).toMatch(/- \*\*docs\*\*: (?!.*approve)/);
    expect(text).toMatch(/- \*\*tests\*\*: .*A person must approve this command first\./);
  });

  it('says nothing about them when the issue has none', () => {
    expect(brief()).not.toContain('What must pass before');
  });

  it('leaves the section to a layout that prints the conditions itself', () => {
    addCondition(paths, 'LP-4', { id: 'docs', kind: 'files', changed: ['docs/**'] });
    writeContextTemplate(paths, 'user_story', 'Under these conditions: <%= issue.id %>');
    expect(brief()).toContain(HEADING);
    writeContextTemplate(paths, 'user_story', 'Must pass: <%= conditions.map((c) => c.id).join() %>', true);
    expect(brief()).toContain('Must pass: docs');
    expect(brief()).not.toContain(HEADING);
  });
});

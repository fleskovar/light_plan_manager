import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { BoardConfig, BoardPaths } from '../src/core/index.js';
import {
  BOARD_MIGRATIONS,
  applyBoardUpdate,
  boardTemplateText,
  createIssue,
  createResource,
  detectBoardTemplate,
  moveIssue,
  findIssue,
  parseConfigText,
  planBoardUpdate,
  starterHash,
} from '../src/core/index.js';
import { STARTER_HISTORY } from '../src/core/instructions/starter-history.js';
import { draftRemoteStatus } from '../src/remote/board-update.js';
import { openRemote } from '../src/remote/remotes.js';
import { cleanupBoards, makeBoard, reload } from './helpers.js';

afterAll(cleanupBoards);

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'board-update');

/** A board created from the built-in template `name` of light-plan 0.1.11. */
function oldBoard(name: 'scrum' | 'kanban' | 'blank'): BoardPaths {
  return makeBoard(path.join(FIXTURES, `${name}-0.1.11.yml`), 'LP', { gates: true });
}

function configOf(paths: BoardPaths): BoardConfig {
  const parsed = parseConfigText(readFileSync(paths.configPath, 'utf8'));
  expect(parsed.errors).toEqual([]);
  return { ...parsed.config!, board_template: null };
}

/** Every file under `.lpm/templates`, as `<folder>/<file>` and its text. */
function startersOf(paths: BoardPaths): Record<string, string> {
  const files: Record<string, string> = {};
  for (const folder of readdirSync(paths.templatesDir)) {
    for (const file of readdirSync(path.join(paths.templatesDir, folder))) {
      files[`${folder}/${file}`] = readFileSync(path.join(paths.templatesDir, folder, file), 'utf8');
    }
  }
  return files;
}

describe('lpm board update on a board from the 0.1.11 templates', () => {
  for (const name of ['scrum', 'kanban'] as const) {
    it(`gives a ${name} board the config and the starters of the current template`, () => {
      const paths = oldBoard(name);
      const plan = planBoardUpdate(paths);
      expect(plan.template).toBe(name);
      expect(plan.source).toBe('detected');
      expect(plan.skipped).toEqual([]);
      expect(plan.changes).toBe(true);

      applyBoardUpdate(paths, plan);

      const current = makeBoard(name, 'LP', { gates: true });
      expect(configOf(paths)).toEqual(configOf(current));
      expect(startersOf(paths)).toEqual(startersOf(current));
      expect(parseConfigText(readFileSync(paths.configPath, 'utf8')).config!.board_template).toEqual({
        name,
        version: plan.installed,
      });
    });

    it(`changes nothing when it runs a second time on a ${name} board`, () => {
      const paths = oldBoard(name);
      applyBoardUpdate(paths, planBoardUpdate(paths));
      const again = planBoardUpdate(paths);
      expect(again.source).toBe('recorded');
      expect(again.changes).toBe(false);
      expect(again.record).toBe(false);
      expect(again.config).toEqual([]);
    });
  }

  it('has nothing to change on a blank board', () => {
    const plan = planBoardUpdate(oldBoard('blank'));
    expect(plan.template).toBe('blank');
    expect(plan.changes).toBe(false);
    expect(plan.record).toBe(true);
  });

  it('changes only the lines of the changes, and keeps every comment', () => {
    const paths = oldBoard('scrum');
    const before = readFileSync(paths.configPath, 'utf8');
    applyBoardUpdate(paths, planBoardUpdate(paths));
    const after = readFileSync(paths.configPath, 'utf8').split('\n');
    const removed = before.split('\n').filter((line) => !after.includes(line));
    // The one changed line: the hierarchy level that gains consultation.
    expect(removed).toEqual(['  - [user_story, bug, test, review, research]']);
  });

  it('has nothing to change on a board from the current template', () => {
    const plan = planBoardUpdate(makeBoard('scrum', 'LP', { gates: true }));
    expect(plan.source).toBe('recorded');
    expect(plan.changes).toBe(false);
    expect(plan.record).toBe(false);
  });
});

describe('the template of a board', () => {
  it('is recorded by lpm init for a built-in template, and left out of a saved template', () => {
    const paths = makeBoard('kanban', 'LP', { gates: true });
    const text = readFileSync(paths.configPath, 'utf8');
    expect(parseConfigText(text).config!.board_template?.name).toBe('kanban');
    expect(boardTemplateText(text)).not.toContain('board_template');
  });

  it('is detected from the issue types when the board records none', () => {
    expect(detectBoardTemplate(configOf(oldBoard('scrum')))).toBe('scrum');
    expect(detectBoardTemplate(configOf(oldBoard('kanban')))).toBe('kanban');
    expect(detectBoardTemplate(configOf(oldBoard('blank')))).toBe('blank');
  });

  it('is unknown for a board whose issue types match no template, and --template names one', () => {
    const paths = oldBoard('blank');
    const text = readFileSync(paths.configPath, 'utf8').replace(/^(\s+)task:/m, '$1chore:').replace(/- task\b/, '- chore');
    writeFileSync(paths.configPath, text);
    const plan = planBoardUpdate(paths);
    expect(plan.template).toBeNull();
    expect(plan.templateNote).toContain('match no built-in template');
    expect(planBoardUpdate(paths, { template: 'kanban' }).source).toBe('option');
    expect(() => planBoardUpdate(paths, { template: 'nope' })).toThrow('not a built-in template');
  });
});

describe('a change that the board cannot take', () => {
  it('is skipped whole, with the reason, while the other changes apply', () => {
    const paths = oldBoard('scrum');
    // Without in_progress, the gate has no status to put to_review after.
    const text = readFileSync(paths.configPath, 'utf8').replace(/in_progress/g, 'doing');
    writeFileSync(paths.configPath, text);
    const plan = planBoardUpdate(paths);
    expect(plan.config.map((change) => change.id)).toEqual(['consultation-type']);
    expect(plan.skipped).toEqual([
      expect.objectContaining({ id: 'review-gate', reason: 'The board has no status in_progress to put to_review after.' }),
    ]);
    applyBoardUpdate(paths, plan);
    const config = configOf(paths);
    expect(config.statuses.some((status) => status.review)).toBe(false);
    expect(config.issue_types.feature!.rollup).toBeUndefined();
    expect(config.issue_types.consultation).toBeDefined();
  });

  it('leaves a gate that a person set up alone', () => {
    const paths = oldBoard('scrum');
    const text = readFileSync(paths.configPath, 'utf8').replace(
      /(  - id: in_review\n    label: In Review\n    active: true\n)/,
      '$1    review: true\n',
    );
    writeFileSync(paths.configPath, text);
    expect(planBoardUpdate(paths).config.map((change) => change.id)).toEqual(['consultation-type']);
  });
});

describe('the starter layouts', () => {
  it('replaces a shipped starter that nobody edited, and keeps an edited one', () => {
    const paths = oldBoard('scrum');
    const feature = path.join(paths.templatesDir, 'context', 'feature.md');
    const story = path.join(paths.templatesDir, 'context', 'user_story.md');
    writeFileSync(feature, readFileSync(path.join(FIXTURES, 'context-feature-0.1.0.md'), 'utf8'));
    writeFileSync(story, `${readFileSync(story, 'utf8')}\nOur own line.\n`);

    const plan = planBoardUpdate(paths);
    expect(plan.starters).toContainEqual({ file: 'context/feature', action: 'replace' });
    expect(plan.starters).toContainEqual({ file: 'review/default', action: 'add' });
    expect(plan.kept).toEqual(['context/user_story']);

    applyBoardUpdate(paths, plan);
    expect(readFileSync(feature, 'utf8')).toBe(readFileSync(path.join(ROOT, 'templates', 'context', 'feature.md'), 'utf8'));
    expect(readFileSync(story, 'utf8')).toContain('Our own line.');
  });

  it('has a hash in STARTER_HISTORY for every starter that the package ships', () => {
    // When this fails, run `node scripts/starter-history.mjs` and commit the result.
    for (const folder of ['context', 'review']) {
      for (const file of readdirSync(path.join(ROOT, 'templates', folder))) {
        const text = readFileSync(path.join(ROOT, 'templates', folder, file), 'utf8');
        expect(STARTER_HISTORY[`${folder}/${file.replace(/\.md$/, '')}`], `${folder}/${file}`).toContain(starterHash(text));
      }
    }
  });
});

describe('remotes', () => {
  const JIRA = `
remotes:
  jira:
    provider: jira
    on_delete: unlink
    conflict: manual
    connection:
      site: https://acme.atlassian.net
      project: PAY
    mapping:
      types:
        user_story: Story
      statuses:
        backlog: To Do
        ready: To Do
        in_progress: In Progress
        in_review: In Progress
        done: { remote: Done, closed: true }
      periods:
        container: sprint
`;

  it('drafts the new status in each remote, so the remote still opens', () => {
    const paths = oldBoard('scrum');
    appendFileSync(paths.configPath, JIRA);
    const plan = planBoardUpdate(paths, { draftStatus: draftRemoteStatus });
    expect(plan.remotes).toEqual([
      { remote: 'jira', key: 'remotes', status: 'to_review', value: { remote: 'To Do', closed: false } },
    ]);
    expect(plan.gaps).toEqual([]);
    applyBoardUpdate(paths, plan, { draftStatus: draftRemoteStatus });
    expect(() => openRemote(reload(paths).config, 'jira')).not.toThrow();
  });

  it('lists the new status as a gap when nothing drafts it', () => {
    const paths = oldBoard('scrum');
    appendFileSync(paths.configPath, JIRA);
    const plan = planBoardUpdate(paths);
    expect(plan.remotes).toEqual([]);
    expect(plan.gaps).toEqual(['jira: to_review']);
  });
});

describe('the plan', () => {
  it('lists the parents that lpm check --fix moves after the update, and moves none', () => {
    const paths = oldBoard('scrum');
    createResource(reload(paths), { type: 'person', title: 'Sam' });
    createIssue(reload(paths), { type: 'program', title: 'Payments' });
    createIssue(reload(paths), { type: 'epic', title: 'Checkout', parentId: 'LP-1' });
    createIssue(reload(paths), { type: 'feature', title: 'Guest flow', parentId: 'LP-2', assignee: 'RS-1' });
    createIssue(reload(paths), { type: 'user_story', title: 'Guest checkout', parentId: 'LP-3', status: 'done' });
    // The old roll-up closed the feature. A person opens it again by hand.
    moveIssue(reload(paths), findIssue(reload(paths), 'LP-3')!, { status: 'in_progress' });

    const plan = planBoardUpdate(paths);
    expect(plan.rollups).toContainEqual({ id: 'LP-3', title: 'Guest flow', from: 'in_progress', to: 'to_review', assignee: 'RS-1' });
    applyBoardUpdate(paths, plan);
    expect(findIssue(reload(paths), 'LP-3')!.status).toBe('in_progress');
  });

  it('writes nothing when the board changed after the plan', () => {
    const paths = oldBoard('scrum');
    const plan = planBoardUpdate(paths);
    appendFileSync(paths.configPath, '\nexperimental: true\n');
    const before = readFileSync(paths.configPath, 'utf8');
    expect(() => applyBoardUpdate(paths, plan)).toThrow('The board changed after the update was planned');
    expect(readFileSync(paths.configPath, 'utf8')).toBe(before);
  });
});

describe('the release notes', () => {
  it('have a heading in CHANGELOG.md for the version of every migration', () => {
    const changelog = readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
    for (const migration of BOARD_MIGRATIONS) {
      expect(changelog, migration.id).toMatch(new RegExp(`^## ${migration.since.replace(/\./g, '\\.')}$`, 'm'));
    }
  });

  it('ship in the package', () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { files: string[] };
    expect(pkg.files).toContain('CHANGELOG.md');
  });
});

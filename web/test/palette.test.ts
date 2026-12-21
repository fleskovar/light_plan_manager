import { describe, expect, it, vi } from 'vitest';
import type { BoardSnapshot, IssueDto } from '$shared';
import { emptyView } from '$shared';
import type { SearchHit } from '$features/canvas/search.js';
import type { MenuBarContext } from '$features/commandbar/menus.js';
import { flatten, paletteCommands, type Command } from '$features/palette/commands.js';
import { COMMAND_LIMIT, paletteResults, parseQuery } from '$features/palette/results.js';
import { Shell } from '$lib/app/shell.svelte.js';
import { Tabs, type TabsHost } from '$lib/app/tabs.svelte.js';
import { buildIndex } from '$lib/board/index.js';
import {
  bindingOf,
  findBinding,
  isPlainSpace,
  keepsSpace,
  shortcutLabel,
} from '$lib/shortcuts/bindings.js';
import { holdOverlay, overlayOpen } from '$lib/ui/overlays.js';
import { Workspace } from '$lib/workspace/workspace.svelte.js';
import { config, sampleBoard } from './fixtures.js';

/** The command bar: its commands, the order of its lines, and the key Space. */
function setup() {
  const nodes = sampleBoard();
  const workspace = new Workspace({ autoSave: () => false });
  workspace.snapshot = {
    config,
    issues: Object.values(nodes).filter((node): node is IssueDto => node.kind === 'issue'),
    periods: [],
    resources: [],
    squads: [],
    templates: [],
    problems: [],
    readAt: '2026-01-01T00:00:00Z',
  } satisfies BoardSnapshot;
  workspace.view = { ...emptyView('test', 'Test'), members: Object.keys(nodes) };
  workspace.nodes = nodes;
  workspace.index = buildIndex(nodes);
  const host: TabsHost = {
    listViews: async () => [],
    createView: async () => emptyView('x', 'X'),
    deleteView: async () => {},
    boardRoot: async () => '',
    storage: null,
    go: () => {},
    openWindow: () => true,
  };
  const shell = new Shell();
  const arrange = vi.fn();
  const bar: MenuBarContext = {
    tabs: new Tabs(host),
    shell,
    workspace,
    workspaceOf: () => workspace,
    arrange,
  };
  return { workspace, shell, arrange, commands: () => paletteCommands(bar, { workspace, shell }) };
}

const named = (commands: Command[], label: string): Command =>
  commands.find((command) => command.label === label)!;

describe('the commands', () => {
  it('flattens submenus into paths, and skips what runs nothing', () => {
    const run = vi.fn();
    const commands = flatten('Menu', [
      { heading: '2 selected' },
      { label: 'Plain', hint: 'Ctrl+P', onSelect: run },
      { separator: true },
      { label: 'Off', disabled: true, onSelect: run },
      { label: 'Off with items', disabled: true, items: [{ label: 'Inside', onSelect: run }] },
      { label: 'More', items: [{ label: '\u2003Indented', danger: true, onSelect: run }] },
    ]);
    expect(commands.map(({ label, hint, danger }) => [label, hint, danger])).toEqual([
      ['Plain', 'Ctrl+P', false],
      ['More › Indented', undefined, true],
    ]);
  });

  it('runs the entries of the menu bar', () => {
    const { commands, arrange, shell } = setup();
    named(commands(), 'Arrange the graph').run();
    expect(arrange).toHaveBeenCalledOnce();
    named(commands(), 'Board overview…').run();
    expect(shell.overviewOpen).toBe(true);
  });

  it('offers the commands of the selected item first, and none without a selection', () => {
    const { commands, workspace } = setup();
    expect(commands()[0]!.group).toBe('File');
    workspace.selection.set(['S4']);
    expect(commands()[0]!.group).toBe('S4');
    named(commands(), 'Change status › Done').run();
    expect((workspace.node('S4') as IssueDto).status).toBe('done');
    workspace.dispose();
  });

  it('takes Duplicate and the removals from the Edit menu only', () => {
    const { commands, workspace } = setup();
    workspace.selection.set(['S4']);
    const labels = commands().map((command) => command.label);
    expect(labels.filter((label) => label === 'Duplicate')).toHaveLength(1);
    expect(labels).toContain('Delete from the board…');
    expect(labels).not.toContain('Delete');
    expect(labels).not.toContain('Remove from view');
  });

  it('counts a selection of several items', () => {
    const { commands, workspace } = setup();
    workspace.selection.set(['S3', 'S4']);
    expect(commands()[0]!.group).toBe('2 selected');
  });
});

describe('the lines', () => {
  const command = (label: string, group = 'View'): Command => ({
    label,
    group,
    danger: false,
    run: () => {},
  });
  const hit = (id: string, title: string): SearchHit => ({
    id,
    title,
    typeLabel: 'Story',
    state: 'drawn',
  });
  const commands = [
    command('Arrange the graph'),
    command('Change status › Done', 'LP-1'),
    command('Drawer'),
  ];
  const lines = (text: string, hits: SearchHit[] = []): string[] =>
    paletteResults(text, commands, () => hits).map((line) =>
      line.kind === 'ticket' ? line.hit.id : line.command.label,
    );

  it('lists every command for an empty text', () => {
    expect(lines('  ', [hit('LP-1', 'One')])).toEqual(commands.map((one) => one.label));
  });

  it('finds a command through its submenu and its group', () => {
    expect(lines('status done')).toEqual(['Change status › Done']);
    expect(lines('view drawer')).toEqual(['Drawer']);
  });

  it('puts the group with the best match first, and the tickets on a tie', () => {
    expect(lines('dra', [hit('LP-9', 'Redraw the logo')])).toEqual(['Drawer', 'LP-9']);
    expect(lines('dra', [hit('LP-9', 'Draft the text')])).toEqual(['LP-9', 'Drawer']);
  });

  it('leaves the tickets out after >', () => {
    expect(parseQuery('> drawer')).toEqual({ query: 'drawer', tickets: false });
    expect(lines('>dra', [hit('LP-9', 'Draft the text')])).toEqual(['Drawer']);
  });

  it('stops at the limit', () => {
    const many = Array.from({ length: COMMAND_LIMIT + 2 }, (_, at) => command(`Open ${at}`));
    expect(paletteResults('open', many, () => [])).toHaveLength(COMMAND_LIMIT);
  });
});

describe('the key Space', () => {
  const press = (extra: Partial<KeyboardEvent> = {}): KeyboardEvent =>
    ({
      key: ' ',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      ...extra,
    }) as KeyboardEvent;
  const element = (tagName: string, extra: { type?: string; role?: string } = {}): EventTarget =>
    ({
      tagName,
      type: extra.type,
      getAttribute: () => extra.role ?? null,
    }) as unknown as EventTarget;

  it('is a binding, so the list of shortcuts shows it', () => {
    expect(findBinding(press())?.id).toBe('palette');
    expect(shortcutLabel(bindingOf('palette'))).toBe('Space');
  });

  it('counts only without a modifier and without a repeat', () => {
    expect(isPlainSpace(press())).toBe(true);
    const others = [
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { metaKey: true },
      { repeat: true },
    ];
    for (const extra of others) expect(isPlainSpace(press(extra))).toBe(false);
  });

  it('belongs to a text field always', () => {
    const fields = [
      element('INPUT', { type: 'text' }),
      element('INPUT', { type: 'search' }),
      element('INPUT', { type: 'text', role: 'combobox' }),
      element('TEXTAREA'),
    ];
    for (const field of fields) expect(keepsSpace(field, false)).toBe(true);
  });

  it('belongs to a control only after Tab', () => {
    const controls = [
      element('BUTTON'),
      element('SELECT'),
      element('INPUT', { type: 'checkbox' }),
      element('DIV', { role: 'button' }),
    ];
    for (const control of controls) {
      expect(keepsSpace(control, false)).toBe(false);
      expect(keepsSpace(control, true)).toBe(true);
    }
  });

  it('belongs to nobody on the canvas', () => {
    expect(keepsSpace(element('BODY'), true)).toBe(false);
    expect(keepsSpace(element('DIV', { role: 'group' }), false)).toBe(false);
    expect(keepsSpace(null, false)).toBe(false);
  });

  it('waits while a dialog or a menu is open', () => {
    const release = holdOverlay();
    expect(overlayOpen()).toBe(true);
    release();
    expect(overlayOpen()).toBe(false);
  });
});

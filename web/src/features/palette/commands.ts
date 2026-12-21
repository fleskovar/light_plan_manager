import { nodeActions, type MenuContext } from '$features/canvas/menus.js';
import { barMenus, type MenuBarContext } from '$features/commandbar/menus.js';
import { openIssueWindow } from '$lib/app/issue-window.js';
import { isHeading, isSeparator, type MenuEntry } from '$lib/ui/menu/types.js';

/**
 * The commands of the command bar.
 *
 * Nothing here is a command of its own, except the window of the selected
 * issue. The list is the menu of the selected item and the four menus of the
 * menu bar, flattened. So a command that joins a menu also joins the command
 * bar, and each command has one implementation.
 */
export interface Command {
  /** Where the command comes from: the name of a menu, or the selection it acts on. */
  group: string;
  /** The path through the submenus, for example `Change status › Done`. */
  label: string;
  /** The hint of the menu entry: a shortcut, a tick or a short text. */
  hint?: string;
  danger: boolean;
  run: () => void;
}

/** What joins the steps of a path through submenus. */
export const PATH_JOIN = ' › ';

/** The entries of a menu that run an action, with the entries of its submenus. */
export function flatten(
  group: string,
  entries: readonly MenuEntry[],
  path: readonly string[] = [],
): Command[] {
  return entries.flatMap((entry) => {
    if (isSeparator(entry) || isHeading(entry) || entry.disabled) return [];
    // A period in **Schedule into** carries an indent, which means nothing in a path.
    const steps = [...path, entry.label.trim()];
    if (entry.items) return flatten(group, entry.items, steps);
    if (!entry.onSelect) return [];
    return [
      {
        group,
        label: steps.join(PATH_JOIN),
        hint: entry.hint,
        danger: entry.danger === true,
        run: entry.onSelect,
      },
    ];
  });
}

/** Every command that works now: the ones for the selection first, then the menus in their order. */
export function paletteCommands(bar: MenuBarContext, canvas: MenuContext): Command[] {
  return [
    ...selectionCommands(canvas),
    ...barMenus(bar).flatMap((menu) => flatten(menu.label, menu.entries)),
  ];
}

function selectionCommands(context: MenuContext): Command[] {
  const { workspace } = context;
  const { primary, ids } = workspace.selection;
  const node = primary ? workspace.node(primary) : undefined;
  if (!node) return [];
  const group = ids.length > 1 ? `${ids.length} selected` : node.id;
  const open: MenuEntry = {
    label: 'Open in its own window',
    onSelect: () => openIssueWindow(node.id, workspace.doc.id),
  };
  return flatten(group, [
    ...(node.kind === 'issue' ? [open] : []),
    ...nodeActions(context, node, ids),
  ]);
}

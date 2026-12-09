/**
 * Routing, in its entirety.
 *
 * The "router" is a reactive read of the URL hash. `#/view/roadmap` names the
 * view that the window shows, which is the active tab. `#/issue/LP-3?view=roadmap`
 * is the popup for one issue, and `#/actions/LP-3?view=roadmap` is the actions
 * window of that issue. `#/library` is the Library page, and
 * `#/library?doc=prd/payments&view=roadmap` opens it on one document, with the
 * view whose issue windows its links open. `#/list?view=roadmap` is the list
 * window: the table of the drawer of that view, in a window of its own. Any
 * other hash is `home`: the app
 * then opens the view that this browser used last. Using the hash means reloading the page
 * keeps you where you were, and the static server needs no rewrite rules.
 */
export type Route =
  | { name: 'home' }
  | { name: 'view'; id: string }
  | { name: 'issue'; nodeId: string; viewId: string }
  | { name: 'actions'; nodeId: string; viewId: string }
  | { name: 'library'; docId: string | null; viewId: string | null }
  | { name: 'list'; viewId: string };

export function parseRoute(hash: string): Route {
  const libraryMatch = /^#\/library(?:\?(.*))?$/.exec(hash);
  if (libraryMatch) {
    const query = new URLSearchParams(libraryMatch[1] ?? '');
    return { name: 'library', docId: query.get('doc'), viewId: query.get('view') };
  }
  const listMatch = /^#\/list\?view=(.+)$/.exec(hash);
  if (listMatch) return { name: 'list', viewId: decodeURIComponent(listMatch[1]!) };
  const issueMatch = /^#\/issue\/([^?]+)\?view=(.+)$/.exec(hash);
  if (issueMatch) {
    return { name: 'issue', nodeId: decodeURIComponent(issueMatch[1]!), viewId: decodeURIComponent(issueMatch[2]!) };
  }
  const actionsMatch = /^#\/actions\/([^?]+)\?view=(.+)$/.exec(hash);
  if (actionsMatch) {
    return {
      name: 'actions',
      nodeId: decodeURIComponent(actionsMatch[1]!),
      viewId: decodeURIComponent(actionsMatch[2]!),
    };
  }
  const viewMatch = /^#\/view\/(.+)$/.exec(hash);
  return viewMatch ? { name: 'view', id: decodeURIComponent(viewMatch[1]!) } : { name: 'home' };
}

export function createRouter(): { readonly route: Route } {
  let route = $state(parseRoute(window.location.hash));
  window.addEventListener('hashchange', () => {
    route = parseRoute(window.location.hash);
  });
  return {
    get route() {
      return route;
    },
  };
}

export const viewHash = (id: string): string => `#/view/${encodeURIComponent(id)}`;

/** The hash of the Library page, opened on the document `docId` when it is not null. */
export function libraryHash(docId: string | null, viewId: string | null): string {
  const query = new URLSearchParams();
  if (docId !== null) query.set('doc', docId);
  if (viewId !== null) query.set('view', viewId);
  const text = query.toString();
  return text ? `#/library?${text}` : '#/library';
}

/** The hash of the issue window for the issue `nodeId`, which loads the view `viewId`. */
export const issueHash = (nodeId: string, viewId: string): string =>
  `#/issue/${encodeURIComponent(nodeId)}?view=${encodeURIComponent(viewId)}`;

/** The hash of the actions window for the issue `nodeId`, which loads the view `viewId`. */
export const actionsHash = (nodeId: string, viewId: string): string =>
  `#/actions/${encodeURIComponent(nodeId)}?view=${encodeURIComponent(viewId)}`;

/** The hash of the list window, which shows the table of the view `viewId`. */
export const listHash = (viewId: string): string => `#/list?view=${encodeURIComponent(viewId)}`;

/**
 * Show a view in this window. With `replace`, the new address takes the place
 * of the current history entry, so the Back button does not return to an
 * address that only redirects.
 */
export function goToView(id: string, options: { replace?: boolean } = {}): void {
  if (options.replace) window.location.replace(viewHash(id));
  else window.location.hash = viewHash(id);
}

import type {
  ActionInputDto,
  ActionMode,
  ActionRunDto,
  ActionWorkspaceDto,
  ApiErrorBody,
  BoardActionsDto,
  IssueActionsDto,
  BackupListDto,
  BoardStoreInfoDto,
  BoardSnapshot,
  BoardTemplatesDto,
  CommentDto,
  ConfigEdit,
  ConfigEditResultDto,
  ConfigFileDto,
  CurrentUserDto,
  GitDisableRequest,
  GitSetupRequest,
  GitSyncRequest,
  GitSyncResponse,
  GitSyncStatusDto,
  GitUrlCheckDto,
  HubInfoDto,
  Planning,
  ProjectEntryDto,
  PushFailure,
  QueueScopeLists,
  QueueSequenceDto,
  RemoteConflictDto,
  RemoteConnectRequestDto,
  RemoteConnectResultDto,
  RemoteConnectionDto,
  RemoteConnectionUpdateDto,
  RemoteCoverageReport,
  RemoteCredentialsRequestDto,
  RemoteCredentialsResultDto,
  RemoteInspectAnswersDto,
  RemoteInspectAnswersResultDto,
  RemoteInspectDto,
  RemoteMappingDto,
  RemoteMappingUpdateDto,
  RemoteMappingUpdateResultDto,
  RemoteProviderDto,
  RemoteReadinessFixDto,
  RemoteReadinessFixResultDto,
  RemoteReadinessReport,
  RemotePreviewDto,
  RemoteResolveRequestDto,
  RemoteResolveResultDto,
  RemoteStatusReport,
  RemoteSummaryDto,
  RemoteSyncEventDto,
  RemoteSyncRequestDto,
  ServerInfoDto,
  StoreJobDto,
  ViewDocument,
  ViewMode,
  ViewSummary,
  LibraryDocDto,
  LibraryDocPatch,
  LibraryEntryDto,
  LibraryFolderRemovalDto,
  LibraryListDto,
  LibraryMoveResultDto,
} from '$shared';

/**
 * The only place the app talks to the server.
 *
 * Every call is a plain function over `fetch`; there is no client-side cache,
 * because the board is authoritative and the app already keeps the one copy it
 * needs. Failures arrive as `ApiError`, carrying the hints core produced.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly details: string[] = [],
    readonly status = 0,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  return read<T>(await call(path, init));
}

/** Send a request. The promise rejects only when no answer arrives. */
async function call(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(path, {
      ...init,
      headers: init?.body ? { 'content-type': 'application/json' } : init?.headers,
    });
  } catch (error) {
    throw new ApiError(
      'Cannot reach the light-plan server',
      ['Check that `lpm ui` is running.', (error as Error).message],
      0,
    );
  }
}

/** The JSON body of an answer. Throws an `ApiError` for an answer that reports an error. */
async function read<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const problem = (body ?? {}) as ApiErrorBody;
    throw new ApiError(problem.error ?? response.statusText, problem.details ?? [], response.status);
  }
  return body as T;
}

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
});

/** An answer of `GET /api/board`. `snapshot` is null when the board is still the one that `etag` names. */
export interface BoardReply {
  snapshot: BoardSnapshot | null;
  etag: string | null;
}

/** How long a request of the poll waits for its answer. After that, the next poll asks again. */
const POLL_TIMEOUT = 60_000;

/**
 * Read the board. With `etag`, the tag of the snapshot that the caller holds,
 * the server answers 304 without a body while the board is unchanged. With
 * `poll`, the request ends after `POLL_TIMEOUT`.
 */
async function readBoard(etag: string | null = null, poll = false): Promise<BoardReply> {
  const response = await call('/api/board', {
    ...(etag ? { headers: { 'if-none-match': etag } } : {}),
    ...(poll ? { signal: AbortSignal.timeout(POLL_TIMEOUT) } : {}),
  });
  if (response.status === 304) return { snapshot: null, etag };
  const snapshot = await read<BoardSnapshot | null>(response);
  // `read` gives null for a body that ended early. That is not "unchanged".
  if (!snapshot) throw new ApiError('The server sent no board');
  return { snapshot, etag: response.headers.get('etag') };
}

/**
 * Stream a sync over the server's event-stream route.
 *
 * Unlike `request`, this reads the body as it arrives: a first push can take
 * minutes of paginated requests, so the panel shows each `progress` event as it
 * lands rather than holding one fetch open silently. A non-2xx (the one-sync
 * guard's 409, a bad remote name) still returns JSON, so that path is shared.
 */
async function streamRemoteSync(
  path: string,
  body: RemoteSyncRequestDto,
  onEvent: (event: RemoteSyncEventDto) => void,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new ApiError(
      'Cannot reach the light-plan server',
      ['Check that `lpm ui` is running.', (error as Error).message],
      0,
    );
  }

  if (!response.ok) {
    const problem = ((await response.json().catch(() => null)) ?? {}) as ApiErrorBody;
    throw new ApiError(problem.error ?? response.statusText, problem.details ?? [], response.status);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new ApiError('The sync response has no body', [], response.status);
  }

  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const chunk = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        for (const line of chunk.split('\n')) {
          if (!line.startsWith('data: ')) continue;
          try {
            onEvent(JSON.parse(line.slice('data: '.length)) as RemoteSyncEventDto);
          } catch {
            // A malformed line is not a reason to kill the stream.
          }
        }
        boundary = buffer.indexOf('\n\n');
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export interface PushResponse {
  /** Temporary id -> the id the board allocated. */
  idMap: Record<string, string>;
  failures: PushFailure[];
  board: BoardSnapshot;
  view: ViewDocument;
}

export const api = {
  /** Which board, and whether `lpm ui --experimental` turned the tracker remotes on. */
  serverInfo: (): Promise<ServerInfoDto> => request('/api/health'),
  /** The hub that `lpm ui` serves outside a board. A board server answers 404 here. */
  hubInfo: (): Promise<HubInfoDto> => request('/api/hub'),
  /** Every project of the project index, on a board server and on the hub. */
  projects: (): Promise<ProjectEntryDto[]> => request('/api/projects'),
  openProject: (lpmDir: string): Promise<{ url: string }> => request('/api/projects/open', send('POST', { lpmDir })),
  /** The views of the board in `lpmDir`, newest save first. */
  projectViews: (lpmDir: string): Promise<ViewSummary[]> => request('/api/projects/views', send('POST', { lpmDir })),
  revealProject: (lpmDir: string): Promise<void> =>
    request<unknown>('/api/projects/reveal', send('POST', { lpmDir })).then(() => undefined),

  /** The backups in <central_store>/.lpm_backups. */
  backups: (): Promise<BackupListDto> => request('/api/projects/backups'),
  /** The background jobs of the server: moves, backups and restores. */
  storeJobs: (): Promise<StoreJobDto[]> => request('/api/projects/jobs'),
  /** Start a move of the board between its project and the central store. The job runs in the background. */
  moveProject: (lpmDir: string, to: 'local' | 'central'): Promise<StoreJobDto> =>
    request('/api/projects/move', send('POST', { lpmDir, to })),
  /** Start a backup. `confirm` holds the word that the person typed when a backup exists. */
  backupProject: (lpmDir: string, confirm?: string): Promise<StoreJobDto> =>
    request('/api/projects/backup', send('POST', { lpmDir, confirm })),
  /** Start a restore of the backup `name`. `confirm` holds the word that the person typed. */
  restoreBackup: (name: string, confirm: string): Promise<StoreJobDto> =>
    request('/api/projects/restore', send('POST', { name, confirm })),
  /** Where the board of this server is, and its backup. A board server only. */
  storeInfo: (): Promise<BoardStoreInfoDto> => request('/api/projects/self'),

  me: (): Promise<CurrentUserDto> => request('/api/me'),

  board: (): Promise<BoardSnapshot> => request('/api/board'),
  /** The board and its tag, for a caller that reads it again and again. */
  readBoard,

  // The engine's own queue sequence, for one resource or (no id) the whole
  // team — what the queue panel numbers its cards by.
  queue: (resourceId: string | null): Promise<QueueSequenceDto> =>
    request(resourceId ? `/api/queue?resource=${encodeURIComponent(resourceId)}` : '/api/queue'),

  // Board config rather than a view setting, so written straight through like
  // a flag: the whole team works the same queue.
  setPlanning: (planning: Planning): Promise<{ planning: Planning; changed: boolean }> =>
    request('/api/planning', send('PUT', { planning })),

  // What the queue offers: the keys `queue_excluded` and `queue_included` of
  // `.lpm/config.yml`. Written straight through, like the planning mode.
  setQueueScope: (
    lists: QueueScopeLists,
  ): Promise<{ queueExcluded: string[]; queueIncluded: string[]; changed: boolean }> =>
    request('/api/queue/excluded', send('PUT', { ids: lists.excluded, included: lists.included })),

  // The types, the statuses and the attributes of `.lpm/config.yml`. Written
  // straight through, like the planning mode: the server rewrites every
  // document that holds a renamed name in the same call.
  editConfig: (edits: ConfigEdit[]): Promise<ConfigEditResultDto> =>
    request('/api/config/edits', send('POST', { edits })),

  // Open `.lpm/config.yml` with the program that the desktop uses for a YAML
  // file, or show the file in the file manager. The server does it, on the
  // machine that runs `lpm ui`, because a browser page cannot. The request
  // names no path: the file is always the config of the served board.
  openConfigFile: (): Promise<ConfigFileDto> => request('/api/config/file/open', send('POST')),

  revealConfigFile: (): Promise<ConfigFileDto> => request('/api/config/file/reveal', send('POST')),

  // The board templates of the user folder, which `lpm init` accepts by name.
  boardTemplates: (): Promise<BoardTemplatesDto> => request('/api/board-templates'),

  saveBoardTemplate: (name: string, overwrite = false): Promise<BoardTemplatesDto> =>
    request('/api/board-templates', send('POST', { name, overwrite })),

  setDefaultBoardTemplate: (name: string): Promise<BoardTemplatesDto> =>
    request('/api/board-templates/default', send('PUT', { name })),

  removeBoardTemplate: (name: string): Promise<BoardTemplatesDto> =>
    request(`/api/board-templates/${encodeURIComponent(name)}`, send('DELETE')),

  listViews: (): Promise<ViewSummary[]> => request('/api/views'),

  /** The documents of the board library, without their bodies, and every folder. */
  listLibrary: (): Promise<LibraryListDto> => request('/api/library'),
  /** Create a folder in the library, and each folder above it. */
  createLibraryFolder: (path: string): Promise<{ folder: string }> =>
    request('/api/library-folders', send('POST', { path })),
  /** Delete a folder. `recursive` deletes the documents inside it too. */
  deleteLibraryFolder: (path: string, recursive: boolean): Promise<LibraryFolderRemovalDto> =>
    request(
      `/api/library-folders/${encodeURIComponent(path)}${recursive ? '?recursive=true' : ''}`,
      send('DELETE'),
    ),
  /** One library document. The id holds `/`, so the client encodes it as one path segment. */
  getLibraryDoc: (id: string): Promise<LibraryDocDto> => request(`/api/library/${encodeURIComponent(id)}`),
  createLibraryDoc: (input: { id: string; title?: string; description?: string; body?: string }): Promise<LibraryDocDto> =>
    request('/api/library', send('POST', input)),
  /** Answers 409 when `patch.revision` is not the revision of the file. */
  updateLibraryDoc: (id: string, patch: LibraryDocPatch): Promise<LibraryDocDto> =>
    request(`/api/library/${encodeURIComponent(id)}`, send('PUT', patch)),
  /** Give a document or a folder a new path, and rewrite the references to the documents that move. */
  moveLibraryDoc: (id: string, to: string): Promise<LibraryMoveResultDto> =>
    request(`/api/library/${encodeURIComponent(id)}/move`, send('POST', { to })),
  deleteLibraryDoc: (id: string): Promise<{ deleted: string; referencedBy: string[] }> =>
    request(`/api/library/${encodeURIComponent(id)}`, send('DELETE')),

  createView: (name: string, mode: ViewMode = 'board', description = ''): Promise<ViewDocument> =>
    request('/api/views', send('POST', { name, mode, description })),

  loadView: (id: string): Promise<ViewDocument> => request(`/api/views/${encodeURIComponent(id)}`),

  saveView: (view: ViewDocument): Promise<ViewDocument> =>
    request(`/api/views/${encodeURIComponent(view.id)}`, send('PUT', view)),

  deleteView: (id: string): Promise<void> =>
    request(`/api/views/${encodeURIComponent(id)}`, send('DELETE')),

  push: (view: ViewDocument): Promise<PushResponse> =>
    request(`/api/views/${encodeURIComponent(view.id)}/push`, send('POST', { view })),

  // Comments are written straight through rather than queued in the view: they
  // record what already happened, so holding them back until Push would risk
  // losing them.
  comments: (id: string): Promise<{ comments: CommentDto[] }> =>
    request(`/api/documents/${encodeURIComponent(id)}/comments`, { signal: AbortSignal.timeout(POLL_TIMEOUT) }),

  addComment: (id: string, body: string): Promise<{ comment: CommentDto; total: number }> =>
    request(`/api/documents/${encodeURIComponent(id)}/comments`, send('POST', { body })),

  deleteComment: (id: string, index: number): Promise<void> =>
    request(
      `/api/documents/${encodeURIComponent(id)}/comments/${index}`,
      send('DELETE'),
    ),

  // Flags are written straight through for the same reason comments are: one
  // says work has stopped *now*, and queueing it until Push would hold back the
  // one edit that cannot wait. `reason: null` clears; both need a comment.
  setFlag: (
    id: string,
    reason: string | null,
    comment: string,
  ): Promise<{ id: string; flag: string | null; comment: number }> =>
    request(`/api/documents/${encodeURIComponent(id)}/flag`, send('POST', { reason, comment })),

  // Actions are written straight through as well: the runner records a run in
  // the same file at any moment, and a definition replayed from a view at Push
  // could write over that record.
  boardActions: (): Promise<BoardActionsDto> => request('/api/actions'),

  runDueActions: (mode?: ActionMode): Promise<{ runs: ActionRunDto[] }> =>
    request('/api/actions/run', send('POST', { mode })),

  /** The folder where the server runs an action with `run_in: workspace`, and its git branch. */
  actionWorkspace: (): Promise<ActionWorkspaceDto> => request('/api/actions/workspace'),

  issueActions: (id: string): Promise<IssueActionsDto> =>
    request(`/api/documents/${encodeURIComponent(id)}/actions`),

  addAction: (id: string, action: ActionInputDto): Promise<IssueActionsDto> =>
    request(`/api/documents/${encodeURIComponent(id)}/actions`, send('POST', { action })),

  updateAction: (id: string, action: ActionInputDto): Promise<IssueActionsDto> =>
    request(
      `/api/documents/${encodeURIComponent(id)}/actions/${encodeURIComponent(action.id)}`,
      send('PUT', { action }),
    ),

  removeAction: (id: string, action: string): Promise<IssueActionsDto> =>
    request(`/api/documents/${encodeURIComponent(id)}/actions/${encodeURIComponent(action)}`, send('DELETE')),

  runAction: (
    id: string,
    action: string,
    force = false,
  ): Promise<{ runs: ActionRunDto[]; actions: IssueActionsDto }> =>
    request(
      `/api/documents/${encodeURIComponent(id)}/actions/${encodeURIComponent(action)}/run`,
      send('POST', { force }),
    ),

  resetAction: (id: string, action: string): Promise<IssueActionsDto> =>
    request(
      `/api/documents/${encodeURIComponent(id)}/actions/${encodeURIComponent(action)}/reset`,
      send('POST'),
    ),

  approveAction: (id: string, action: string): Promise<IssueActionsDto> =>
    request(
      `/api/documents/${encodeURIComponent(id)}/actions/${encodeURIComponent(action)}/approve`,
      send('POST'),
    ),

  // Remote sync — the same routes `lpm remote` drives, so the browser and the
  // CLI cannot disagree about what a sync will do or what it did.
  listRemotes: (): Promise<RemoteSummaryDto[]> => request('/api/remotes'),

  /**
   * The drift report. `local` skips the remote half entirely and answers in
   * milliseconds; without it every twin is fetched one at a time, which is
   * minutes on a large mirror — hence the `signal`, so a screen can give up.
   */
  remoteStatus: (
    name: string,
    options: { local?: boolean; verbose?: boolean; signal?: AbortSignal } = {},
  ): Promise<RemoteStatusReport> => {
    // `verbose` is what fills the changes table: without the per-field detail a
    // panel can say "3 to push" and nothing about *what* changed, which is the
    // question anybody actually has. It costs no extra request — the detail falls
    // out of the merge the report already computed.
    const query = new URLSearchParams();
    if (options.local === true) query.set('local', '1');
    if (options.verbose === true) query.set('verbose', '1');
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    return request(
      `/api/remotes/${encodeURIComponent(name)}/status${suffix}`,
      options.signal ? { signal: options.signal } : undefined,
    );
  },

  /** What the mirror is missing around what it holds — offline, no tracker call. */
  remoteCoverage: (name: string): Promise<RemoteCoverageReport> =>
    request(`/api/remotes/${encodeURIComponent(name)}/coverage`),

  /** What will not land the way the board says — asked before a push writes. */
  remoteReadiness: (name: string, body: { only?: string[] } = {}): Promise<RemoteReadinessReport> =>
    request(`/api/remotes/${encodeURIComponent(name)}/readiness`, send('POST', body)),

  /** Apply the fixes somebody chose in the readiness dialog. */
  remoteReadinessFix: (
    name: string,
    body: RemoteReadinessFixDto,
  ): Promise<RemoteReadinessFixResultDto> =>
    request(`/api/remotes/${encodeURIComponent(name)}/readiness/fix`, send('POST', body)),

  remotePreview: (name: string, body: RemoteSyncRequestDto = {}): Promise<RemotePreviewDto> =>
    request(`/api/remotes/${encodeURIComponent(name)}/preview`, send('POST', body)),

  remoteSync: (
    name: string,
    body: RemoteSyncRequestDto,
    onEvent: (event: RemoteSyncEventDto) => void,
  ): Promise<void> => streamRemoteSync(`/api/remotes/${encodeURIComponent(name)}/sync`, body, onEvent),

  // The conflict panel: one document's conflicted fields, and the decision a
  // person records about them. Resolving never fires a sync — the next sync
  // applies the recorded decision.
  remoteConflict: (name: string, id: string): Promise<RemoteConflictDto> =>
    request(`/api/remotes/${encodeURIComponent(name)}/conflicts/${encodeURIComponent(id)}`),

  resolve: (name: string, body: RemoteResolveRequestDto): Promise<RemoteResolveResultDto> =>
    request(`/api/remotes/${encodeURIComponent(name)}/resolve`, send('POST', body)),

  // Connecting a remote — the connect form and the connection panel. Credential
  // values travel *in* only: every response says where a value comes from and
  // never what it is, so nothing here can hand a token back to the page.
  remoteProviders: (): Promise<RemoteProviderDto[]> => request('/api/remote-providers'),

  connectRemote: (body: RemoteConnectRequestDto): Promise<RemoteConnectResultDto> =>
    request('/api/remotes', send('POST', body)),

  remoteConnection: (name: string): Promise<RemoteConnectionDto> =>
    request(`/api/remotes/${encodeURIComponent(name)}/connection`),

  updateRemoteConnection: (name: string, body: RemoteConnectionUpdateDto): Promise<RemoteConnectionDto> =>
    request(`/api/remotes/${encodeURIComponent(name)}/connection`, send('PUT', body)),

  storeRemoteCredentials: (name: string, body: RemoteCredentialsRequestDto): Promise<RemoteCredentialsResultDto> =>
    request(`/api/remotes/${encodeURIComponent(name)}/credentials`, send('PUT', body)),

  inspectRemote: (name: string, body: { dryRun?: boolean } = {}): Promise<RemoteInspectDto> =>
    request(`/api/remotes/${encodeURIComponent(name)}/inspect`, send('POST', body)),

  answerRemote: (name: string, body: RemoteInspectAnswersDto): Promise<RemoteInspectAnswersResultDto> =>
    request(`/api/remotes/${encodeURIComponent(name)}/answers`, send('POST', body)),

  // The mapping editor. The read asks the tracker for its issue types, its
  // statuses and its sprints, so it can take seconds. The write changes the
  // block `remotes.<name>.mapping` of `.lpm/config.yml`.
  remoteMapping: (name: string): Promise<RemoteMappingDto> =>
    request(`/api/remotes/${encodeURIComponent(name)}/mapping`),

  saveRemoteMapping: (name: string, body: RemoteMappingUpdateDto): Promise<RemoteMappingUpdateResultDto> =>
    request(`/api/remotes/${encodeURIComponent(name)}/mapping`, send('PUT', body)),

  removeRemote: (name: string): Promise<{ name: string; purged: boolean }> =>
    request(`/api/remotes/${encodeURIComponent(name)}`, send('DELETE')),

  // Sharing the board through its own git repository.
  gitStatus: (fetch = false): Promise<GitSyncStatusDto> => request(`/api/git${fetch ? '?fetch=1' : ''}`),

  checkGitUrl: (body: { url?: string; branch?: string }): Promise<GitUrlCheckDto> =>
    request('/api/git/check', send('POST', body)),

  setupGit: (body: GitSetupRequest): Promise<GitSyncStatusDto> => request('/api/git/setup', send('POST', body)),

  syncGit: (body: GitSyncRequest): Promise<GitSyncResponse> => request('/api/git/sync', send('POST', body)),

  disableGit: (body: GitDisableRequest = {}): Promise<GitSyncStatusDto> =>
    request(`/api/git${body.turnOnRemotes ? '?turnOnRemotes=1' : ''}`, send('DELETE')),

  /** A tracker remote turned off to share through git, back on (`--experimental` servers only). */
  turnRemoteOn: (name: string): Promise<{ name: string }> =>
    request(`/api/remotes/${encodeURIComponent(name)}/on`, send('POST')),
};


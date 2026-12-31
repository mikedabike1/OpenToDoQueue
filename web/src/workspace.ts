import { normalizeWorkItemPayload, reorderItems } from './logic/workspace.ts';
import type {
  AnyStatus,
  AnyWorkItem,
  ApiError,
  DrillLevel,
  ExpandedTileState,
  FieldOption,
  FilterState,
  OptionField,
  SourceMetadata,
  TreeResponse,
  ViewMode,
  WorkItemKind,
} from './types/domain.ts';

export const EMPTY_FILTERS: FilterState = {
  search: '',
  status: '',
  priority: '',
  iteration: '',
  assignee: '',
  team: '',
  label: '',
};

export interface WorkspaceTransport {
  fetchTree(filters: FilterState, options?: { refresh?: boolean }): Promise<TreeResponse>;
  fetchOptions(
    field: string,
    query?: string,
    options?: { kind?: WorkItemKind | string; id?: number | string }
  ): Promise<FieldOption[]>;
  createItem(kind: WorkItemKind, payload: Record<string, unknown>): Promise<unknown>;
  updateItem(
    kind: WorkItemKind,
    id: number | string,
    payload: Record<string, unknown>
  ): Promise<unknown>;
  deleteItem(kind: WorkItemKind, id: number | string): Promise<unknown>;
}

export interface WorkspaceHistory {
  getSearch(): string;
  replaceSearch(search: string): void;
}

export interface WorkspaceState {
  view: ViewMode;
  tree: TreeResponse;
  source: SourceMetadata | null;
  filters: FilterState;
  hasFilters: boolean;
  fieldOptions: Record<string, FieldOption[]>;
  loading: boolean;
  refreshing: boolean;
  loadError: string | null;
  drillLevel: DrillLevel;
  selectedFeatureId: string | number | null;
  selectedPbiId: string | number | null;
  expandedTile: ExpandedTileState | null;
}

export interface WorkspaceControllerOptions {
  transport: WorkspaceTransport;
  history?: WorkspaceHistory;
  debounceMs?: number;
  onToast?: (message: string, isError?: boolean) => void;
}

// ---------------- UNIFIED CREATE / EDIT DRAFTS ----------------

/**
 * Builds form draft values for either creating a new Work Item or editing an existing one.
 * Single home so create and edit modes never drift on fields like `labels`.
 */
export function buildWorkItemDraft(
  kind: WorkItemKind,
  item?: AnyWorkItem | null,
  defaults: Record<string, string | number | null> = {},
  descriptionOverride?: string
): Record<string, string> {
  if (item) {
    const base: Record<string, string> = {
      title: item.title ?? '',
      description: descriptionOverride ?? item.description ?? '',
      status: item.status ?? '',
      priority: item.priority ?? 'medium',
      assignee: item.assignee ?? '',
      team: item.team ?? '',
      iteration: item.iteration ?? '',
      labels: Array.isArray(item.labels) ? item.labels.join(', ') : '',
    };
    if ('target_date' in item) {
      base.target_date = item.target_date ?? '';
    }
    if ('feature_id' in item) {
      base.feature_id = String(item.feature_id ?? '');
      base.story_points =
        item.story_points === null || item.story_points === undefined
          ? ''
          : String(item.story_points);
      base.acceptance_criteria = item.acceptance_criteria ?? '';
    }
    if ('pbi_id' in item) {
      base.pbi_id = item.pbi_id === null || item.pbi_id === undefined ? '' : String(item.pbi_id);
      base.estimate_hours =
        item.estimate_hours === null || item.estimate_hours === undefined
          ? ''
          : String(item.estimate_hours);
    }
    return base;
  }

  const base: Record<string, string> = {
    title: '',
    description: '',
    status: kind === 'task' ? 'todo' : 'backlog',
    priority: 'medium',
    assignee: '',
    team: '',
    iteration: '',
    labels: '',
  };
  if (kind === 'feature') base.target_date = '';
  if (kind === 'pbi') {
    base.feature_id = String(defaults.feature_id ?? '');
    base.story_points = '';
    base.acceptance_criteria = '';
  }
  if (kind === 'task') {
    base.pbi_id = defaults.pbi_id ? String(defaults.pbi_id) : '';
    base.estimate_hours = '';
  }
  return base;
}

/**
 * Converts a Work Item draft into a normalized API payload.
 * When `originalItem` is provided (edit mode), preserves unchanged remote descriptions
 * and translates `transition:<id>` selections into explicit `transition_id` commands.
 */
export function buildWorkItemPatch(
  kind: WorkItemKind,
  draft: Record<string, string>,
  originalItem?: AnyWorkItem | null
): Record<string, unknown> {
  const payload = normalizeWorkItemPayload(kind, draft);
  if (!originalItem) return payload;

  if ((draft.description ?? '') === (originalItem.description ?? '')) {
    delete payload.description;
  }

  if (typeof draft.status === 'string' && draft.status.startsWith('transition:')) {
    payload.transition_id = draft.status.slice('transition:'.length);
    delete payload.status;
  } else if (draft.status === originalItem.status) {
    delete payload.status;
  }

  return payload;
}

// ---------------- PURE HELPERS ----------------

function computeHasFilters(filters: FilterState): boolean {
  return Boolean(
    filters.search.trim() ||
    filters.status ||
    filters.priority ||
    filters.iteration ||
    filters.assignee ||
    filters.team ||
    filters.label
  );
}

function readInitialUrlState(search: string) {
  const params = new URLSearchParams(search);
  const view: ViewMode = params.get('view') === 'board' ? 'board' : 'hierarchy';
  const feature = params.get('feature');
  const pbi = params.get('pbi');
  const item = params.get('item');
  let expandedTile: ExpandedTileState | null = null;
  if (item && item.includes(':')) {
    const [rawKind, ...rest] = item.split(':');
    const id = rest.join(':');
    if (['feature', 'pbi', 'task'].includes(rawKind) && id) {
      expandedTile = { kind: rawKind as WorkItemKind, id, stage: 'full' };
    }
  }
  const drillLevel: DrillLevel = feature && pbi ? 2 : feature ? 1 : 0;
  return {
    view,
    selectedFeatureId: feature || null,
    selectedPbiId: pbi || null,
    drillLevel,
    expandedTile,
  };
}

function buildUrlSearch(state: WorkspaceState): string {
  const params = new URLSearchParams();
  if (state.view === 'board') params.set('view', 'board');
  if (state.selectedFeatureId !== null && state.drillLevel >= 1) {
    params.set('feature', String(state.selectedFeatureId));
  }
  if (state.selectedPbiId !== null && state.drillLevel >= 2) {
    params.set('pbi', String(state.selectedPbiId));
  }
  if (state.expandedTile) {
    params.set('item', `${state.expandedTile.kind}:${state.expandedTile.id}`);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function applyScopeReorder(
  tree: TreeResponse,
  scope: string,
  draggedId: string,
  targetId: string,
  dropAfter: boolean
): { nextTree: TreeResponse; changed: Array<{ id: number | string; sort_order: number }> } | null {
  if (scope === 'features') {
    const result = reorderItems(tree.features, draggedId, targetId, dropAfter);
    if (!result) return null;
    return { nextTree: { ...tree, features: result.nextItems }, changed: result.changed };
  }
  if (scope === 'standalone-tasks') {
    const result = reorderItems(tree.standaloneTasks, draggedId, targetId, dropAfter);
    if (!result) return null;
    return { nextTree: { ...tree, standaloneTasks: result.nextItems }, changed: result.changed };
  }
  if (scope.startsWith('pbi:')) {
    const featureId = scope.slice(4);
    let changed: Array<{ id: number | string; sort_order: number }> = [];
    const features = tree.features.map((feat) => {
      if (String(feat.id) !== featureId) return feat;
      const result = reorderItems(feat.pbis, draggedId, targetId, dropAfter);
      if (!result) return feat;
      changed = result.changed;
      return { ...feat, pbis: result.nextItems };
    });
    if (changed.length === 0) return null;
    return { nextTree: { ...tree, features }, changed };
  }
  if (scope.startsWith('tasks:')) {
    const pbiId = scope.slice(6);
    let changed: Array<{ id: number | string; sort_order: number }> = [];
    const features = tree.features.map((feat) => ({
      ...feat,
      pbis: feat.pbis.map((pbi) => {
        if (String(pbi.id) !== pbiId) return pbi;
        const result = reorderItems(pbi.tasks, draggedId, targetId, dropAfter);
        if (!result) return pbi;
        changed = result.changed;
        return { ...pbi, tasks: result.nextItems };
      }),
    }));
    if (changed.length === 0) return null;
    return { nextTree: { ...tree, features }, changed };
  }
  return null;
}

// ---------------- WORKSPACE CONTROLLER ----------------

const noopHistory: WorkspaceHistory = {
  getSearch: () => '',
  replaceSearch: () => {},
};

export function createWorkspaceController({
  transport,
  history = noopHistory,
  debounceMs = 250,
  onToast: initialOnToast = () => {},
}: WorkspaceControllerOptions) {
  let onToast = initialOnToast;
  const initialNav = readInitialUrlState(history.getSearch());
  const listeners = new Set<() => void>();
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let debouncedSearch = '';

  let state: WorkspaceState = {
    view: initialNav.view,
    tree: { features: [], standaloneTasks: [], stats: null },
    source: null,
    filters: { ...EMPTY_FILTERS },
    hasFilters: false,
    fieldOptions: { assignee: [], team: [], iteration: [], status: [], priority: [], labels: [] },
    loading: true,
    refreshing: false,
    loadError: null,
    drillLevel: initialNav.drillLevel,
    selectedFeatureId: initialNav.selectedFeatureId,
    selectedPbiId: initialNav.selectedPbiId,
    expandedTile: initialNav.expandedTile,
  };

  function emit() {
    for (const listener of listeners) listener();
  }

  function setState(patch: Partial<WorkspaceState>, { syncUrl = false } = {}) {
    state = { ...state, ...patch };
    if (syncUrl) {
      history.replaceSearch(buildUrlSearch(state));
    }
    emit();
  }

  function effectiveFilters(): FilterState {
    return { ...state.filters, search: debouncedSearch };
  }

  function reconcileDrillSelection(tree: TreeResponse) {
    if (state.selectedFeatureId === null) {
      return { drillLevel: 0 as DrillLevel, selectedFeatureId: null, selectedPbiId: null };
    }
    const feat = tree.features.find((f) => String(f.id) === String(state.selectedFeatureId));
    if (!feat) {
      return { drillLevel: 0 as DrillLevel, selectedFeatureId: null, selectedPbiId: null };
    }
    if (state.selectedPbiId === null) {
      return {
        drillLevel: state.drillLevel,
        selectedFeatureId: state.selectedFeatureId,
        selectedPbiId: null,
      };
    }
    const pbi = feat.pbis.find((p) => String(p.id) === String(state.selectedPbiId));
    if (!pbi) {
      return {
        drillLevel: (state.drillLevel > 1 ? 1 : state.drillLevel) as DrillLevel,
        selectedFeatureId: state.selectedFeatureId,
        selectedPbiId: null,
      };
    }
    return {
      drillLevel: state.drillLevel,
      selectedFeatureId: state.selectedFeatureId,
      selectedPbiId: state.selectedPbiId,
    };
  }

  async function refreshTree(
    activeFilters: FilterState = effectiveFilters(),
    { forceRefresh = false }: { forceRefresh?: boolean } = {}
  ) {
    if (forceRefresh) setState({ refreshing: true });
    try {
      const data = await transport.fetchTree(activeFilters, { refresh: forceRefresh });
      const nav = reconcileDrillSelection(data);
      const navChanged =
        nav.drillLevel !== state.drillLevel ||
        nav.selectedFeatureId !== state.selectedFeatureId ||
        nav.selectedPbiId !== state.selectedPbiId;
      setState(
        {
          tree: data,
          source: data.source ?? state.source,
          loadError: null,
          loading: false,
          refreshing: false,
          ...nav,
        },
        { syncUrl: navChanged }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load workspace.';
      setState({ loadError: msg, loading: false, refreshing: false });
    }
  }

  async function loadFieldOptions(
    field: OptionField,
    query = '',
    options?: { kind?: WorkItemKind | string; id?: number | string }
  ) {
    try {
      const list = await transport.fetchOptions(field, query, options);
      setState({ fieldOptions: { ...state.fieldOptions, [field]: list } });
    } catch {
      // Keep typing responsive if option lookup fails
    }
  }

  async function loadLiveStatusOptions(kind: WorkItemKind, key: string): Promise<FieldOption[]> {
    if (state.source?.type !== 'jira' || !key) return [];
    try {
      const opts = await transport.fetchOptions('status', '', { kind, id: key });
      return opts.some((o) => o.id !== undefined) ? opts : [];
    } catch {
      return [];
    }
  }

  function start() {
    void refreshTree();
    void loadFieldOptions('assignee');
    void loadFieldOptions('team');
    void loadFieldOptions('iteration');
    void loadFieldOptions('priority');
    void loadFieldOptions('labels');
    return () => {
      if (searchTimer !== null) {
        clearTimeout(searchTimer);
        searchTimer = null;
      }
    };
  }

  function setView(view: ViewMode) {
    if (view === state.view) return;
    setState({ view }, { syncUrl: true });
  }

  function updateFilter<K extends keyof FilterState>(key: K, value: FilterState[K]) {
    const nextFilters = { ...state.filters, [key]: value };
    setState({ filters: nextFilters, hasFilters: computeHasFilters(nextFilters) });

    if (key === 'search') {
      if (searchTimer !== null) clearTimeout(searchTimer);
      if (debounceMs <= 0) {
        debouncedSearch = String(value);
        void refreshTree(effectiveFilters());
      } else {
        searchTimer = setTimeout(() => {
          searchTimer = null;
          debouncedSearch = String(value);
          void refreshTree(effectiveFilters());
        }, debounceMs);
      }
      return;
    }

    void refreshTree({ ...nextFilters, search: debouncedSearch });
  }

  function clearFilters() {
    if (searchTimer !== null) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    debouncedSearch = '';
    setState({ filters: { ...EMPTY_FILTERS }, hasFilters: false });
    void refreshTree({ ...EMPTY_FILTERS });
  }

  function drillIntoFeature(featureId: number | string) {
    setState(
      { selectedFeatureId: featureId, selectedPbiId: null, expandedTile: null, drillLevel: 1 },
      { syncUrl: true }
    );
  }

  function drillIntoPbi(pbiId: number | string) {
    setState({ selectedPbiId: pbiId, expandedTile: null, drillLevel: 2 }, { syncUrl: true });
  }

  function drillBackTo(level: DrillLevel) {
    setState({ expandedTile: null, drillLevel: level }, { syncUrl: true });
  }

  function toggleTileExpanded(kind: WorkItemKind, id: number | string) {
    const prev = state.expandedTile;
    const expandedTile: ExpandedTileState | null =
      prev && prev.kind === kind && String(prev.id) === String(id)
        ? null
        : { kind, id, stage: 'summary' };
    setState({ expandedTile }, { syncUrl: true });
  }

  function expandTileToFull(kind: WorkItemKind, id: number | string, descriptionDraft?: string) {
    setState({ expandedTile: { kind, id, stage: 'full', descriptionDraft } }, { syncUrl: true });
  }

  function updateSummaryDraft(descriptionDraft: string) {
    if (!state.expandedTile) return;
    setState({ expandedTile: { ...state.expandedTile, descriptionDraft } });
  }

  function collapseTile() {
    if (!state.expandedTile) return;
    setState({ expandedTile: null }, { syncUrl: true });
  }

  async function createItem(kind: WorkItemKind, payload: Record<string, unknown>) {
    await transport.createItem(kind, payload);
    onToast(`Created ${kind === 'pbi' ? 'PBI' : kind}.`);
    await refreshTree();
  }

  async function updateItem(
    kind: WorkItemKind,
    id: number | string,
    payload: Record<string, unknown>,
    label?: string
  ) {
    await transport.updateItem(kind, id, payload);
    onToast(`Updated ${label ?? kind}.`);
    await refreshTree();
  }

  async function changeItemStatus(
    kind: WorkItemKind,
    id: number | string,
    status: AnyStatus,
    keyLabel?: string
  ) {
    try {
      await transport.updateItem(kind, id, { status });
      onToast(`${keyLabel ?? kind} → ${status.replaceAll('_', ' ')}`);
      await refreshTree();
    } catch (err) {
      const apiErr = err as ApiError;
      const validOptions = apiErr?.details?.validOptions ?? [];
      const baseMsg = err instanceof Error ? err.message : 'Status update failed.';
      const hint =
        validOptions.length > 0 && !baseMsg.includes(validOptions[0])
          ? ` Valid options: ${validOptions.join(', ')}`
          : '';
      onToast(`${baseMsg}${hint}`, true);
    }
  }

  async function removeItem(kind: WorkItemKind, item: AnyWorkItem) {
    await transport.deleteItem(kind, item.id);
    onToast(`Deleted ${item.key}.`);
    setState({ expandedTile: null }, { syncUrl: true });
    await refreshTree();
  }

  async function reorderWithinScope(
    kind: WorkItemKind,
    scope: string,
    draggedId: string,
    targetId: string,
    dropAfter: boolean
  ) {
    const reordered = applyScopeReorder(state.tree, scope, draggedId, targetId, dropAfter);
    if (!reordered) return;

    setState({ tree: reordered.nextTree });

    try {
      const rankPatch = dropAfter ? { rank_after: targetId } : { rank_before: targetId };
      await Promise.all(
        reordered.changed.map((entry) =>
          transport.updateItem(kind, entry.id, {
            sort_order: entry.sort_order,
            ...(String(entry.id) === String(draggedId) ? rankPatch : {}),
          })
        )
      );
      onToast('Reordered items.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Reorder failed.', true);
      await refreshTree();
    }
  }

  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setToastHandler: (handler: (message: string, isError?: boolean) => void) => {
      onToast = handler;
    },
    start,
    setView,
    updateFilter,
    clearFilters,
    refreshTree,
    loadFieldOptions,
    loadLiveStatusOptions,
    drillIntoFeature,
    drillIntoPbi,
    drillBackTo,
    toggleTileExpanded,
    expandTileToFull,
    updateSummaryDraft,
    collapseTile,
    createItem,
    updateItem,
    changeItemStatus,
    removeItem,
    reorderWithinScope,
  };
}

export type WorkspaceController = ReturnType<typeof createWorkspaceController>;

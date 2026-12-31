import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from 'react';
import { AgentTerminalModal } from '../components/AgentTerminalModal';
import { CreateDrawer } from '../components/CreateDrawer';
import { HierarchyDrillView } from '../components/HierarchyDrillView';
import { InlineFullEditor } from '../components/InlineFullEditor';
import { InlineSummaryEditor } from '../components/InlineSummaryEditor';
import { TaskBoardView } from '../components/TaskBoardView';
import { ToastStack } from '../components/ToastStack';
import { Toolbar } from '../components/Toolbar';
import { TopBar } from '../components/TopBar';
import { useAgentSessions } from '../hooks/useAgentSessions';
import { useToasts } from '../hooks/useToasts';
import { useWorkspace } from '../hooks/useWorkspace';
import { buildDeleteWarning, collectAllTasksWithContext } from '../logic/workspace';
import { buildWorkItemDraft, buildWorkItemPatch } from '../workspace';
import type { AnyWorkItem, ApiError, DrawerState, DrillLevel, WorkItemKind } from '../types/domain';

export function AppContainer() {
  const { toasts, showToast } = useToasts();
  const workspace = useWorkspace({ showToast });
  const { controller } = workspace;
  const agentSessions = useAgentSessions();
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Drawer form state (create mode)
  const [drawer, setDrawer] = useState<DrawerState | null>(null);
  const [drawerValues, setDrawerValues] = useState<Record<string, string>>({});
  const [drawerError, setDrawerError] = useState<ApiError | null>(null);
  const [drawerSaving, setDrawerSaving] = useState(false);

  // Hierarchy drag-and-drop transient UI state
  const [dragging, setDragging] = useState<{
    kind: WorkItemKind;
    scope: string;
    id: string;
  } | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    scope: string;
    id: string;
    position: 'before' | 'after';
  } | null>(null);

  // Task Board modal state
  const [modalState, setModalState] = useState<{
    taskId: string;
    initialTab: 'terminal' | 'details';
  } | null>(null);

  const openCreateDrawer = useCallback(
    (kind: WorkItemKind, defaults: Record<string, string | number | null> = {}) => {
      if (kind === 'pbi' && workspace.tree.features.length === 0) {
        showToast('Create a Feature first before adding a PBI.', true);
        return;
      }
      const resolvedDefaults = { ...defaults };
      if (kind === 'pbi' && !resolvedDefaults.feature_id) {
        resolvedDefaults.feature_id =
          workspace.selectedFeatureId ?? workspace.tree.features[0]?.id ?? null;
      }
      setDrawer({ kind, mode: 'create', defaults: resolvedDefaults });
      setDrawerValues(buildWorkItemDraft(kind, null, resolvedDefaults));
      setDrawerError(null);
      void controller.loadFieldOptions('assignee', '');
      void controller.loadFieldOptions('team', '');
      void controller.loadFieldOptions('iteration', '');
      void controller.loadFieldOptions('priority', '');
      void controller.loadFieldOptions('labels', '');
    },
    [controller, showToast, workspace.selectedFeatureId, workspace.tree.features]
  );

  const handleDrawerSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!drawer) return;
    setDrawerError(null);
    setDrawerSaving(true);
    try {
      const payload = buildWorkItemPatch(drawer.kind, drawerValues);
      await controller.createItem(drawer.kind, payload);
      setDrawer(null);
    } catch (err) {
      const apiErr = err as ApiError;
      setDrawerError(apiErr);
      showToast(apiErr.message ?? 'Save failed.', true);
    } finally {
      setDrawerSaving(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const inXterm = Boolean(document.activeElement?.closest('.xterm'));
      if (inXterm) return;

      if (event.key === 'Escape') {
        if (drawer) {
          setDrawer(null);
        } else if (workspace.expandedTile) {
          controller.collapseTile();
        } else if (workspace.view === 'hierarchy' && workspace.drillLevel > 0) {
          controller.drillBackTo((workspace.drillLevel - 1) as DrillLevel);
        }
      } else if (
        event.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA' &&
        document.activeElement?.tagName !== 'SELECT'
      ) {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [controller, drawer, workspace.drillLevel, workspace.expandedTile, workspace.view]);

  const activeFeature =
    workspace.selectedFeatureId !== null
      ? (workspace.tree.features.find(
          (f) => String(f.id) === String(workspace.selectedFeatureId)
        ) ?? null)
      : null;

  const activePbi =
    activeFeature && workspace.selectedPbiId !== null
      ? (activeFeature.pbis.find((p) => String(p.id) === String(workspace.selectedPbiId)) ?? null)
      : null;

  const boardTasks = useMemo(
    () => collectAllTasksWithContext(workspace.tree.features, workspace.tree.standaloneTasks),
    [workspace.tree.features, workspace.tree.standaloneTasks]
  );

  const selectedTask = useMemo(
    () =>
      modalState ? (boardTasks.find((t) => String(t.id) === modalState.taskId) ?? null) : null,
    [modalState, boardTasks]
  );

  const isExpanded = (kind: WorkItemKind, id: number | string) =>
    workspace.expandedTile !== null &&
    workspace.expandedTile.kind === kind &&
    String(workspace.expandedTile.id) === String(id);

  const handleDragStart = (
    kind: WorkItemKind,
    scope: string,
    id: number | string,
    event: DragEvent<HTMLElement>
  ) => {
    setDragging({ kind, scope, id: String(id) });
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', `${kind}:${id}`);
    }
  };

  const handleDragOver = (scope: string, id: number | string, event: DragEvent<HTMLElement>) => {
    if (!dragging || dragging.scope !== scope || dragging.id === String(id)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const position = event.clientY > rect.top + rect.height / 2 ? 'after' : 'before';
    setDropTarget((prev) =>
      prev && prev.scope === scope && prev.id === String(id) && prev.position === position
        ? prev
        : { scope, id: String(id), position }
    );
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDropTarget(null);
    }
  };

  const handleDragEnd = () => {
    setDragging(null);
    setDropTarget(null);
  };

  const handleDrop = (scope: string, id: number | string, event: DragEvent<HTMLElement>) => {
    if (!dragging || dragging.scope !== scope || dragging.id === String(id)) {
      handleDragEnd();
      return;
    }
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const dropAfter = event.clientY > rect.top + rect.height / 2;
    const current = dragging;
    handleDragEnd();
    void controller.reorderWithinScope(current.kind, scope, current.id, String(id), dropAfter);
  };

  const handleDeleteWithConfirm = async (kind: WorkItemKind, item: AnyWorkItem) => {
    if (!window.confirm(buildDeleteWarning(kind, item))) return false;
    await controller.removeItem(kind, item);
    return true;
  };

  const renderExpanded = (kind: WorkItemKind, item: AnyWorkItem) => {
    const stage = workspace.expandedTile?.stage ?? 'summary';
    if (stage === 'summary') {
      return (
        <InlineSummaryEditor
          originalDescription={item.description ?? ''}
          draftDescription={workspace.expandedTile?.descriptionDraft}
          onDraftChange={controller.updateSummaryDraft}
          onSaveDescription={async (description) => {
            await controller.updateItem(kind, item.id, { description }, item.key);
            controller.updateSummaryDraft(description);
          }}
          onExpandMore={(draft) => controller.expandTileToFull(kind, item.id, draft)}
        />
      );
    }

    return (
      <InlineFullEditor
        kind={kind}
        item={item}
        initialDescription={workspace.expandedTile?.descriptionDraft}
        features={workspace.tree.features}
        fieldOptions={workspace.fieldOptions}
        onLoadLiveStatusOptions={controller.loadLiveStatusOptions}
        onOptionQuery={(field, q) => void controller.loadFieldOptions(field, q)}
        onSave={async (payload) => {
          await controller.updateItem(kind, item.id, payload, item.key);
          controller.collapseTile();
        }}
        onDelete={async () => {
          await handleDeleteWithConfirm(kind, item);
        }}
        onCancel={controller.collapseTile}
      />
    );
  };

  return (
    <div className="app-shell">
      <TopBar
        source={workspace.source}
        view={workspace.view}
        refreshing={workspace.refreshing}
        onRefresh={() => void controller.refreshTree(undefined, { forceRefresh: true })}
        onChangeView={controller.setView}
        onCreate={(kind) => openCreateDrawer(kind)}
      />

      <Toolbar
        stats={workspace.tree.stats}
        fieldOptions={workspace.fieldOptions}
        filters={workspace.filters}
        hasFilters={workspace.hasFilters}
        searchInputRef={searchInputRef}
        onFilterChange={controller.updateFilter}
        onClearFilters={controller.clearFilters}
      />

      <main
        className={`main-content${workspace.view === 'board' ? ' main-content-board' : ''}`}
        id="main-content"
      >
        {workspace.loadError ? (
          <div className="empty-state">
            <h2>Failed to load workspace</h2>
            <p>{workspace.loadError}</p>
          </div>
        ) : workspace.loading ? (
          <div className="empty-state">
            <p>Loading workspace...</p>
          </div>
        ) : workspace.view === 'hierarchy' ? (
          <HierarchyDrillView
            features={workspace.tree.features}
            standaloneTasks={workspace.tree.standaloneTasks}
            hasFilters={workspace.hasFilters}
            drillLevel={workspace.drillLevel}
            activeFeature={activeFeature}
            activePbi={activePbi}
            dragging={dragging}
            dropTarget={dropTarget}
            isExpanded={isExpanded}
            renderExpanded={renderExpanded}
            onAddFeature={() => openCreateDrawer('feature')}
            onAddPbi={(featureId) => openCreateDrawer('pbi', { feature_id: featureId })}
            onAddTask={(pbiId) => openCreateDrawer('task', { pbi_id: pbiId })}
            onDrillFeature={controller.drillIntoFeature}
            onDrillPbi={controller.drillIntoPbi}
            onDrillBack={controller.drillBackTo}
            onToggleExpand={controller.toggleTileExpanded}
            onStatusChange={(kind, item, status) =>
              void controller.changeItemStatus(kind, item.id, status, item.key)
            }
            onToggleTaskDone={(task) =>
              void controller.changeItemStatus(
                'task',
                task.id,
                task.status === 'done' ? 'todo' : 'done',
                task.key
              )
            }
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDragEnd={handleDragEnd}
            onDrop={handleDrop}
          />
        ) : (
          <>
            <TaskBoardView
              tasks={boardTasks}
              sessionsByTaskId={agentSessions.sessionsByTaskId}
              onSelectTask={(task, initialTab = 'terminal') =>
                setModalState({ taskId: String(task.id), initialTab })
              }
              onStatusChange={(task, status) =>
                void controller.changeItemStatus('task', task.id, status, task.key)
              }
            />

            {selectedTask && modalState && (
              <AgentTerminalModal
                key={`${selectedTask.id}-${modalState.initialTab}`}
                task={selectedTask}
                session={agentSessions.sessionsByTaskId[String(selectedTask.id)]}
                client={agentSessions.client}
                initialTab={modalState.initialTab}
                features={workspace.tree.features}
                fieldOptions={workspace.fieldOptions}
                onLoadLiveStatusOptions={controller.loadLiveStatusOptions}
                onOptionQuery={(field, q) => void controller.loadFieldOptions(field, q)}
                onStatusChange={(status) =>
                  void controller.changeItemStatus(
                    'task',
                    selectedTask.id,
                    status,
                    selectedTask.key
                  )
                }
                onSaveDetails={async (payload) => {
                  await controller.updateItem('task', selectedTask.id, payload, selectedTask.key);
                }}
                onDeleteTask={async () => {
                  const deleted = await handleDeleteWithConfirm('task', selectedTask);
                  if (deleted) setModalState(null);
                }}
                onStartSession={(opts) => agentSessions.startSession(selectedTask.id, opts)}
                onStopSession={() => agentSessions.stopSession(selectedTask.id)}
                onClose={() => setModalState(null)}
              />
            )}
          </>
        )}
      </main>

      <CreateDrawer
        open={drawer !== null}
        kind={drawer?.kind ?? null}
        values={drawerValues}
        features={workspace.tree.features}
        fieldOptions={workspace.fieldOptions}
        error={drawerError}
        saving={drawerSaving}
        onFieldChange={(name, value) => setDrawerValues((prev) => ({ ...prev, [name]: value }))}
        onOptionQuery={(field, q) => void controller.loadFieldOptions(field, q)}
        onSubmit={(e) => void handleDrawerSubmit(e)}
        onClose={() => setDrawer(null)}
      />

      <ToastStack toasts={toasts} />
    </div>
  );
}

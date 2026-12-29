import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  createWorkItem,
  deleteWorkItem,
  fetchFieldOptions,
  fetchWorkspaceTree,
  updateWorkItem,
} from '../api/client';
import {
  createWorkspaceController,
  type WorkspaceHistory,
  type WorkspaceTransport,
} from '../workspace';

const browserTransport: WorkspaceTransport = {
  fetchTree: (filters, options) => fetchWorkspaceTree(filters, options),
  fetchOptions: (field, query, options) => fetchFieldOptions(field, query, options),
  createItem: (kind, payload) => createWorkItem(kind, payload),
  updateItem: (kind, id, payload) => updateWorkItem(kind, id, payload),
  deleteItem: (kind, id) => deleteWorkItem(kind, id),
};

const browserHistory: WorkspaceHistory = {
  getSearch: () => window.location.search,
  replaceSearch: (search) => {
    window.history.replaceState(null, '', `${window.location.pathname}${search}`);
  },
};

interface UseWorkspaceOptions {
  showToast: (message: string, isError?: boolean) => void;
}

export function useWorkspace({ showToast }: UseWorkspaceOptions) {
  const controller = useMemo(
    () =>
      createWorkspaceController({
        transport: browserTransport,
        history: browserHistory,
      }),
    []
  );

  useEffect(() => {
    controller.setToastHandler(showToast);
  }, [controller, showToast]);

  useEffect(() => controller.start(), [controller]);

  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  return {
    ...state,
    controller,
  };
}

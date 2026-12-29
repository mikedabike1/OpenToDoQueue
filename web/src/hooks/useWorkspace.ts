import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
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
  const toastRef = useRef(showToast);
  useEffect(() => {
    toastRef.current = showToast;
  }, [showToast]);

  const controller = useMemo(
    () =>
      createWorkspaceController({
        transport: browserTransport,
        history: browserHistory,
        onToast: (message, isError) => toastRef.current(message, isError),
      }),
    []
  );

  useEffect(() => controller.start(), [controller]);

  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  return {
    ...state,
    controller,
  };
}

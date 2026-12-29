import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  fetchAgentSessions,
  resizeAgentSession,
  sendAgentInput,
  startAgentSession,
  stopAgentSession,
} from '../api/client';
import {
  createAgentSessionClient,
  type AgentEventStream,
  type AgentTransport,
} from '../agent-client';

const browserTransport: AgentTransport = {
  fetchSessions: () => fetchAgentSessions(),
  startSession: (taskId, options) => startAgentSession(taskId, options),
  stopSession: (taskId) => stopAgentSession(taskId),
  sendInput: (taskId, data) => sendAgentInput(taskId, data),
  resizeSession: (taskId, cols, rows) => resizeAgentSession(taskId, cols, rows),
};

function openBrowserEventSource(url: string): AgentEventStream {
  const source = new EventSource(url);
  return {
    addEventListener: (type, listener) => {
      source.addEventListener(type, (evt) => listener(evt as MessageEvent));
    },
    close: () => source.close(),
  };
}

export function useAgentSessions() {
  const client = useMemo(
    () =>
      createAgentSessionClient({
        transport: browserTransport,
        openStream: openBrowserEventSource,
      }),
    []
  );

  useEffect(() => client.start(), [client]);

  const state = useSyncExternalStore(client.subscribe, client.getSnapshot);

  return {
    sessionsByTaskId: state.sessionsByTaskId,
    client,
    startSession: client.startSession,
    stopSession: client.stopSession,
  };
}

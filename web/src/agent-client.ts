import { isAgentStageStatus } from './logic/constants.ts';
import type {
  AgentSessionSnapshot,
  AgentSessionSummary,
  TaskStatus,
} from './types/domain.ts';

export interface AgentTransport {
  fetchSessions(): Promise<AgentSessionSummary[]>;
  startSession(
    taskId: number | string,
    options?: { forceFresh?: boolean; stage?: TaskStatus }
  ): Promise<AgentSessionSummary>;
  stopSession(taskId: number | string): Promise<AgentSessionSummary | null>;
  sendInput(taskId: number | string, data: string): Promise<unknown>;
  resizeSession(taskId: number | string, cols: number, rows: number): Promise<unknown>;
}

export interface AgentEventStream {
  addEventListener(type: string, listener: (event: { data: string }) => void): void;
  close(): void;
}

export interface AgentClientState {
  sessionsByTaskId: Record<string, AgentSessionSummary>;
}

export interface AgentSessionClientOptions {
  transport: AgentTransport;
  openStream: (url: string) => AgentEventStream;
}

interface TaskStreamEntry {
  buffer: string;
  source: AgentEventStream | null;
  refCount: number;
  autoStarted: boolean;
  hasSnapshot: boolean;
  inputQueue: string;
  flushing: boolean;
  outputListeners: Set<(chunk: string) => void>;
  snapshotListeners: Set<(snap: AgentSessionSnapshot) => void>;
}

function createEmptyEntry(): TaskStreamEntry {
  return {
    buffer: '',
    source: null,
    refCount: 0,
    autoStarted: false,
    hasSnapshot: false,
    inputQueue: '',
    flushing: false,
    outputListeners: new Set(),
    snapshotListeners: new Set(),
  };
}

function safeParse<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function createAgentSessionClient({ transport, openStream }: AgentSessionClientOptions) {
  let state: AgentClientState = { sessionsByTaskId: {} };
  const listeners = new Set<() => void>();
  const taskStreams = new Map<string, TaskStreamEntry>();
  let boardSource: AgentEventStream | null = null;

  function emit() {
    for (const listener of listeners) listener();
  }

  function setSessionsMap(next: Record<string, AgentSessionSummary>) {
    state = { sessionsByTaskId: next };
    emit();
  }

  function upsertSession(session: AgentSessionSummary | null | undefined) {
    if (!session) return;
    setSessionsMap({
      ...state.sessionsByTaskId,
      [String(session.taskId)]: session,
    });
  }

  function removeSession(taskId: string) {
    if (!(taskId in state.sessionsByTaskId)) return;
    const copy = { ...state.sessionsByTaskId };
    delete copy[taskId];
    setSessionsMap(copy);
  }

  function applySessionList(list: AgentSessionSummary[]) {
    const next: Record<string, AgentSessionSummary> = {};
    for (const s of list) {
      next[String(s.taskId)] = s;
    }
    setSessionsMap(next);
  }

  function getOrCreateEntry(taskId: string): TaskStreamEntry {
    let entry = taskStreams.get(taskId);
    if (!entry) {
      entry = createEmptyEntry();
      taskStreams.set(taskId, entry);
    }
    return entry;
  }

  function start() {
    let cancelled = false;

    void transport
      .fetchSessions()
      .then((list) => {
        if (!cancelled) applySessionList(list);
      })
      .catch(() => {
        // Ignore initial fetch errors while workspace initializes
      });

    const source = openStream('/api/agent/events');
    boardSource = source;

    source.addEventListener('init', (event) => {
      const payload = safeParse<{ sessions?: AgentSessionSummary[] }>(event.data);
      if (!cancelled && payload?.sessions) applySessionList(payload.sessions);
    });

    source.addEventListener('session_updated', (event) => {
      const payload = safeParse<{ session?: AgentSessionSummary }>(event.data);
      if (!cancelled && payload?.session) upsertSession(payload.session);
    });

    source.addEventListener('session_removed', (event) => {
      const payload = safeParse<{ taskId?: string }>(event.data);
      if (!cancelled && payload?.taskId) removeSession(String(payload.taskId));
    });

    return () => {
      cancelled = true;
      source.close();
      if (boardSource === source) boardSource = null;
      for (const entry of taskStreams.values()) {
        entry.source?.close();
        entry.source = null;
      }
      taskStreams.clear();
    };
  }

  async function startSession(
    taskId: number | string,
    options: { forceFresh?: boolean; stage?: TaskStatus } = {}
  ): Promise<AgentSessionSummary> {
    const session = await transport.startSession(taskId, options);
    upsertSession(session);
    return session;
  }

  async function stopSession(taskId: number | string): Promise<AgentSessionSummary | null> {
    const session = await transport.stopSession(taskId);
    upsertSession(session);
    return session;
  }

  async function resizeSession(taskId: number | string, cols: number, rows: number) {
    if (cols < 10 || rows < 5) return;
    await transport.resizeSession(taskId, cols, rows);
  }

  function enqueueInput(taskId: number | string, chunk: string) {
    const key = String(taskId);
    const entry = getOrCreateEntry(key);
    entry.inputQueue += chunk;
    if (entry.flushing) return;
    entry.flushing = true;

    const drain = async () => {
      while (entry.inputQueue.length > 0) {
        const payload = entry.inputQueue;
        entry.inputQueue = '';
        try {
          await transport.sendInput(taskId, payload);
        } catch {
          // Ignore transient write error if session exited
        }
      }
      entry.flushing = false;
    };
    void drain();
  }

  /**
   * Retains the per-task SSE stream independently of whether the xterm view is mounted.
   * Switching between Terminal and Ticket Details tabs keeps the stream alive.
   */
  function retainTaskStream(taskId: number | string, taskStatus?: TaskStatus): () => void {
    const key = String(taskId);
    const entry = getOrCreateEntry(key);
    entry.refCount += 1;

    if (!entry.source) {
      const url = `/api/agent/sessions/${encodeURIComponent(key)}/stream`;
      const source = openStream(url);
      entry.source = source;

      source.addEventListener('snapshot', (event) => {
        const snap = safeParse<AgentSessionSnapshot>(event.data);
        if (!snap) return;
        entry.buffer = snap.buffer ?? '';
        entry.hasSnapshot = true;
        if (snap.session) upsertSession(snap.session);

        for (const listener of entry.snapshotListeners) {
          listener({ session: snap.session ?? null, buffer: entry.buffer });
        }

        if (
          !snap.session &&
          !snap.buffer &&
          !entry.autoStarted &&
          taskStatus &&
          isAgentStageStatus(taskStatus)
        ) {
          entry.autoStarted = true;
          void startSession(taskId, { stage: taskStatus }).catch(() => {
            // Surface errors via subsequent board state or manual retry
          });
        }
      });

      source.addEventListener('output', (event) => {
        const payload = safeParse<{ data?: string }>(event.data);
        if (!payload?.data) return;
        entry.buffer += payload.data;
        for (const listener of entry.outputListeners) {
          listener(payload.data);
        }
      });

      source.addEventListener('state', (event) => {
        const payload = safeParse<{ session?: AgentSessionSummary }>(event.data);
        if (payload?.session) upsertSession(payload.session);
      });
    }

    return () => {
      entry.refCount = Math.max(0, entry.refCount - 1);
      if (entry.refCount === 0 && entry.source) {
        entry.source.close();
        entry.source = null;
        entry.hasSnapshot = false;
        entry.autoStarted = false;
      }
    };
  }

  /**
   * Attaches a terminal surface to a task's stream. Replays the current snapshot/buffer
   * immediately so re-mounting after a tab switch never loses output or triggers reconnects.
   */
  function attachTerminal(
    taskId: number | string,
    handlers: {
      onSnapshot: (snap: AgentSessionSnapshot) => void;
      onOutput: (chunk: string) => void;
    }
  ): () => void {
    const key = String(taskId);
    const entry = getOrCreateEntry(key);
    entry.snapshotListeners.add(handlers.onSnapshot);
    entry.outputListeners.add(handlers.onOutput);

    if (entry.hasSnapshot) {
      handlers.onSnapshot({
        session: state.sessionsByTaskId[key] ?? null,
        buffer: entry.buffer,
      });
    }

    return () => {
      entry.snapshotListeners.delete(handlers.onSnapshot);
      entry.outputListeners.delete(handlers.onOutput);
    };
  }

  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    startSession,
    stopSession,
    resizeSession,
    enqueueInput,
    retainTaskStream,
    attachTerminal,
  };
}

export type AgentSessionClient = ReturnType<typeof createAgentSessionClient>;

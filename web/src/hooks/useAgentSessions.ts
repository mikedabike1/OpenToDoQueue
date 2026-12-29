import { useCallback, useEffect, useState } from 'react';
import { fetchAgentSessions, startAgentSession, stopAgentSession } from '../api/client';
import type { AgentSessionSummary, TaskStatus } from '../types/domain';

export function useAgentSessions() {
  const [sessionsByTaskId, setSessionsByTaskId] = useState<Record<string, AgentSessionSummary>>({});

  const applySessionList = useCallback((list: AgentSessionSummary[]) => {
    const next: Record<string, AgentSessionSummary> = {};
    for (const s of list) {
      next[String(s.taskId)] = s;
    }
    setSessionsByTaskId(next);
  }, []);

  useEffect(() => {
    let cancelled = false;

    void fetchAgentSessions()
      .then((list) => {
        if (!cancelled) applySessionList(list);
      })
      .catch(() => {
        // Ignore initial fetch errors while workspace initializes
      });

    const source = new EventSource('/api/agent/events');

    source.addEventListener('init', (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent).data) as {
          sessions?: AgentSessionSummary[];
        };
        if (!cancelled && payload.sessions) {
          applySessionList(payload.sessions);
        }
      } catch {
        // Ignore malformed payload
      }
    });

    source.addEventListener('session_updated', (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent).data) as {
          session?: AgentSessionSummary;
        };
        if (!cancelled && payload.session) {
          const session = payload.session;
          setSessionsByTaskId((prev) => ({
            ...prev,
            [String(session.taskId)]: session,
          }));
        }
      } catch {
        // Ignore malformed payload
      }
    });

    source.addEventListener('session_removed', (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent).data) as { taskId?: string };
        if (!cancelled && payload.taskId) {
          setSessionsByTaskId((prev) => {
            const copy = { ...prev };
            delete copy[String(payload.taskId)];
            return copy;
          });
        }
      } catch {
        // Ignore malformed payload
      }
    });

    return () => {
      cancelled = true;
      source.close();
    };
  }, [applySessionList]);

  const startSession = useCallback(
    async (taskId: number | string, options: { forceFresh?: boolean; stage?: TaskStatus } = {}) => {
      const session = await startAgentSession(taskId, options);
      setSessionsByTaskId((prev) => ({
        ...prev,
        [String(session.taskId)]: session,
      }));
      return session;
    },
    []
  );

  const stopSession = useCallback(async (taskId: number | string) => {
    const session = await stopAgentSession(taskId);
    if (session) {
      setSessionsByTaskId((prev) => ({
        ...prev,
        [String(session.taskId)]: session,
      }));
    }
    return session;
  }, []);

  return {
    sessionsByTaskId,
    startSession,
    stopSession,
  };
}

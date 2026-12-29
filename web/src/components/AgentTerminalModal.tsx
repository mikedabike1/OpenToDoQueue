import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'react';
import type { AgentSessionClient } from '../agent-client';
import { isAgentStageStatus } from '../logic/constants';
import type {
  AnyStatus,
  AgentSessionSummary,
  Feature,
  FieldOption,
  TaskStatus,
  TaskWithContext,
} from '../types/domain';
import { InlineFullEditor } from './InlineFullEditor';
import { StatusSelect } from './MetaBadges';

interface AgentTerminalModalProps {
  task: TaskWithContext;
  session?: AgentSessionSummary;
  client: AgentSessionClient;
  initialTab?: 'terminal' | 'details';
  features: Feature[];
  fieldOptions: Record<string, FieldOption[]>;
  onLoadLiveStatusOptions: (kind: 'feature' | 'pbi' | 'task', key: string) => Promise<FieldOption[]>;
  onOptionQuery: (field: 'assignee' | 'team' | 'iteration', query: string) => void;
  onStatusChange: (status: AnyStatus) => void;
  onSaveDetails: (payload: Record<string, unknown>) => Promise<void>;
  onDeleteTask: () => Promise<void>;
  onStartSession: (options?: {
    forceFresh?: boolean;
    stage?: TaskStatus;
  }) => Promise<AgentSessionSummary>;
  onStopSession: () => Promise<AgentSessionSummary | null>;
  onClose: () => void;
}

function stateBadgeText(session: AgentSessionSummary | null | undefined): string {
  if (!session) return 'No Session';
  switch (session.state) {
    case 'completed':
      return 'Completed';
    case 'needs_input':
      return 'Needs Feedback / Permission';
    case 'error':
      return 'Error';
    case 'running':
      return 'Running';
    default:
      return 'Stopped';
  }
}

export function AgentTerminalModal({
  task,
  session,
  client,
  initialTab = 'terminal',
  features,
  fieldOptions,
  onLoadLiveStatusOptions,
  onOptionQuery,
  onStatusChange,
  onSaveDetails,
  onDeleteTask,
  onStartSession,
  onStopSession,
  onClose,
}: AgentTerminalModalProps) {
  const [activeTab, setActiveTab] = useState<'terminal' | 'details'>(initialTab);
  const [busyAction, setBusyAction] = useState(false);

  const termContainerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.activeElement?.closest('.xterm')) {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Keep per-task SSE stream open while the modal is mounted, independent of activeTab.
  useEffect(() => {
    return client.retainTaskStream(task.id, task.status);
  }, [client, task.id, task.status]);

  useEffect(() => {
    if (activeTab !== 'terminal') return;
    const container = termContainerRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      convertEol: false,
      scrollback: 5000,
      fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, monospace",
      fontSize: 13,
      lineHeight: 1.35,
      theme: {
        background: '#0d1117',
        foreground: '#e6edf3',
        cursor: '#58a6ff',
        selectionBackground: 'rgba(88, 166, 255, 0.28)',
        black: '#0d1117',
        red: '#ff7b72',
        green: '#3fb950',
        yellow: '#d29922',
        blue: '#58a6ff',
        magenta: '#bc8cff',
        cyan: '#39c5cf',
        white: '#e6edf3',
        brightBlack: '#6e7681',
        brightRed: '#ffa198',
        brightGreen: '#56d364',
        brightYellow: '#e3b341',
        brightBlue: '#79c0ff',
        brightMagenta: '#d2a8ff',
        brightCyan: '#56d4dd',
        brightWhite: '#ffffff',
      },
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);
    fitAddon.fit();
    term.focus();

    terminalRef.current = term;
    fitAddonRef.current = fitAddon;

    const syncSize = () => {
      try {
        fitAddon.fit();
        void client.resizeSession(task.id, term.cols, term.rows).catch(() => {});
      } catch {
        // Ignore fit before layout settles
      }
    };

    const dataDisposable = term.onData((data) => {
      client.enqueueInput(task.id, data);
    });

    let resizeTimer: number | null = null;
    const observer = new ResizeObserver(() => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(syncSize, 60);
    });
    observer.observe(container);

    const detach = client.attachTerminal(task.id, {
      onSnapshot: (snap) => {
        term.reset();
        if (snap.buffer) {
          term.write(snap.buffer);
        } else if (!snap.session) {
          term.writeln('\x1b[2mNo agent session has been started for this ticket yet.\x1b[0m');
          term.writeln(
            '\x1b[2mMove the ticket to In Planning, Implementation, or Ready for Review (or click Start Session above).\x1b[0m'
          );
        }
        syncSize();
      },
      onOutput: (chunk) => {
        term.write(chunk);
      },
    });

    return () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      observer.disconnect();
      detach();
      dataDisposable.dispose();
      term.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
    };
  }, [activeTab, client, task.id]);

  const handleRestart = async (forceFresh: boolean) => {
    setBusyAction(true);
    try {
      const stage = isAgentStageStatus(task.status) ? task.status : 'implementation';
      await onStartSession({ forceFresh, stage });
      terminalRef.current?.focus();
    } finally {
      setBusyAction(false);
    }
  };

  const handleStop = async () => {
    setBusyAction(true);
    try {
      await onStopSession();
    } finally {
      setBusyAction(false);
    }
  };

  const sendQuickResponse = (payload: string) => {
    client.enqueueInput(task.id, payload);
    terminalRef.current?.focus();
  };

  const currentState = session?.state ?? 'none';

  return (
    <div className="terminal-modal-backdrop" onClick={onClose}>
      <section
        className={`terminal-modal state-${currentState}`}
        role="dialog"
        aria-modal="true"
        aria-label={`Agent terminal for ${task.key}`}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="terminal-modal-header">
          <div className="terminal-modal-title-group">
            <div className="terminal-modal-badges">
              <span className="key-badge key-task">{task.key}</span>
              <StatusSelect kind="task" value={task.status} onChange={onStatusChange} />
              <span className={`session-pill session-pill-${currentState}`}>
                <span className="session-dot" aria-hidden="true" />
                {stateBadgeText(session)}
              </span>
              {session?.sessionName && (
                <span className="meta-pill" title="Agent session name">
                  {session.sessionName}
                </span>
              )}
            </div>
            <h2 className="terminal-modal-title">{task.title}</h2>
            <div className="terminal-modal-parent">{task.parentLabel}</div>
          </div>

          <div className="terminal-modal-controls">
            <div className="terminal-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'terminal'}
                className={`terminal-tab-btn${activeTab === 'terminal' ? ' active' : ''}`}
                onClick={() => setActiveTab('terminal')}
              >
                Agent Terminal
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'details'}
                className={`terminal-tab-btn${activeTab === 'details' ? ' active' : ''}`}
                onClick={() => setActiveTab('details')}
              >
                Ticket Details
              </button>
            </div>

            {activeTab === 'terminal' && (
              <div className="terminal-action-btns">
                {session?.active ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    disabled={busyAction}
                    onClick={() => void handleStop()}
                  >
                    Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    disabled={busyAction}
                    onClick={() => void handleRestart(false)}
                  >
                    {session ? 'Resume Session' : 'Start Session'}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={busyAction}
                  title="Start a brand-new agent session for this stage"
                  onClick={() => void handleRestart(true)}
                >
                  New Session
                </button>
              </div>
            )}

            <button type="button" className="icon-btn" aria-label="Close modal" onClick={onClose}>
              ✕
            </button>
          </div>
        </header>

        {activeTab === 'terminal' ? (
          <div className="terminal-modal-body">
            {session?.state === 'needs_input' && (
              <div className="terminal-banner banner-needs-input" role="status">
                <div className="terminal-banner-text">
                  <strong>Action required:</strong>{' '}
                  {session.reason ||
                    'Agent needs your permission or feedback in the terminal below.'}
                </div>
                <div className="terminal-banner-actions">
                  <button
                    type="button"
                    className="btn btn-xs banner-btn-warn"
                    onClick={() => sendQuickResponse('\r')}
                  >
                    Send Enter
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs banner-btn-warn"
                    onClick={() => sendQuickResponse('y\r')}
                  >
                    Approve (y)
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs banner-btn-neutral"
                    onClick={() => sendQuickResponse('n\r')}
                  >
                    Decline (n)
                  </button>
                </div>
              </div>
            )}

            {session?.state === 'completed' && (
              <div className="terminal-banner banner-completed" role="status">
                <div className="terminal-banner-text">
                  <strong>Stage completed:</strong>{' '}
                  {session.reason || 'Agent finished the current workflow turn.'}
                </div>
              </div>
            )}

            {session?.state === 'error' && (
              <div className="terminal-banner banner-error" role="alert">
                <div className="terminal-banner-text">
                  <strong>Session error:</strong>{' '}
                  {session.reason || 'Agent encountered an error.'}
                </div>
                <div className="terminal-banner-actions">
                  <button
                    type="button"
                    className="btn btn-danger btn-xs"
                    disabled={busyAction}
                    onClick={() => void handleRestart(false)}
                  >
                    Retry Session
                  </button>
                </div>
              </div>
            )}

            <div
              ref={termContainerRef}
              className="xterm-host"
              onClick={() => terminalRef.current?.focus()}
            />
          </div>
        ) : (
          <div className="terminal-details-body">
            <InlineFullEditor
              kind="task"
              item={task}
              features={features}
              fieldOptions={fieldOptions}
              onLoadLiveStatusOptions={onLoadLiveStatusOptions}
              onOptionQuery={onOptionQuery}
              onSave={async (payload) => {
                await onSaveDetails(payload);
                onClose();
              }}
              onDelete={onDeleteTask}
              onCancel={onClose}
            />
          </div>
        )}
      </section>
    </div>
  );
}

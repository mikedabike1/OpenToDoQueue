import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { AGENT_CONFIG, resolveAgentProvider } from '../config.js';
import { nowIso } from '../db.js';
import { detectIdleSignal, detectImmediateSignal, isMissingResumedSession } from './detector.js';
import {
  buildAgentLaunchSpec,
  buildStagePrompt,
  isAgentStage,
  sanitizeSessionName,
} from './prompts.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PTY_BRIDGE_PATH = path.join(__dirname, 'pty-bridge.py');

const MAX_BUFFER_CHARS = 262_144;
const MAX_TURN_CHARS = 8_192;
const DEFAULT_IDLE_MS = 2_200;

const SESSION_TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS agent_task_sessions (
    task_id      TEXT PRIMARY KEY,
    session_name TEXT NOT NULL,
    stage        TEXT NOT NULL,
    has_history  INTEGER NOT NULL DEFAULT 0,
    updated_at   TEXT NOT NULL
  );
`;

function openSessionStore(sessionDbPath) {
  if (!sessionDbPath) return null;
  if (sessionDbPath !== ':memory:') {
    // sessionDbPath comes from server configuration, not untrusted HTTP input.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    fs.mkdirSync(path.dirname(sessionDbPath), { recursive: true });
  }
  const db = new DatabaseSync(sessionDbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SESSION_TABLE_DDL);
  return db;
}

function trimTail(text, maxLen) {
  return text.length > maxLen ? text.slice(text.length - maxLen) : text;
}

/**
 * Resolves the HOME directory for spawned agent CLI processes.
 * When a non-root process (e.g. under supervisord) inherits HOME=/root or has no HOME,
 * falls back to the OS user's real home directory from /etc/passwd.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {() => number | undefined} [getUid]
 * @param {() => { homedir: string }} [getUserInfo]
 * @returns {string | undefined}
 */
export function resolveAgentHome(
  env = process.env,
  getUid = typeof process.getuid === 'function' ? () => process.getuid?.() : () => undefined,
  getUserInfo = () => os.userInfo()
) {
  const currentHome = (env.HOME ?? '').trim();
  const uid = getUid();
  if (uid !== undefined && uid !== 0 && (!currentHome || currentHome === '/root')) {
    try {
      const realHome = getUserInfo().homedir;
      if (realHome && realHome !== '/root') {
        return realHome;
      }
    } catch {
      // Fall back to existing HOME if passwd lookup fails.
    }
  }
  return currentHome || undefined;
}

function defaultSpawnPty({ bin, args, cwd, cols = 120, rows = 36, env = {} }) {
  const resolvedHome = resolveAgentHome(process.env);
  const child = spawn('python3', ['-u', PTY_BRIDGE_PATH, bin, ...args], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ...(resolvedHome ? { HOME: resolvedHome } : {}),
      PTY_COLS: String(cols),
      PTY_ROWS: String(rows),
      ...env,
    },
  });

  return {
    pid: child.pid ?? null,
    stdout: child.stdio[1],
    stderr: child.stdio[2],
    write(data) {
      const stdin = /** @type {any} */ (child.stdio[0]);
      if (stdin && !stdin.destroyed) {
        stdin.write(data);
      }
    },
    resize(nextCols, nextRows) {
      const ctrl = /** @type {any} */ (child.stdio[3]);
      if (ctrl && !ctrl.destroyed) {
        ctrl.write(`${JSON.stringify({ cols: nextCols, rows: nextRows })}\n`);
      }
    },
    kill(signal = 'SIGTERM') {
      try {
        child.kill(/** @type {any} */ (signal));
      } catch {
        // Ignore already-exited child
      }
    },
    onExit(cb) {
      child.on('close', (code, signal) => cb(code ?? (signal ? 1 : 0), signal));
      child.on('error', (err) => cb(127, null, err));
    },
  };
}

function toPublicSession(entry) {
  if (!entry) return null;
  return {
    taskId: entry.taskId,
    taskKey: entry.taskKey,
    taskTitle: entry.taskTitle,
    stage: entry.stage,
    sessionName: entry.sessionName,
    state: entry.state,
    reason: entry.reason,
    active: entry.active,
    pid: entry.pid,
    exitCode: entry.exitCode,
    command: entry.commandPreview,
    startedAt: entry.startedAt,
    updatedAt: entry.updatedAt,
  };
}

function isQuickMenuResponse(data) {
  return data.includes('\r') || data.includes('\n') || /^[123yYnN]$/.test(data);
}

export class AgentSessionManager {
  /**
   * @param {{
   *   db?: any,
   *   sessionDb?: any,
   *   sessionDbPath?: string | null,
   *   resolveParentContext?: (task: any) => Promise<Record<string, any>>,
   *   provider?: 'antigravity' | 'gemini' | 'claude',
   *   bin?: string,
   *   workdir?: string,
   *   extraArgs?: string[],
   *   idleMs?: number,
   *   spawnPty?: any
   * }} [options]
   */
  constructor({
    db = null,
    sessionDb = null,
    sessionDbPath = null,
    resolveParentContext = async () => ({}),
    provider = undefined,
    bin = AGENT_CONFIG.bin,
    workdir = AGENT_CONFIG.workdir,
    extraArgs = AGENT_CONFIG.extraArgs,
    idleMs = DEFAULT_IDLE_MS,
    spawnPty = defaultSpawnPty,
  } = {}) {
    const providedDb = sessionDb ?? db;
    this.ownsDb = !providedDb && Boolean(sessionDbPath);
    this.db = providedDb ?? openSessionStore(sessionDbPath);
    if (this.db) {
      try {
        this.db.exec(SESSION_TABLE_DDL);
      } catch {
        // Ignore if closed or read-only custom store
      }
    }

    this.resolveParentContext = resolveParentContext;
    this.bin = bin;
    this.provider = provider
      ? resolveAgentProvider(provider, bin)
      : bin === AGENT_CONFIG.bin
        ? AGENT_CONFIG.provider
        : resolveAgentProvider(undefined, bin);
    this.workdir = workdir;
    this.extraArgs = extraArgs;
    this.idleMs = idleMs;
    this.spawnPty = spawnPty;

    this.sessions = new Map();
    this.boardListeners = new Set();
    this.taskListeners = new Map();
    this.openSseResponses = new Set();
    this.loadPersistedMetadata();
  }

  registerSseResponse(res) {
    this.openSseResponses.add(res);
    return () => {
      this.openSseResponses.delete(res);
    };
  }

  closeSseStreams() {
    for (const res of this.openSseResponses) {
      try {
        res.end();
      } catch {
        // Ignore already-closed stream
      }
    }
    this.openSseResponses.clear();
  }

  loadPersistedMetadata() {
    if (!this.db) return;
    try {
      const rows = this.db.prepare('SELECT * FROM agent_task_sessions').all();
      for (const row of rows) {
        this.sessions.set(String(row.task_id), {
          taskId: String(row.task_id),
          taskKey: '',
          taskTitle: '',
          stage: row.stage,
          sessionName: row.session_name,
          hasHistory: Boolean(row.has_history),
          state: 'stopped',
          reason: 'Previous session saved; click Restart or move stage to resume.',
          active: false,
          pid: null,
          exitCode: null,
          commandPreview: '',
          buffer: '',
          turnOutput: '',
          startedAt: row.updated_at,
          updatedAt: row.updated_at,
          handle: null,
          idleTimer: null,
          stopIntent: null,
          usedResume: false,
          retriedFresh: false,
          typingDraft: false,
        });
      }
    } catch {
      // Ignore if table not present on custom non-sqlite adapter
    }
  }

  persistMetadata(entry) {
    if (!this.db) return;
    try {
      this.db
        .prepare(
          `INSERT INTO agent_task_sessions (task_id, session_name, stage, has_history, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(task_id) DO UPDATE SET
             session_name = excluded.session_name,
             stage = excluded.stage,
             has_history = excluded.has_history,
             updated_at = excluded.updated_at`
        )
        .run(
          entry.taskId,
          entry.sessionName,
          entry.stage,
          entry.hasHistory ? 1 : 0,
          entry.updatedAt
        );
    } catch {
      // Ignore DB persistence errors if DB closed during shutdown
    }
  }

  deletePersistedMetadata(taskId) {
    if (!this.db) return;
    try {
      this.db.prepare('DELETE FROM agent_task_sessions WHERE task_id = ?').run(String(taskId));
    } catch {
      // Ignore if closed
    }
  }

  listSessions() {
    const list = [];
    for (const entry of this.sessions.values()) {
      if (entry.commandPreview || entry.active || entry.state !== 'stopped') {
        list.push(toPublicSession(entry));
      }
    }
    return list;
  }

  getSession(taskId) {
    return toPublicSession(this.sessions.get(String(taskId)) ?? null);
  }

  getSessionSnapshot(taskId) {
    const entry = this.sessions.get(String(taskId)) ?? null;
    return {
      session: toPublicSession(entry),
      buffer: entry?.buffer ?? '',
    };
  }

  subscribeBoardEvents(listener) {
    this.boardListeners.add(listener);
    return () => this.boardListeners.delete(listener);
  }

  subscribeTaskStream(taskId, listener) {
    const key = String(taskId);
    if (!this.taskListeners.has(key)) {
      this.taskListeners.set(key, new Set());
    }
    const set = this.taskListeners.get(key);
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.taskListeners.delete(key);
    };
  }

  emitBoardUpdate(entry) {
    const summary = toPublicSession(entry);
    for (const listener of this.boardListeners) {
      listener({ type: 'session_updated', session: summary });
    }
    const taskSet = this.taskListeners.get(entry.taskId);
    if (taskSet) {
      for (const listener of taskSet) {
        listener({ type: 'state', session: summary });
      }
    }
  }

  emitTaskOutput(taskId, chunk) {
    const taskSet = this.taskListeners.get(String(taskId));
    if (!taskSet) return;
    for (const listener of taskSet) {
      listener({ type: 'output', data: chunk });
    }
  }

  clearIdleTimer(entry) {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  scheduleIdleCheck(entry) {
    this.clearIdleTimer(entry);
    if (!entry.active || entry.typingDraft) return;

    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null;
      if (!entry.active || entry.typingDraft) return;
      const signal = detectIdleSignal(entry.turnOutput);
      if (!signal) return;
      if (signal.state === 'completed') entry.hasHistory = true;
      this.transitionEntryState(entry, signal.state, signal.reason);
    }, this.idleMs);

    if (typeof entry.idleTimer.unref === 'function') {
      entry.idleTimer.unref();
    }
  }

  transitionEntryState(entry, nextState, reason = '') {
    const changed = entry.state !== nextState || entry.reason !== reason;
    entry.state = nextState;
    entry.reason = reason;
    entry.updatedAt = nowIso();
    this.persistMetadata(entry);
    if (changed) this.emitBoardUpdate(entry);
  }

  appendOutput(entry, rawChunk) {
    const text = typeof rawChunk === 'string' ? rawChunk : rawChunk.toString('utf8');
    if (!text) return;

    entry.buffer = trimTail(entry.buffer + text, MAX_BUFFER_CHARS);
    entry.turnOutput = trimTail(entry.turnOutput + text, MAX_TURN_CHARS);
    entry.updatedAt = nowIso();
    this.emitTaskOutput(entry.taskId, text);

    const immediate = detectImmediateSignal(entry.turnOutput);
    if (immediate) {
      this.clearIdleTimer(entry);
      this.transitionEntryState(entry, immediate.state, immediate.reason);
      return;
    }

    if (entry.active && entry.state === 'running') {
      this.scheduleIdleCheck(entry);
    }
  }

  terminateActiveHandle(entry, intent) {
    this.clearIdleTimer(entry);
    if (!entry.handle || !entry.active) return;
    entry.stopIntent = intent;
    entry.handle.kill('SIGTERM');
    entry.handle = null;
    entry.active = false;
  }

  startSession(task, { stage = task.status, forceFresh = false, parentContext = {} } = {}) {
    const taskId = String(task.id);
    const existing = this.sessions.get(taskId) ?? null;
    const canResume = Boolean(
      !forceFresh && existing && existing.hasHistory && existing.sessionName
    );

    if (existing) {
      this.terminateActiveHandle(existing, 'stage_switch');
    }

    const shortSuffix = crypto.randomBytes(2).toString('hex');
    const sessionName = canResume
      ? existing.sessionName
      : sanitizeSessionName(task.key || `TSK-${taskId}`, shortSuffix);

    const prompt = buildStagePrompt(task, stage, { resume: canResume, parentContext });
    const launchSpec = buildAgentLaunchSpec({
      provider: this.provider,
      stage,
      sessionName,
      resume: canResume,
      prompt,
      extraArgs: this.extraArgs,
    });

    const banner = `\r\n\x1b[1;36m━━━ Agent · ${task.key || `TSK-${taskId}`} · ${stage.replaceAll('_', ' ').toUpperCase()} ${canResume ? '(resumed)' : '(new session)'} ━━━\x1b[0m\r\n`;
    const now = nowIso();

    const entry = {
      taskId,
      taskKey: task.key || `TSK-${taskId}`,
      taskTitle: task.title || '',
      stage,
      sessionName,
      hasHistory: canResume,
      state: 'running',
      reason: `Running agent (${stage.replaceAll('_', ' ')})`,
      active: true,
      pid: null,
      exitCode: null,
      commandPreview: `${this.bin} ${launchSpec.args.slice(0, -1).join(' ')} "<prompt>"`,
      buffer: trimTail((existing?.buffer ?? '') + banner, MAX_BUFFER_CHARS),
      turnOutput: '',
      startedAt: now,
      updatedAt: now,
      handle: null,
      idleTimer: null,
      stopIntent: null,
      usedResume: canResume,
      retriedFresh: Boolean(existing?.retriedFresh && forceFresh),
      typingDraft: false,
      lastTaskSnapshot: task,
      lastParentContext: parentContext,
    };

    this.sessions.set(taskId, entry);
    this.emitTaskOutput(taskId, banner);
    this.persistMetadata(entry);

    this.launchProcessForEntry(entry, launchSpec);
    return toPublicSession(entry);
  }

  launchProcessForEntry(entry, launchSpec) {
    let handle;
    try {
      handle = this.spawnPty({
        bin: this.bin,
        args: launchSpec.args,
        env: launchSpec.env,
        cwd: this.workdir,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const msg = `\x1b[1;31m[agent-error] Failed to spawn session: ${errMsg}\x1b[0m\r\n`;
      entry.active = false;
      entry.exitCode = 127;
      this.appendOutput(entry, msg);
      this.transitionEntryState(entry, 'error', errMsg);
      return;
    }

    entry.handle = handle;
    entry.pid = handle.pid;
    this.emitBoardUpdate(entry);

    if (handle.stdout) {
      handle.stdout.on('data', (chunk) => {
        if (this.sessions.get(entry.taskId) !== entry) return;
        this.appendOutput(entry, chunk);
      });
    }
    if (handle.stderr) {
      handle.stderr.on('data', (chunk) => {
        if (this.sessions.get(entry.taskId) !== entry) return;
        this.appendOutput(entry, chunk);
      });
    }

    handle.onExit((code, _signal, err) => {
      this.handleProcessExit(entry, handle, code, err);
    });
  }

  resolveExitOutcome(entry, code, err) {
    if (err || code !== 0) {
      const reason =
        entry.state === 'error' && entry.reason
          ? entry.reason
          : err?.message || `Agent exited with code ${code}.`;
      return { state: 'error', reason, markHistory: false };
    }

    const finalSignal = detectImmediateSignal(entry.turnOutput);
    if (finalSignal?.state === 'error') {
      return { state: 'error', reason: finalSignal.reason, markHistory: true };
    }
    return {
      state: 'completed',
      reason: 'Agent session completed.',
      markHistory: true,
    };
  }

  shouldRetryFreshAfterResume(entry) {
    return Boolean(
      entry.usedResume && !entry.retriedFresh && isMissingResumedSession(entry.turnOutput)
    );
  }

  handleProcessExit(entry, exitedHandle, code, err) {
    this.clearIdleTimer(entry);
    if (this.sessions.get(entry.taskId) !== entry) return;
    if (entry.handle && entry.handle !== exitedHandle) return;

    entry.active = false;
    entry.handle = null;
    entry.exitCode = code;

    if (entry.stopIntent === 'stage_switch' || entry.stopIntent === 'shutdown') return;
    if (entry.stopIntent === 'manual_stop') {
      this.transitionEntryState(entry, 'stopped', 'Session stopped by user.');
      return;
    }

    if (this.shouldRetryFreshAfterResume(entry)) {
      entry.hasHistory = false;
      entry.retriedFresh = true;
      this.startSession(entry.lastTaskSnapshot, {
        stage: entry.stage,
        forceFresh: true,
        parentContext: entry.lastParentContext,
      });
      return;
    }

    const outcome = this.resolveExitOutcome(entry, code, err);
    if (outcome.markHistory) entry.hasHistory = true;
    this.transitionEntryState(entry, outcome.state, outcome.reason);
  }

  async handleTaskLifecycle(prevTask, nextTask, parentContext = null) {
    if (!nextTask) return null;
    const prevStatus = prevTask?.status ?? null;
    const nextStatus = nextTask.status;

    if (isAgentStage(nextStatus)) {
      if (prevStatus !== nextStatus) {
        const resolvedParent = parentContext ?? (await this.resolveParentContext(nextTask));
        return this.startSession(nextTask, { stage: nextStatus, parentContext: resolvedParent });
      }
      const existing = this.sessions.get(String(nextTask.id));
      if (existing) {
        existing.taskKey = nextTask.key || existing.taskKey;
        existing.taskTitle = nextTask.title || existing.taskTitle;
      }
      return toPublicSession(existing);
    }

    const existing = this.sessions.get(String(nextTask.id));
    if (existing && existing.active) {
      this.stopSession(nextTask.id);
    }
    return toPublicSession(existing);
  }

  handleTaskDeleted(taskId) {
    const key = String(taskId);
    const existing = this.sessions.get(key);
    if (existing) {
      this.terminateActiveHandle(existing, 'shutdown');
      this.sessions.delete(key);
    }
    this.deletePersistedMetadata(key);
    for (const listener of this.boardListeners) {
      listener({ type: 'session_removed', taskId: key });
    }
  }

  writeInput(taskId, data) {
    const entry = this.sessions.get(String(taskId));
    if (!entry || !entry.active || !entry.handle) {
      return false;
    }

    const text = String(data ?? '');
    if (!text) return true;
    entry.handle.write(text);

    if (entry.state === 'needs_input' && isQuickMenuResponse(text)) {
      entry.typingDraft = false;
      entry.turnOutput = '';
      this.transitionEntryState(entry, 'running', 'Processing response...');
      this.scheduleIdleCheck(entry);
      return true;
    }

    if (text.includes('\r') || text.includes('\n')) {
      entry.typingDraft = false;
      entry.turnOutput = '';
      this.transitionEntryState(entry, 'running', 'Running agent...');
      this.scheduleIdleCheck(entry);
    } else {
      entry.typingDraft = true;
      this.clearIdleTimer(entry);
    }
    return true;
  }

  resizeSession(taskId, cols, rows) {
    const entry = this.sessions.get(String(taskId));
    if (!entry || !entry.active || !entry.handle) return false;
    entry.handle.resize(cols, rows);
    return true;
  }

  stopSession(taskId) {
    const entry = this.sessions.get(String(taskId));
    if (!entry) return null;
    if (entry.active && entry.handle) {
      entry.stopIntent = 'manual_stop';
      this.clearIdleTimer(entry);
      entry.handle.kill('SIGTERM');
      entry.active = false;
      entry.handle = null;
    }
    this.transitionEntryState(entry, 'stopped', 'Session stopped.');
    return toPublicSession(entry);
  }

  shutdown() {
    this.closeSseStreams();
    for (const entry of this.sessions.values()) {
      this.terminateActiveHandle(entry, 'shutdown');
    }
    this.boardListeners.clear();
    this.taskListeners.clear();
    if (this.ownsDb && this.db) {
      try {
        this.db.close();
      } catch {
        // Ignore if already closed
      }
      this.db = null;
    }
  }
}

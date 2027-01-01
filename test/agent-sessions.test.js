import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { JiraAdapter } from '../src/adapters/jira.js';
import {
  detectIdleSignal,
  detectImmediateSignal,
  isMissingResumedSession,
  stripAnsi,
} from '../src/agent/detector.js';
import {
  buildAgentCliArgs,
  buildAgentLaunchSpec,
  buildStagePrompt,
  isAgentStage,
  sanitizeSessionName,
} from '../src/agent/prompts.js';
import { AgentSessionManager, resolveAgentHome } from '../src/agent/session-manager.js';
import { resolveAgentProvider } from '../src/config.js';
import { migrate } from '../src/db.js';
import { createAppServer } from '../src/server.js';

function waitFor(predicate, timeoutMs = 4000, intervalMs = 25) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = async () => {
      try {
        const val = await predicate();
        if (val) {
          resolve(val);
          return;
        }
      } catch {
        // Keep polling until timeout
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error('Timed out waiting for condition'));
        return;
      }
      setTimeout(check, intervalMs);
    };
    void check();
  });
}

describe('Agent Task Board Sessions & PTY Integration', () => {
  let tmpDir;
  let mockAgentPath;
  let argsLogPath;
  let server;
  let baseUrl;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-agent-test-'));
    argsLogPath = path.join(tmpDir, 'invocations.jsonl');
    mockAgentPath = path.join(tmpDir, 'mock-agent.py');

    // Mock interactive agent CLI running inside real POSIX PTY via pty-bridge.py
    fs.writeFileSync(
      mockAgentPath,
      `#!/usr/bin/env python3
import json, os, sys, time

log_path = os.environ.get("MOCK_AGENT_LOG", "")
if log_path:
    with open(log_path, "a", encoding="utf-8") as fh:
        fh.write(json.dumps({"argv": sys.argv[1:], "isatty": os.isatty(0)}) + "\\n")

joined = " ".join(sys.argv[1:])

if "MISSING_RESUME_TEST" in joined and ("--resume" in sys.argv or "-c" in sys.argv):
    sys.stdout.write("No conversation found with session ID: stale\\r\\n")
    sys.stdout.flush()
    sys.exit(1)

if "TRIGGER_ERROR" in joined:
    sys.stdout.write("\\x1b[31mAPI Error: simulated failure\\x1b[0m\\r\\n")
    sys.stdout.flush()
    sys.exit(1)

if "TRIGGER_PERMISSION" in joined:
    sys.stdout.write("\\x1b[33mAllow Claude to edit src/app.js? Do you want to proceed? [y/n]\\x1b[0m ")
    sys.stdout.flush()
    line = sys.stdin.readline()
    if "y" in line.lower():
        sys.stdout.write("\\r\\n\\x1b[32mApplied edit and tests pass.\\x1b[0m\\r\\n")
        sys.stdout.flush()
        sys.exit(0)
    sys.stdout.write("\\r\\nAborted by user.\\r\\n")
    sys.stdout.flush()
    sys.exit(1)

if "INTERACTIVE_IDLE" in joined:
    sys.stdout.write("\\x1b[36mDrafted plan for ticket.\\x1b[0m\\r\\n? for shortcuts\\r\\n❯ ")
    sys.stdout.flush()
    line = sys.stdin.readline()
    sys.stdout.write(f"\\r\\nFollow-up processed: {line.strip()}\\r\\n")
    sys.stdout.flush()
    sys.exit(0)

sys.stdout.write("\\x1b[32mStage work complete.\\x1b[0m\\r\\n")
sys.stdout.flush()
sys.exit(0)
`,
      { mode: 0o755 }
    );

    process.env.MOCK_AGENT_LOG = argsLogPath;
    const app = createAppServer({
      dbPath: ':memory:',
      agent: {
        bin: mockAgentPath,
        workdir: tmpDir,
        idleMs: 180,
      },
    });
    server = app.server;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    delete process.env.MOCK_AGENT_LOG;
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function req(method, urlPath, body) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    return { status: res.status, json };
  }

  it('migrates legacy tasks tables with old CHECK constraint and converts in_progress -> implementation', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`
        CREATE TABLE features (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT UNIQUE,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'backlog',
          priority TEXT NOT NULL DEFAULT 'medium',
          target_date TEXT,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE pbis (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT UNIQUE,
          feature_id INTEGER NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          acceptance_criteria TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'backlog',
          priority TEXT NOT NULL DEFAULT 'medium',
          story_points INTEGER,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE tasks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT UNIQUE,
          pbi_id INTEGER,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'todo'
                 CHECK (status IN ('todo', 'in_progress', 'blocked', 'done')),
          priority TEXT NOT NULL DEFAULT 'medium',
          assignee TEXT NOT NULL DEFAULT '',
          estimate_hours REAL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO tasks (key, title, status, created_at, updated_at)
        VALUES ('TSK-1', 'Legacy active task', 'in_progress', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      `);

      migrate(db);
      const row = db.prepare('SELECT status FROM tasks WHERE id = 1').get();
      assert.equal(row.status, 'implementation');

      db.prepare(
        `INSERT INTO tasks (key, title, status, created_at, updated_at)
         VALUES ('TSK-2', 'Plan task', 'in_planning', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`
      ).run();
      const inserted = db.prepare('SELECT status FROM tasks WHERE key = ?').get('TSK-2');
      assert.equal(inserted.status, 'in_planning');
    } finally {
      db.close();
    }
  });

  it('unit-tests detector and prompt helpers for ANSI stripping, permission, question, completion, and errors', () => {
    assert.equal(stripAnsi('\x1b[32mHello\x1b[0m\r\n'), 'Hello\n');
    assert.equal(isAgentStage('in_planning'), true);
    assert.equal(isAgentStage('implementation'), true);
    assert.equal(isAgentStage('ready_for_review'), true);
    assert.equal(isAgentStage('todo'), false);
    assert.equal(sanitizeSessionName('TSK-12', 'ab'), 'ph-TSK-12-ab');

    const errSig = detectImmediateSignal('\x1b[31mAPI Error: rate limit\x1b[0m');
    assert.equal(errSig?.state, 'error');

    const permSig = detectImmediateSignal('Do you want to make this edit to server.js? [y/n]');
    assert.equal(permSig?.state, 'needs_input');

    const questionIdle = detectIdleSignal(
      'I found two auth strategies.\nWhich one should we use?\n❯ '
    );
    assert.equal(questionIdle?.state, 'needs_input');

    const doneIdle = detectIdleSignal(
      'Implemented all endpoints and verified tests pass.\n? for shortcuts\n❯ '
    );
    assert.equal(doneIdle?.state, 'completed');

    assert.equal(detectIdleSignal('   '), null);
    assert.equal(isMissingResumedSession('No conversation found with session ID: abc'), true);
    assert.equal(isMissingResumedSession('No previous sessions found for this project.'), true);
    assert.equal(detectImmediateSignal('Please set an Auth method in settings')?.state, 'error');
    assert.equal(detectImmediateSignal('Allow Gemini to run tests? [y/n]')?.state, 'needs_input');
    assert.equal(
      detectImmediateSignal('Allow Antigravity to run tests? [y/n]')?.state,
      'needs_input'
    );

    assert.equal(resolveAgentProvider(undefined, undefined), 'antigravity');
    assert.equal(resolveAgentProvider(undefined, '/usr/local/bin/agy'), 'antigravity');
    assert.equal(resolveAgentProvider(undefined, '/usr/local/bin/gemini'), 'gemini');
    assert.equal(resolveAgentProvider(undefined, '/usr/local/bin/claude'), 'claude');
    assert.equal(resolveAgentProvider('agy', '/custom/bin'), 'antigravity');
    assert.equal(resolveAgentProvider('claude', '/custom/bin'), 'claude');
    assert.equal(resolveAgentProvider('gemini', '/custom/claude'), 'gemini');

    const prompt = buildStagePrompt(
      { id: 5, key: 'TSK-5', title: 'Add board', description: 'Details', priority: 'high' },
      'in_planning',
      {
        resume: false,
        parentContext: {
          featureKey: 'FEA-1',
          featureTitle: 'Board Feature',
          pbiKey: 'PBI-2',
          pbiTitle: 'Kanban columns',
          acceptanceCriteria: '- Has 6 columns',
        },
      }
    );
    assert.match(prompt, /FEA-1/);
    assert.match(prompt, /PBI-2/);
    assert.match(prompt, /In Planning/);

    // Default provider: Antigravity CLI (`agy`)
    const agyFreshArgs = buildAgentCliArgs({
      stage: 'in_planning',
      sessionName: 'ph-TSK-5',
      resume: false,
      prompt: 'go',
    });
    assert.deepEqual(agyFreshArgs, ['--mode', 'plan', '-i', 'go']);

    const agyResumedArgs = buildAgentCliArgs({
      stage: 'implementation',
      sessionName: 'ph-TSK-5',
      resume: true,
      prompt: 'implement',
    });
    assert.deepEqual(agyResumedArgs, ['-c', '--mode', 'default', '-i', 'implement']);

    const agySpec = buildAgentLaunchSpec({
      stage: 'in_planning',
      sessionName: 'ph-TSK-5',
      resume: false,
      prompt: 'go',
    });
    assert.equal(agySpec.env.FORCE_COLOR, '1');
    assert.equal(agySpec.env.CLAUDE_CODE_FORCE_SESSION_PERSISTENCE, undefined);

    // Optional provider: legacy Gemini CLI
    const geminiFreshArgs = buildAgentCliArgs({
      provider: 'gemini',
      stage: 'in_planning',
      sessionName: 'ph-TSK-5',
      resume: false,
      prompt: 'go',
    });
    assert.deepEqual(geminiFreshArgs, ['--approval-mode', 'plan', '-i', 'go']);

    const geminiResumedArgs = buildAgentCliArgs({
      provider: 'gemini',
      stage: 'implementation',
      sessionName: 'ph-TSK-5',
      resume: true,
      prompt: 'implement',
    });
    assert.deepEqual(geminiResumedArgs, [
      '--resume',
      'latest',
      '--approval-mode',
      'default',
      '-i',
      'implement',
    ]);

    const geminiSpec = buildAgentLaunchSpec({
      provider: 'gemini',
      stage: 'in_planning',
      sessionName: 'ph-TSK-5',
      resume: false,
      prompt: 'go',
    });
    assert.equal(geminiSpec.env.FORCE_COLOR, '1');
    assert.equal(geminiSpec.env.CLAUDE_CODE_FORCE_SESSION_PERSISTENCE, undefined);

    // Optional provider: Claude Code
    const claudeFreshArgs = buildAgentCliArgs({
      provider: 'claude',
      stage: 'in_planning',
      sessionName: 'ph-TSK-5',
      resume: false,
      prompt: 'go',
    });
    assert.deepEqual(claudeFreshArgs, ['--name', 'ph-TSK-5', '--permission-mode', 'plan', 'go']);

    const claudeResumedArgs = buildAgentCliArgs({
      provider: 'claude',
      stage: 'implementation',
      sessionName: 'ph-TSK-5',
      resume: true,
      prompt: 'implement',
    });
    assert.deepEqual(claudeResumedArgs, [
      '--resume',
      'ph-TSK-5',
      '--permission-mode',
      'default',
      'implement',
    ]);

    const claudeSpec = buildAgentLaunchSpec({
      provider: 'claude',
      stage: 'in_planning',
      sessionName: 'ph-TSK-5',
      resume: false,
      prompt: 'go',
    });
    assert.equal(claudeSpec.env.CLAUDE_CODE_FORCE_SESSION_PERSISTENCE, '1');
  });

  it('starts a PTY session on In Planning, completes (green), and resumes with --resume across Implementation and Ready for Review', async () => {
    const fRes = await req('POST', '/api/features', { title: 'Agentic Board' });
    const pRes = await req('POST', '/api/pbis', {
      feature_id: fRes.json.feature.id,
      title: 'Agent workflow stages',
      acceptance_criteria: '- Starts session automatically',
    });

    const created = await req('POST', '/api/tasks', {
      pbi_id: pRes.json.pbi.id,
      title: 'Build planning flow',
      status: 'todo',
    });
    assert.equal(created.status, 201);
    const taskId = created.json.task.id;

    // Move to in_planning -> starts session and finishes -> state: completed (green)
    const planPatch = await req('PATCH', `/api/tasks/${taskId}`, { status: 'in_planning' });
    assert.equal(planPatch.status, 200);
    assert.equal(planPatch.json.task.status, 'in_planning');

    const completedPlan = await waitFor(async () => {
      const snap = await req('GET', `/api/agent/sessions/${taskId}`);
      return snap.json.session?.state === 'completed' ? snap.json : null;
    });
    assert.equal(completedPlan.session.stage, 'in_planning');
    assert.match(completedPlan.buffer, /Stage work complete/);
    const sessionName = completedPlan.session.sessionName;

    // Advance to implementation -> resumes same sessionName
    await req('PATCH', `/api/tasks/${taskId}`, { status: 'implementation' });
    const completedImpl = await waitFor(async () => {
      const snap = await req('GET', `/api/agent/sessions/${taskId}`);
      return snap.json.session?.stage === 'implementation' &&
        snap.json.session?.state === 'completed'
        ? snap.json
        : null;
    });
    assert.equal(completedImpl.session.sessionName, sessionName);

    // Advance to ready_for_review -> resumes same sessionName
    await req('PATCH', `/api/tasks/${taskId}`, { status: 'ready_for_review' });
    const completedReview = await waitFor(async () => {
      const snap = await req('GET', `/api/agent/sessions/${taskId}`);
      return snap.json.session?.stage === 'ready_for_review' &&
        snap.json.session?.state === 'completed'
        ? snap.json
        : null;
    });
    assert.equal(completedReview.session.sessionName, sessionName);

    // Verify PTY isatty=True and Antigravity default flags (--mode, -i, -c)
    const logs = fs
      .readFileSync(argsLogPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.ok(logs.length >= 3);
    assert.equal(logs[0].isatty, true);
    assert.ok(logs[0].argv.includes('--mode'));
    assert.ok(logs[0].argv.includes('plan'));
    assert.ok(logs[0].argv.includes('-i'));
    assert.ok(!logs[0].argv.includes('--name'));
    assert.ok(logs[1].argv.includes('-c'));
    assert.ok(logs[2].argv.includes('-c'));
  });

  it('transitions to needs_input (yellow) on permission prompt, accepts terminal input, and completes (green)', async () => {
    const created = await req('POST', '/api/tasks', {
      title: 'TRIGGER_PERMISSION edit file',
      status: 'implementation',
    });
    const taskId = created.json.task.id;

    // Wait for yellow needs_input state
    const waiting = await waitFor(async () => {
      const snap = await req('GET', `/api/agent/sessions/${taskId}`);
      return snap.json.session?.state === 'needs_input' ? snap.json : null;
    });
    assert.match(waiting.buffer, /Do you want to proceed/);

    // Resize active PTY
    const resizeRes = await req('POST', `/api/agent/sessions/${taskId}/resize`, {
      cols: 100,
      rows: 32,
    });
    assert.equal(resizeRes.status, 200);
    assert.equal(resizeRes.json.ok, true);

    // Send approval input ('y\n') into PTY terminal
    const inputRes = await req('POST', `/api/agent/sessions/${taskId}/input`, { data: 'y\n' });
    assert.equal(inputRes.status, 200);

    // Should now complete and turn green!
    const finished = await waitFor(async () => {
      const snap = await req('GET', `/api/agent/sessions/${taskId}`);
      return snap.json.session?.state === 'completed' ? snap.json : null;
    });
    assert.match(finished.buffer, /Applied edit and tests pass/);
  });

  it('marks interactive idle sessions as completed (green) while keeping PTY open for follow-up input, and stops on move to Done', async () => {
    const created = await req('POST', '/api/tasks', {
      title: 'INTERACTIVE_IDLE planning session',
      status: 'in_planning',
    });
    const taskId = created.json.task.id;

    const idleDone = await waitFor(async () => {
      const snap = await req('GET', `/api/agent/sessions/${taskId}`);
      return snap.json.session?.state === 'completed' && snap.json.session?.active
        ? snap.json
        : null;
    });
    assert.equal(idleDone.session.active, true);

    // Partial keystroke typing followed by Enter submission
    await req('POST', `/api/agent/sessions/${taskId}/input`, { data: 'looks ' });
    await req('POST', `/api/agent/sessions/${taskId}/input`, { data: 'good\n' });
    const afterFollowup = await waitFor(async () => {
      const snap = await req('GET', `/api/agent/sessions/${taskId}`);
      return !snap.json.session?.active && snap.json.session?.state === 'completed'
        ? snap.json
        : null;
    });
    assert.match(afterFollowup.buffer, /Follow-up processed: looks good/);

    // Restart interactive session and move out of agent stages to Done -> stops active PTY cleanly
    await req('POST', `/api/agent/sessions/${taskId}/start`, { forceFresh: true });
    await req('PATCH', `/api/tasks/${taskId}`, { status: 'done' });
    const stopped = await waitFor(async () => {
      const snap = await req('GET', `/api/agent/sessions/${taskId}`);
      return snap.json.session?.state === 'stopped' ? snap.json : null;
    });
    assert.equal(stopped.session.active, false);
  });

  it('highlights card in red (error) on session failure, supports SSE streams, fallback resume, validation, and task deletion', async () => {
    // Subscribe briefly to board SSE stream
    const ac = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/agent/events`, { signal: ac.signal });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = sseRes.body.getReader();
    const firstChunk = await reader.read();
    const initText = new TextDecoder().decode(firstChunk.value);
    assert.match(initText, /event: init/);
    ac.abort();

    // Error session -> state: error (red)
    const errTask = await req('POST', '/api/tasks', {
      title: 'TRIGGER_ERROR broken run',
      status: 'ready_for_review',
    });
    const errTaskId = errTask.json.task.id;

    const errored = await waitFor(async () => {
      const snap = await req('GET', `/api/agent/sessions/${errTaskId}`);
      return snap.json.session?.state === 'error' ? snap.json : null;
    });
    assert.equal(errored.session.state, 'error');

    // Per-task SSE stream snapshot
    const taskAc = new AbortController();
    const taskSse = await fetch(`${baseUrl}/api/agent/sessions/${errTaskId}/stream`, {
      signal: taskAc.signal,
    });
    assert.equal(taskSse.status, 200);
    const taskReader = taskSse.body.getReader();
    const snapChunk = await taskReader.read();
    const snapText = new TextDecoder().decode(snapChunk.value);
    assert.match(snapText, /event: snapshot/);
    taskAc.abort();

    // Fallback when --resume reports missing conversation
    const resumeFallbackTask = await req('POST', '/api/tasks', {
      title: 'Initial turn before missing resume',
      status: 'in_planning',
    });
    const fallbackId = resumeFallbackTask.json.task.id;
    await waitFor(async () => {
      const snap = await req('GET', `/api/agent/sessions/${fallbackId}`);
      return snap.json.session?.state === 'completed' ? snap.json : null;
    });
    await req('PATCH', `/api/tasks/${fallbackId}`, {
      title: 'MISSING_RESUME_TEST recover with fresh session',
      status: 'implementation',
    });
    const recovered = await waitFor(async () => {
      const snap = await req('GET', `/api/agent/sessions/${fallbackId}`);
      return snap.json.session?.stage === 'implementation' &&
        snap.json.session?.state === 'completed'
        ? snap.json
        : null;
    });
    assert.equal(recovered.session.state, 'completed');

    // Validation checks on input/resize/start/stop/list
    const listRes = await req('GET', '/api/agent/sessions');
    assert.equal(listRes.status, 200);
    assert.ok(Array.isArray(listRes.json.sessions));

    const badInput = await req('POST', `/api/agent/sessions/${errTaskId}/input`, { data: 123 });
    assert.equal(badInput.status, 400);

    const badResize = await req('POST', `/api/agent/sessions/${errTaskId}/resize`, {
      cols: 2,
      rows: 2,
    });
    assert.equal(badResize.status, 400);

    const manualStart = await req('POST', `/api/agent/sessions/${fallbackId}/start`, {
      forceFresh: true,
    });
    assert.equal(manualStart.status, 200);

    const manualStop = await req('POST', `/api/agent/sessions/${fallbackId}/stop`, {});
    assert.equal(manualStop.status, 200);

    // Delete task cleans up session
    const del = await req('DELETE', `/api/tasks/${errTaskId}`);
    assert.equal(del.status, 200);
    const afterDel = await req('GET', `/api/agent/sessions/${errTaskId}`);
    assert.equal(afterDel.json.session, null);
  });

  it('returns 503 when agent sessions are disabled and maps new Jira task statuses', async () => {
    const disabledApp = createAppServer({ dbPath: ':memory:', agent: false });
    await new Promise((resolve) => disabledApp.server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${disabledApp.server.address().port}`;
    try {
      const res = await fetch(`${url}/api/agent/sessions`);
      assert.equal(res.status, 503);
    } finally {
      await new Promise((resolve) => disabledApp.server.close(resolve));
    }

    const jira = new JiraAdapter({
      config: {
        baseUrl: 'https://example.atlassian.net',
        email: 'a@b.com',
        apiToken: 'tok',
        projectKey: 'PH',
      },
      fetchImpl: async () => new Response(JSON.stringify({ issues: [] }), { status: 200 }),
    });
    assert.equal(
      jira.mapIssue({ key: 'PH-10', fields: { status: { name: 'In Planning' } } }, 'task').status,
      'in_planning'
    );
    assert.equal(
      jira.mapIssue({ key: 'PH-11', fields: { status: { name: 'In Progress' } } }, 'task').status,
      'implementation'
    );
    assert.equal(
      jira.mapIssue({ key: 'PH-12', fields: { status: { name: 'Ready for Review' } } }, 'task')
        .status,
      'ready_for_review'
    );
    assert.equal(
      jira.mapIssue({ key: 'PH-13', fields: { status: { name: 'Blocked' } } }, 'task').status,
      'blocked'
    );
  });
});

function createFakePtyFactory() {
  const launches = [];
  const spawnPty = (spec) => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    let exitCb = null;
    const handle = {
      pid: 1000 + launches.length,
      stdout,
      stderr,
      write: () => {},
      resize: () => {},
      kill: () => {},
      onExit: (cb) => {
        exitCb = cb;
      },
      emitStdout: (chunk) => stdout.emit('data', chunk),
      exit: (code = 0) => exitCb?.(code, null, null),
    };
    launches.push({ spec, handle });
    return handle;
  };
  return { launches, spawnPty };
}

describe('AgentSessionManager in-process coordinator', () => {
  it('persists resume metadata independently of Work Item adapter DB (Antigravity default)', () => {
    const sharedSessionDb = new DatabaseSync(':memory:');
    try {
      const ptyA = createFakePtyFactory();
      const mgrA = new AgentSessionManager({ sessionDb: sharedSessionDb, spawnPty: ptyA.spawnPty });
      const task = { id: 'PH-42', key: 'PH-42', title: 'Jira Task', status: 'in_planning' };

      mgrA.startSession(task, { stage: 'in_planning' });
      assert.ok(ptyA.launches[0].spec.args.includes('--mode'));
      assert.ok(ptyA.launches[0].spec.args.includes('-i'));
      assert.equal(ptyA.launches[0].spec.env.CLAUDE_CODE_FORCE_SESSION_PERSISTENCE, undefined);
      ptyA.launches[0].handle.exit(0);
      mgrA.shutdown();

      // Simulate server restart against the same independent session store
      const ptyB = createFakePtyFactory();
      const mgrB = new AgentSessionManager({ sessionDb: sharedSessionDb, spawnPty: ptyB.spawnPty });
      mgrB.startSession(task, { stage: 'implementation' });
      assert.ok(ptyB.launches[0].spec.args.includes('-c'));
      mgrB.shutdown();
    } finally {
      sharedSessionDb.close();
    }
  });

  it('supports explicit Claude provider with --name, --resume <sessionName>, and persistence env', () => {
    const sharedSessionDb = new DatabaseSync(':memory:');
    try {
      const ptyA = createFakePtyFactory();
      const mgrA = new AgentSessionManager({
        sessionDb: sharedSessionDb,
        provider: 'claude',
        bin: 'claude',
        spawnPty: ptyA.spawnPty,
      });
      const task = { id: 'PH-43', key: 'PH-43', title: 'Claude Task', status: 'in_planning' };

      const s1 = mgrA.startSession(task, { stage: 'in_planning' });
      assert.ok(ptyA.launches[0].spec.args.includes('--name'));
      assert.equal(ptyA.launches[0].spec.env.CLAUDE_CODE_FORCE_SESSION_PERSISTENCE, '1');
      ptyA.launches[0].handle.exit(0);
      mgrA.shutdown();

      const ptyB = createFakePtyFactory();
      const mgrB = new AgentSessionManager({
        sessionDb: sharedSessionDb,
        provider: 'claude',
        bin: 'claude',
        spawnPty: ptyB.spawnPty,
      });
      mgrB.startSession(task, { stage: 'implementation' });
      assert.ok(ptyB.launches[0].spec.args.includes('--resume'));
      assert.equal(
        ptyB.launches[0].spec.args[ptyB.launches[0].spec.args.indexOf('--resume') + 1],
        s1.sessionName
      );
      mgrB.shutdown();
    } finally {
      sharedSessionDb.close();
    }
  });

  it('resolves parent context lazily only when entering a new agent stage', async () => {
    let parentLookups = 0;
    const pty = createFakePtyFactory();
    const mgr = new AgentSessionManager({
      sessionDbPath: ':memory:',
      spawnPty: pty.spawnPty,
      resolveParentContext: async () => {
        parentLookups += 1;
        return { pbiKey: 'PBI-1', pbiTitle: 'Parent PBI' };
      },
    });
    try {
      // Non-agent edits and transitions must NOT call resolveParentContext
      await mgr.handleTaskLifecycle(
        { id: 1, status: 'todo' },
        { id: 1, status: 'todo', title: 'Edit' }
      );
      await mgr.handleTaskLifecycle(
        { id: 1, status: 'todo' },
        { id: 1, status: 'done', title: 'Done' }
      );
      assert.equal(parentLookups, 0);

      // Entering an agent stage calls it once
      await mgr.handleTaskLifecycle(
        { id: 1, status: 'todo' },
        { id: 1, key: 'TSK-1', status: 'in_planning', title: 'Plan' }
      );
      assert.equal(parentLookups, 1);

      // Updating title while staying in the same agent stage must NOT call it again
      await mgr.handleTaskLifecycle(
        { id: 1, key: 'TSK-1', status: 'in_planning', title: 'Plan' },
        { id: 1, key: 'TSK-1', status: 'in_planning', title: 'Plan v2' }
      );
      assert.equal(parentLookups, 1);
    } finally {
      mgr.shutdown();
    }
  });

  it('retries fresh without -c when resuming reports a missing session', () => {
    const pty = createFakePtyFactory();
    const mgr = new AgentSessionManager({ sessionDbPath: ':memory:', spawnPty: pty.spawnPty });
    try {
      const task = { id: '7', key: 'TSK-7', title: 'Fallback', status: 'in_planning' };
      mgr.startSession(task, { stage: 'in_planning' });
      pty.launches[0].handle.exit(0);

      // Second start uses -c
      mgr.startSession(task, { stage: 'implementation' });
      assert.ok(pty.launches[1].spec.args.includes('-c'));

      // Simulate missing session on exit -> automatic fresh retry without -c
      pty.launches[1].handle.emitStdout('No previous sessions found for this project.');
      pty.launches[1].handle.exit(1);

      assert.equal(pty.launches.length, 3);
      assert.ok(!pty.launches[2].spec.args.includes('-c'));
    } finally {
      mgr.shutdown();
    }
  });

  it('resolves real OS home directory when a non-root process inherits HOME=/root', () => {
    assert.equal(
      resolveAgentHome(
        { HOME: '/root' },
        () => 1000,
        () => ({ homedir: '/home/app' })
      ),
      '/home/app'
    );
    assert.equal(
      resolveAgentHome(
        { HOME: '' },
        () => 1000,
        () => ({ homedir: '/home/app' })
      ),
      '/home/app'
    );
    assert.equal(
      resolveAgentHome(
        { HOME: '/root' },
        () => 0,
        () => ({ homedir: '/root' })
      ),
      '/root'
    );
    assert.equal(
      resolveAgentHome(
        { HOME: '/home/custom' },
        () => 1000,
        () => ({ homedir: '/home/app' })
      ),
      '/home/custom'
    );
  });

  it('closes only its own SSE streams on shutdown without affecting other instances', () => {
    const pty = createFakePtyFactory();
    const mgrA = new AgentSessionManager({ sessionDbPath: ':memory:', spawnPty: pty.spawnPty });
    const mgrB = new AgentSessionManager({ sessionDbPath: ':memory:', spawnPty: pty.spawnPty });

    let aEnded = false;
    let bEnded = false;
    mgrA.registerSseResponse({ end: () => (aEnded = true) });
    mgrB.registerSseResponse({ end: () => (bEnded = true) });

    mgrA.shutdown();
    assert.equal(aEnded, true);
    assert.equal(bEnded, false);

    mgrB.shutdown();
    assert.equal(bEnded, true);
  });
});

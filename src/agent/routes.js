import { ValidationError } from '../validation.js';
import { isAgentStage } from './prompts.js';

function sendSseEvent(res, event, payload) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function openSseStream(req, res, agentManager, onCleanup) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const unregister = agentManager.registerSseResponse(res);
  const heartbeat = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) {
      res.write(': ping\n\n');
    }
  }, 15_000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(heartbeat);
    unregister();
    onCleanup();
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
}

export async function resolveTaskParentContext(adapter, task) {
  if (!task?.pbi_id) return {};
  try {
    const pbi = await adapter.getItem('pbi', task.pbi_id);
    /** @type {any} */
    let feature = null;
    if (pbi?.feature_id) {
      feature = await adapter.getItem('feature', pbi.feature_id).catch(() => null);
    }
    return {
      pbiKey: pbi?.key ?? '',
      pbiTitle: pbi?.title ?? '',
      acceptanceCriteria: pbi?.acceptance_criteria ?? '',
      featureKey: feature?.key ?? '',
      featureTitle: feature?.title ?? '',
    };
  } catch {
    return {};
  }
}

function handleBoardEventsStream(req, res, agentManager) {
  const unsubscribe = agentManager.subscribeBoardEvents((evt) => {
    sendSseEvent(res, evt.type, evt);
  });
  openSseStream(req, res, agentManager, unsubscribe);
  sendSseEvent(res, 'init', { sessions: agentManager.listSessions() });
}

function handleTaskTerminalStream(req, res, agentManager, taskId) {
  const unsubscribe = agentManager.subscribeTaskStream(taskId, (evt) => {
    sendSseEvent(res, evt.type, evt);
  });
  openSseStream(req, res, agentManager, unsubscribe);
  sendSseEvent(res, 'snapshot', agentManager.getSessionSnapshot(taskId));
}

async function handleStartAction(req, res, adapter, agentManager, taskId, readJsonBody, sendJson) {
  const body = await readJsonBody(req);
  const task = await adapter.getItem('task', taskId);
  const requestedStage = body.stage ?? task.status;
  const stage = isAgentStage(requestedStage) ? requestedStage : 'implementation';
  const parentContext = await resolveTaskParentContext(adapter, task);
  const session = agentManager.startSession(task, {
    stage,
    forceFresh: Boolean(body.forceFresh),
    parentContext,
  });
  return sendJson(res, 200, { session });
}

async function handleInputAction(req, res, agentManager, taskId, readJsonBody, sendJson) {
  const body = await readJsonBody(req);
  if (typeof body.data !== 'string') {
    throw new ValidationError('Field "data" must be a string.');
  }
  const ok = agentManager.writeInput(taskId, body.data);
  if (!ok) {
    throw new ValidationError('No active agent session for this task.', 409);
  }
  return sendJson(res, 200, { ok: true });
}

async function handleResizeAction(req, res, agentManager, taskId, readJsonBody, sendJson) {
  const body = await readJsonBody(req);
  const cols = Number(body.cols);
  const rows = Number(body.rows);
  if (
    !Number.isInteger(cols) ||
    !Number.isInteger(rows) ||
    cols < 10 ||
    rows < 5 ||
    cols > 500 ||
    rows > 200
  ) {
    throw new ValidationError('Invalid terminal dimensions (cols: 10-500, rows: 5-200).');
  }
  const ok = agentManager.resizeSession(taskId, cols, rows);
  return sendJson(res, 200, { ok });
}

const SESSION_ACTION_HANDLERS = {
  start: (ctx) =>
    handleStartAction(
      ctx.req,
      ctx.res,
      ctx.adapter,
      ctx.agentManager,
      ctx.taskId,
      ctx.readJsonBody,
      ctx.sendJson
    ),
  input: (ctx) =>
    handleInputAction(
      ctx.req,
      ctx.res,
      ctx.agentManager,
      ctx.taskId,
      ctx.readJsonBody,
      ctx.sendJson
    ),
  resize: (ctx) =>
    handleResizeAction(
      ctx.req,
      ctx.res,
      ctx.agentManager,
      ctx.taskId,
      ctx.readJsonBody,
      ctx.sendJson
    ),
  stop: (ctx) => ctx.sendJson(ctx.res, 200, { session: ctx.agentManager.stopSession(ctx.taskId) }),
};

export async function handleAgentRoute(req, res, url, adapter, agentManager, helpers) {
  if (!url.pathname.startsWith('/api/agent/')) return false;
  const method = req.method ?? 'GET';
  const { readJsonBody, sendJson } = helpers;

  if (!agentManager) {
    sendJson(res, 503, { error: 'Agent sessions are disabled on this server.' });
    return true;
  }

  if (url.pathname === '/api/agent/sessions' && method === 'GET') {
    sendJson(res, 200, { sessions: agentManager.listSessions() });
    return true;
  }

  if (url.pathname === '/api/agent/events' && method === 'GET') {
    handleBoardEventsStream(req, res, agentManager);
    return true;
  }

  const streamMatch = url.pathname.match(/^\/api\/agent\/sessions\/([^/]+)\/stream$/);
  if (streamMatch && method === 'GET') {
    handleTaskTerminalStream(req, res, agentManager, decodeURIComponent(streamMatch[1]));
    return true;
  }

  const actionMatch = url.pathname.match(
    /^\/api\/agent\/sessions\/([^/]+)\/(start|input|resize|stop)$/
  );
  if (actionMatch && method === 'POST') {
    const taskId = decodeURIComponent(actionMatch[1]);
    const action = actionMatch[2];
    await SESSION_ACTION_HANDLERS[action]({
      req,
      res,
      adapter,
      agentManager,
      taskId,
      readJsonBody,
      sendJson,
    });
    return true;
  }

  const getMatch = url.pathname.match(/^\/api\/agent\/sessions\/([^/]+)$/);
  if (getMatch && method === 'GET') {
    const taskId = decodeURIComponent(getMatch[1]);
    sendJson(res, 200, agentManager.getSessionSnapshot(taskId));
    return true;
  }

  return false;
}

import { handleAgentRoute, resolveTaskParentContext } from './agent/routes.js';
import { nowIso } from './db.js';
import { ValidationError } from './validation.js';
import { ALLOWED_OPTION_FIELDS, parseTreeFilters, parseWorkItemInput } from './work-items.js';

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new ValidationError('Request body too large.', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new ValidationError('Request body must be a JSON object.'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new ValidationError('Invalid JSON payload.'));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

const RESOURCE_CONFIGS = [
  {
    basePath: '/api/features',
    pattern: /^\/api\/features\/([^/]+)$/,
    listKey: 'features',
    itemKey: 'feature',
    listOptions: () => ({}),
  },
  {
    basePath: '/api/pbis',
    pattern: /^\/api\/pbis\/([^/]+)$/,
    listKey: 'pbis',
    itemKey: 'pbi',
    listOptions: (url) => ({ featureId: url.searchParams.get('feature_id') }),
  },
  {
    basePath: '/api/tasks',
    pattern: /^\/api\/tasks\/([^/]+)$/,
    listKey: 'tasks',
    itemKey: 'task',
    listOptions: (url) => {
      const pbiIdParam = url.searchParams.get('pbi_id');
      return { pbiId: pbiIdParam === null ? undefined : pbiIdParam };
    },
  },
];

async function syncTaskAgentLifecycle(adapter, agentManager, prevTask, nextTask) {
  if (!agentManager || !nextTask) return;
  const parentContext = await resolveTaskParentContext(adapter, nextTask);
  agentManager.handleTaskLifecycle(prevTask, nextTask, parentContext);
}

async function handleGetOptions(res, url, adapter) {
  const field = (url.searchParams.get('field') ?? '').trim().toLowerCase();
  if (!field) {
    throw new ValidationError(
      `Query parameter "field" is required. Allowed: ${ALLOWED_OPTION_FIELDS.join(', ')}.`,
      400,
      { validOptions: [...ALLOWED_OPTION_FIELDS] }
    );
  }
  const query = url.searchParams.get('q') ?? '';
  const kind = url.searchParams.get('kind') ?? '';
  const id = url.searchParams.get('id') ?? '';
  const options = await adapter.searchOptions({ field, query, kind, id });
  return sendJson(res, 200, { source: adapter.type, field, query, options });
}

async function handleGetTree(res, url, adapter) {
  const filters = parseTreeFilters(url.searchParams);
  const tree = await adapter.getTree(filters);
  return sendJson(res, 200, { ...tree, source: adapter.getMetadata() });
}

async function handleCollectionRoute(req, res, url, method, adapter, config, agentManager) {
  if (method === 'GET') {
    const items = await adapter.listItems(config.itemKey, config.listOptions(url));
    return sendJson(res, 200, { [config.listKey]: items });
  }
  if (method === 'POST') {
    const body = await readJsonBody(req);
    const { fields, actions } = parseWorkItemInput(config.itemKey, body, { partial: false });
    const created = await adapter.createItem(config.itemKey, fields, actions);
    if (config.itemKey === 'task') {
      await syncTaskAgentLifecycle(adapter, agentManager, null, created);
    }
    return sendJson(res, 201, { [config.itemKey]: created });
  }
  return false;
}

async function handleItemRoute(req, res, method, adapter, config, id, agentManager) {
  if (method === 'GET') {
    const item = await adapter.getItem(config.itemKey, id);
    return sendJson(res, 200, { [config.itemKey]: item });
  }
  if (method === 'PATCH') {
    const body = await readJsonBody(req);
    const { fields, actions } = parseWorkItemInput(config.itemKey, body, { partial: true });
    const prevTask =
      config.itemKey === 'task' &&
      agentManager &&
      (fields.status !== undefined || actions.transition_id !== undefined)
        ? await adapter.getItem('task', id)
        : null;
    const updated = await adapter.updateItem(config.itemKey, id, fields, actions);
    if (config.itemKey === 'task') {
      await syncTaskAgentLifecycle(adapter, agentManager, prevTask, updated);
    }
    return sendJson(res, 200, { [config.itemKey]: updated });
  }
  if (method === 'DELETE') {
    const result = await adapter.deleteItem(config.itemKey, id);
    if (config.itemKey === 'task' && agentManager) {
      agentManager.handleTaskDeleted(id);
    }
    return sendJson(res, 200, result);
  }
  return false;
}

async function handleResourceRequest(req, res, url, method, adapter, config, agentManager) {
  if (url.pathname === config.basePath) {
    return handleCollectionRoute(req, res, url, method, adapter, config, agentManager);
  }
  const match = url.pathname.match(config.pattern);
  if (!match) return false;
  const id = decodeURIComponent(match[1]);
  return handleItemRoute(req, res, method, adapter, config, id, agentManager);
}

function handleApiError(res, err) {
  if (err instanceof ValidationError) {
    const payload = { error: err.message };
    if (err.details) payload.details = err.details;
    return sendJson(res, err.statusCode, payload);
  }
  console.error('[API error]', err);
  return sendJson(res, 500, { error: 'Internal server error.' });
}

const SUB_ROUTE_KIND_MAP = {
  features: 'feature',
  pbis: 'pbi',
  tasks: 'task',
};

async function handleSubRouteRequest(req, res, url, method, adapter) {
  const commentsMatch = url.pathname.match(/^\/api\/(features|pbis|tasks)\/([^/]+)\/comments$/);
  if (commentsMatch) {
    const kind = SUB_ROUTE_KIND_MAP[commentsMatch[1]];
    const id = decodeURIComponent(commentsMatch[2]);
    if (method === 'GET') {
      const comments = await adapter.listComments(kind, id);
      return sendJson(res, 200, { comments });
    }
    if (method === 'POST') {
      const body = await readJsonBody(req);
      const comment = await adapter.addComment(kind, id, body.body ?? '');
      return sendJson(res, 201, { comment });
    }
    return false;
  }

  const linksMatch = url.pathname.match(/^\/api\/(features|pbis|tasks)\/([^/]+)\/links$/);
  if (linksMatch) {
    const kind = SUB_ROUTE_KIND_MAP[linksMatch[1]];
    const id = decodeURIComponent(linksMatch[2]);
    if (method === 'GET') {
      const links = await adapter.listIssueLinks(kind, id);
      return sendJson(res, 200, { links });
    }
    if (method === 'POST') {
      const body = await readJsonBody(req);
      const link = await adapter.addIssueLink(kind, id, {
        targetKey: body.targetKey ?? body.target_key ?? '',
        type: body.type ?? body.link_type ?? 'Relates',
      });
      return sendJson(res, 201, { link });
    }
    return false;
  }

  const deleteLinkMatch = url.pathname.match(
    /^\/api\/(features|pbis|tasks)\/([^/]+)\/links\/([^/]+)$/
  );
  if (deleteLinkMatch && method === 'DELETE') {
    const kind = SUB_ROUTE_KIND_MAP[deleteLinkMatch[1]];
    const id = decodeURIComponent(deleteLinkMatch[2]);
    const linkId = decodeURIComponent(deleteLinkMatch[3]);
    const result = await adapter.removeIssueLink(kind, id, linkId);
    return sendJson(res, 200, result);
  }

  return false;
}

/**
 * @param {any} req
 * @param {any} res
 * @param {URL} url
 * @param {any} adapter
 * @param {any} [agentManager]
 */
export async function handleApiRequest(req, res, url, adapter, agentManager = null) {
  const method = req.method ?? 'GET';
  const pathname = url.pathname;

  try {
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        status: 'ok',
        source: adapter.type,
        timestamp: nowIso(),
      });
    }
    if (method === 'GET' && pathname === '/api/source') {
      return sendJson(res, 200, { source: adapter.getMetadata() });
    }
    if (method === 'GET' && pathname === '/api/options') {
      return await handleGetOptions(res, url, adapter);
    }
    if (method === 'GET' && pathname === '/api/tree') {
      return await handleGetTree(res, url, adapter);
    }

    const agentHandled = await handleAgentRoute(req, res, url, adapter, agentManager, {
      sendJson,
      readJsonBody,
    });
    if (agentHandled !== false) return agentHandled;

    const subHandled = await handleSubRouteRequest(req, res, url, method, adapter);
    if (subHandled !== false) return subHandled;

    for (const config of RESOURCE_CONFIGS) {
      const handled = await handleResourceRequest(
        req,
        res,
        url,
        method,
        adapter,
        config,
        agentManager
      );
      if (handled !== false) return handled;
    }

    return sendJson(res, 404, { error: `Unknown API endpoint: ${method} ${pathname}` });
  } catch (err) {
    return handleApiError(res, err);
  }
}

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAdapter } from './adapters/index.js';
import { handleApiRequest } from './api.js';
import { resolveTaskParentContext } from './agent/routes.js';
import { AgentSessionManager } from './agent/session-manager.js';
import { DB_PATH, DIST_DIR, HOST, PORT, SOURCE_OF_TRUTH } from './config.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function serveStatic(req, res, url, staticDir) {
  let reqPath = decodeURIComponent(url.pathname);
  if (reqPath === '/') reqPath = '/index.html';

  const resolvedRoot = path.resolve(staticDir);
  const resolved = path.normalize(path.join(resolvedRoot, reqPath));
  if (!resolved.startsWith(resolvedRoot + path.sep) && resolved !== resolvedRoot) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  // `resolved` is confined to staticDir by the traversal check above.
  /* eslint-disable security/detect-non-literal-fs-filename */
  let filePath = resolved;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    if (!path.extname(reqPath)) {
      filePath = path.join(resolvedRoot, 'index.html');
    } else if (reqPath === '/index.html') {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Frontend build missing. Run npm run build:web.');
      return;
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
  }

  if (!fs.existsSync(filePath)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Frontend build missing. Run npm run build:web.');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
  /* eslint-enable security/detect-non-literal-fs-filename */
}

export function createAppServer({
  source = SOURCE_OF_TRUTH,
  dbPath = DB_PATH,
  staticDir = DIST_DIR,
  adapter: customAdapter = null,
  agent = {},
} = {}) {
  const adapter = customAdapter ?? createAdapter({ source, dbPath });
  const defaultSessionDbPath =
    dbPath === ':memory:' ? ':memory:' : path.join(path.dirname(dbPath), 'agent-sessions.db');
  const agentManager =
    agent === false
      ? null
      : new AgentSessionManager({
          sessionDbPath: defaultSessionDbPath,
          resolveParentContext: (task) => resolveTaskParentContext(adapter, task),
          ...agent,
        });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    if (url.pathname.startsWith('/api/')) {
      await handleApiRequest(req, res, url, adapter, agentManager);
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, url, staticDir);
      return;
    }

    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
  });

  server.on('close', () => {
    agentManager?.shutdown();
    void adapter.close();
  });

  return { server, adapter, db: /** @type {any} */ (adapter).db ?? null, agentManager };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const { server, adapter } = createAppServer({ source: SOURCE_OF_TRUTH, dbPath: DB_PATH });
  server.listen(PORT, HOST, () => {
    const meta = adapter.getMetadata();
    console.log(`Open Todo Queue listening on http://${HOST}:${PORT}`);
    console.log(`Source of truth: ${meta.label} (${meta.type})`);
    if (meta.database) console.log(`SQLite database: ${meta.database}`);
    if (meta.baseUrl) console.log(`Remote endpoint: ${meta.baseUrl}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

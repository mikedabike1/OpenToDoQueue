import fs from 'node:fs';
import path from 'node:path';
import { test as base, expect } from '@playwright/test';
import { DIST_DIR } from '../../../src/config.js';
import { createAppServer } from '../../../src/server.js';

async function seedHierarchy(adapter) {
  const feature1 = await adapter.createItem('feature', {
    title: 'Authentication Platform',
    description: 'Deliver SSO and token lifecycle management. Supports multi-tenant orgs.',
    status: 'in_progress',
    priority: 'high',
    assignee: 'Alex',
    team: 'Platform',
    iteration: 'Sprint 1',
    labels: ['auth', 'core'],
    target_date: '2027-02-15',
  });

  const feature2 = await adapter.createItem('feature', {
    title: 'Billing & Usage Metering',
    description: 'Track workspace usage events for monthly invoicing.',
    status: 'planned',
    priority: 'medium',
    assignee: 'Taylor',
    team: 'Growth',
    iteration: 'Sprint 2',
    labels: ['billing'],
    target_date: '2027-03-01',
  });

  const pbi1 = await adapter.createItem('pbi', {
    feature_id: feature1.id,
    title: 'OAuth callback flow',
    description: 'Validate state parameter and exchange authorization codes.',
    acceptance_criteria: '- Reject mismatched state\n- Issue session cookie',
    status: 'in_progress',
    priority: 'high',
    assignee: 'Jordan',
    team: 'Identity',
    iteration: 'Sprint 1',
    labels: ['oauth'],
    story_points: 5,
  });

  const pbi2 = await adapter.createItem('pbi', {
    feature_id: feature1.id,
    title: 'Session revocation endpoint',
    description: 'Allow users to revoke active refresh tokens.',
    acceptance_criteria: '- Revoke single session',
    status: 'planned',
    priority: 'medium',
    assignee: 'Alex',
    team: 'Identity',
    iteration: 'Sprint 2',
    labels: [],
    story_points: 3,
  });

  const task1 = await adapter.createItem('task', {
    pbi_id: pbi1.id,
    title: 'Implement PKCE verifier check',
    description: 'Verify SHA-256 code challenge before token exchange.',
    status: 'todo',
    priority: 'high',
    assignee: 'Sam',
    team: 'Identity',
    iteration: 'Sprint 1',
    labels: ['security'],
    estimate_hours: 3,
  });

  const task2 = await adapter.createItem('task', {
    pbi_id: pbi1.id,
    title: 'Add callback integration tests',
    description: 'Cover happy path and expired state.',
    status: 'done',
    priority: 'medium',
    assignee: 'Sam',
    team: 'QA',
    iteration: 'Sprint 1',
    labels: [],
    estimate_hours: 1.5,
  });

  return { feature1, feature2, pbi1, pbi2, task1, task2 };
}

export const test = base.extend({
  // Playwright requires object destructuring on the first fixture argument.
  // eslint-disable-next-line no-empty-pattern
  harness: async ({}, use) => {
    const indexHtml = path.join(DIST_DIR, 'index.html');
    if (!fs.existsSync(indexHtml)) {
      throw new Error(
        `Compiled frontend bundle missing at ${indexHtml}. Run "npm run build:web" (or "npm run test:ui") first.`
      );
    }

    const { server, adapter } = createAppServer({
      source: 'local',
      dbPath: ':memory:',
      staticDir: DIST_DIR,
      agent: false,
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const appUrl = `http://127.0.0.1:${port}`;
    const seeded = await seedHierarchy(adapter);

    try {
      await use({ appUrl, adapter, seeded });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  },
});

export { expect };

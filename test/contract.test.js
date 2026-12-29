import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GitLabAdapter } from '../src/adapters/gitlab.js';
import { JiraAdapter } from '../src/adapters/jira.js';
import { LocalSqliteAdapter } from '../src/adapters/local.js';
import { UNIFIED_WORK_ITEM_FIELDS } from '../src/work-items.js';

function jsonResponse(body, status = 200) {
  if (status === 204) {
    return new Response(null, { status: 204 });
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createInMemoryJiraAdapter() {
  let seq = 1;
  /** @type {Map<string, any>} */
  const issues = new Map();

  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : null;

    if (url.includes('/rest/api/3/search/jql') && method === 'POST') {
      return jsonResponse({ issues: [...issues.values()], isLast: true });
    }
    if (url.includes('/rest/api/3/user/search')) {
      return jsonResponse([
        { accountId: 'acc-alice', displayName: 'Alice' },
        { accountId: 'acc-bob', displayName: 'Bob' },
      ]);
    }
    if (url.includes('/sprint')) {
      return jsonResponse({ values: [{ id: 10, name: 'Sprint 1', state: 'active' }] });
    }
    if (url.endsWith('/rest/api/3/issue') && method === 'POST') {
      const key = `PH-${seq++}`;
      const f = body.fields;
      const issue = {
        key,
        fields: {
          summary: f.summary ?? '',
          description: f.description ?? null,
          issuetype: { name: f.issuetype?.name ?? 'Task' },
          status: { name: 'Backlog' },
          priority: { name: f.priority?.name ?? 'Medium' },
          assignee: f.assignee
            ? { displayName: f.assignee.accountId === 'acc-alice' ? 'Alice' : 'Bob' }
            : null,
          labels: Array.isArray(f.labels) ? [...f.labels] : [],
          parent: f.parent?.key ? { key: f.parent.key } : undefined,
          created: new Date().toISOString(),
          updated: new Date().toISOString(),
        },
      };
      issues.set(key, issue);
      return jsonResponse({ key }, 201);
    }
    const issueMatch = url.match(/\/rest\/api\/3\/issue\/([^/?]+)$/);
    if (issueMatch) {
      const key = decodeURIComponent(issueMatch[1]);
      if (method === 'GET') {
        const issue = issues.get(key);
        return issue ? jsonResponse(issue) : jsonResponse({ errorMessages: ['Not found'] }, 404);
      }
      if (method === 'PUT') {
        const issue = issues.get(key);
        if (!issue) return jsonResponse({ errorMessages: ['Not found'] }, 404);
        const f = body.fields;
        if (f.summary !== undefined) issue.fields.summary = f.summary;
        if (f.labels !== undefined) issue.fields.labels = [...f.labels];
        if (f.priority !== undefined) issue.fields.priority = { name: f.priority.name };
        issue.fields.updated = new Date().toISOString();
        return jsonResponse(null, 204);
      }
      if (method === 'DELETE') {
        issues.delete(key);
        return jsonResponse(null, 204);
      }
    }
    if (url.includes('/transitions')) {
      if (method === 'GET') {
        return jsonResponse({
          transitions: [
            { id: '1', name: 'To Do', to: { name: 'To Do', statusCategory: { key: 'new' } } },
            {
              id: '2',
              name: 'In Progress',
              to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
            },
            { id: '3', name: 'Done', to: { name: 'Done', statusCategory: { key: 'done' } } },
          ],
        });
      }
      return jsonResponse(null, 204);
    }
    return jsonResponse({ error: `Unexpected Jira request: ${method} ${url}` }, 500);
  };

  return new JiraAdapter({
    config: {
      baseUrl: 'https://example.atlassian.net',
      email: 'a@b.com',
      apiToken: 'tok',
      projectKey: 'PH',
      boardId: '7',
    },
    fetchImpl,
  });
}

function createInMemoryGitLabAdapter() {
  let seq = 1;
  /** @type {Map<string, any>} */
  const issues = new Map();

  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : null;

    if (url.includes('/api/v4/users')) {
      return jsonResponse([
        { id: 1, name: 'Alice', username: 'alice' },
        { id: 2, name: 'Bob', username: 'bob' },
      ]);
    }
    if (url.includes('/milestones')) {
      return jsonResponse([{ id: 10, title: 'Sprint 1', state: 'active' }]);
    }
    if (url.includes('/issues?') && method === 'GET') {
      return jsonResponse([...issues.values()]);
    }
    if (url.endsWith('/issues') && method === 'POST') {
      const iid = seq++;
      const labels =
        typeof body.labels === 'string'
          ? body.labels
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      const issue = {
        iid,
        title: body.title ?? '',
        description: body.description ?? '',
        state: 'opened',
        labels,
        assignees: body.assignee_ids?.includes(1)
          ? [{ name: 'Alice' }]
          : body.assignee_ids?.includes(2)
            ? [{ name: 'Bob' }]
            : [],
        milestone: body.milestone_id === 10 ? { title: 'Sprint 1' } : null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        web_url: `https://gitlab.example.com/group/proj/-/issues/${iid}`,
      };
      issues.set(String(iid), issue);
      return jsonResponse(issue, 201);
    }
    const issueMatch = url.match(/\/issues\/([^/?]+)$/);
    if (issueMatch) {
      const iid = decodeURIComponent(issueMatch[1]);
      if (method === 'GET') {
        const issue = issues.get(iid);
        return issue ? jsonResponse(issue) : jsonResponse({ message: 'Not found' }, 404);
      }
      if (method === 'PUT') {
        const issue = issues.get(iid);
        if (!issue) return jsonResponse({ message: 'Not found' }, 404);
        if (body.title !== undefined) issue.title = body.title;
        if (body.description !== undefined) issue.description = body.description;
        if (typeof body.labels === 'string') {
          issue.labels = body.labels
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
        }
        issue.updated_at = new Date().toISOString();
        return jsonResponse(issue);
      }
      if (method === 'DELETE') {
        issues.delete(iid);
        return jsonResponse(null, 204);
      }
    }
    return jsonResponse({ error: `Unexpected GitLab request: ${method} ${url}` }, 500);
  };

  return new GitLabAdapter({
    config: { baseUrl: 'https://gitlab.example.com', token: 'tok', projectId: 'group/proj' },
    fetchImpl,
  });
}

const ADAPTER_FACTORIES = [
  ['local', () => new LocalSqliteAdapter({ dbPath: ':memory:' })],
  ['jira', () => createInMemoryJiraAdapter()],
  ['gitlab', () => createInMemoryGitLabAdapter()],
];

describe('Source-of-Truth Adapter Contract Suite', () => {
  for (const [name, createAdapter] of ADAPTER_FACTORIES) {
    describe(`[${name}]`, () => {
      it('advertises unified Work Item fields in metadata capabilities', async () => {
        const adapter = createAdapter();
        try {
          const meta = adapter.getMetadata();
          assert.equal(meta.type, name);
          for (const field of UNIFIED_WORK_ITEM_FIELDS) {
            assert.ok(
              meta.capabilities.fields.includes(field),
              `${name} metadata should advertise field "${field}"`
            );
          }
        } finally {
          await adapter.close();
        }
      });

      it('persists and hydrates labels across create, get, list, and update for all kinds', async () => {
        const adapter = createAdapter();
        try {
          const f = await adapter.createItem('feature', {
            title: 'Alpha Feature',
            status: 'backlog',
            priority: 'high',
            assignee: 'Alice',
            team: 'Platform',
            labels: ['alpha', 'core'],
          });
          assert.deepEqual(f.labels, ['alpha', 'core']);

          const p = await adapter.createItem('pbi', {
            feature_id: f.id,
            title: 'Alpha PBI',
            status: 'backlog',
            priority: 'medium',
            assignee: 'Bob',
            team: 'Web',
            labels: ['pbi-tag'],
          });
          assert.deepEqual(p.labels, ['pbi-tag']);

          const t = await adapter.createItem('task', {
            pbi_id: p.id,
            title: 'Alpha Task',
            status: 'todo',
            priority: 'low',
            labels: ['task-tag'],
          });
          assert.deepEqual(t.labels, ['task-tag']);

          const gotPbi = await adapter.getItem('pbi', p.id);
          assert.deepEqual(gotPbi.labels, ['pbi-tag']);
          const updatedPbi = await adapter.updateItem('pbi', p.id, { labels: ['updated'] });
          assert.deepEqual(updatedPbi.labels, ['updated']);

          const listedTasks = await adapter.listItems('task', { pbiId: p.id });
          assert.equal(listedTasks.length, 1);
          assert.ok(Array.isArray(listedTasks[0].labels));

          await adapter.deleteItem('task', t.id);
          const remaining = await adapter.listItems('task', { pbiId: p.id });
          assert.equal(remaining.length, 0);
        } finally {
          await adapter.close();
        }
      });

      it('filters Hierarchy Tree accurately by assignee, team, and label', async () => {
        const adapter = createAdapter();
        try {
          const f1 = await adapter.createItem('feature', {
            title: 'Match Feature',
            status: 'backlog',
            priority: 'high',
            assignee: 'Alice',
            team: 'Platform',
            labels: ['target-label'],
          });
          const f2 = await adapter.createItem('feature', {
            title: 'Other Feature',
            status: 'backlog',
            priority: 'low',
            assignee: 'Bob',
            team: 'Mobile',
            labels: ['other-label'],
          });

          const byAssignee = await adapter.getTree({ assignee: 'Alice' });
          assert.ok(byAssignee.features.some((x) => x.id === f1.id));
          assert.ok(!byAssignee.features.some((x) => x.id === f2.id));

          if (name !== 'jira') {
            const byTeam = await adapter.getTree({ team: 'Platform' });
            assert.ok(byTeam.features.some((x) => x.id === f1.id));
            assert.ok(!byTeam.features.some((x) => x.id === f2.id));

            const byLabel = await adapter.getTree({ label: 'target-label' });
            assert.ok(byLabel.features.some((x) => x.id === f1.id));
            assert.ok(!byLabel.features.some((x) => x.id === f2.id));
          } else {
            const byLabel = await adapter.getTree({ label: 'target-label' });
            assert.ok(byLabel.features.some((x) => x.id === f1.id));
            assert.ok(!byLabel.features.some((x) => x.id === f2.id));
          }
        } finally {
          await adapter.close();
        }
      });

      it('returns PBI status options consistently from searchOptions', async () => {
        const adapter = createAdapter();
        try {
          const opts = await adapter.searchOptions({ field: 'status', kind: 'pbi' });
          assert.ok(opts.some((o) => o.value === 'backlog'));
          assert.ok(opts.some((o) => o.value === 'planned'));
        } finally {
          await adapter.close();
        }
      });
    });
  }
});

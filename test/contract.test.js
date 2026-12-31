import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LocalSqliteAdapter } from '../src/adapters/local.js';
import { ALLOWED_OPTION_FIELDS, UNIFIED_WORK_ITEM_FIELDS } from '../src/work-items.js';
import {
  createInMemoryGitHubAdapter,
  createInMemoryGitLabAdapter,
  createInMemoryJiraAdapter,
} from './helpers/mock-sources.js';

const ADAPTER_FACTORIES = [
  ['local', () => new LocalSqliteAdapter({ dbPath: ':memory:' })],
  ['jira', () => createInMemoryJiraAdapter()],
  ['gitlab', () => createInMemoryGitLabAdapter()],
  ['github', () => createInMemoryGitHubAdapter()],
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
          for (const field of ALLOWED_OPTION_FIELDS) {
            assert.ok(
              meta.capabilities.optionFields.includes(field),
              `${name} metadata should advertise optionField "${field}"`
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

      it('returns options consistently for all ALLOWED_OPTION_FIELDS from searchOptions', async () => {
        const adapter = createAdapter();
        try {
          await adapter.createItem('feature', {
            title: 'Option Search Feature',
            status: 'backlog',
            priority: 'high',
            assignee: 'Alice',
            team: 'Platform',
            iteration: 'Sprint 1',
            labels: ['contract-tag'],
          });

          for (const field of ALLOWED_OPTION_FIELDS) {
            const results = await adapter.searchOptions({ field, kind: 'pbi' });
            assert.ok(
              Array.isArray(results),
              `${name} searchOptions(${field}) should return array`
            );
            assert.ok(
              results.length > 0,
              `${name} searchOptions(${field}) should return at least one option`
            );
          }

          const statusOpts = await adapter.searchOptions({ field: 'status', kind: 'pbi' });
          assert.ok(statusOpts.some((o) => o.value === 'backlog'));
          assert.ok(statusOpts.some((o) => o.value === 'planned'));

          const labelOpts = await adapter.searchOptions({ field: 'labels', query: 'contract' });
          assert.ok(labelOpts.some((o) => o.value === 'contract-tag'));
        } finally {
          await adapter.close();
        }
      });
    });
  }
});

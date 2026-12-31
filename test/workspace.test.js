import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildWorkItemDraft,
  buildWorkItemPatch,
  createWorkspaceController,
} from '../web/src/workspace.ts';

function createSampleTree() {
  return {
    features: [
      {
        id: '1',
        key: 'FEA-1',
        title: 'Auth',
        description: 'Auth flow',
        status: 'in_progress',
        priority: 'high',
        assignee: 'Alice',
        team: 'Platform',
        iteration: 'Sprint 1',
        labels: ['security'],
        sort_order: 0,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        pbis: [
          {
            id: '10',
            key: 'PBI-10',
            feature_id: '1',
            title: 'Login',
            description: 'Login form',
            acceptance_criteria: '',
            status: 'planned',
            priority: 'medium',
            assignee: 'Bob',
            team: 'Web',
            iteration: 'Sprint 1',
            labels: ['ui'],
            story_points: 3,
            sort_order: 0,
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
            tasks: [
              {
                id: '100',
                key: 'TSK-100',
                pbi_id: '10',
                title: 'First task',
                description: '',
                status: 'todo',
                priority: 'medium',
                assignee: '',
                team: '',
                iteration: '',
                labels: [],
                estimate_hours: 2,
                sort_order: 0,
                created_at: '2026-01-01T00:00:00Z',
                updated_at: '2026-01-01T00:00:00Z',
              },
              {
                id: '101',
                key: 'TSK-101',
                pbi_id: '10',
                title: 'Second task',
                description: '',
                status: 'todo',
                priority: 'low',
                assignee: '',
                team: '',
                iteration: '',
                labels: [],
                estimate_hours: 1,
                sort_order: 1,
                created_at: '2026-01-01T00:00:00Z',
                updated_at: '2026-01-01T00:00:00Z',
              },
            ],
            metrics: { taskCount: 2, taskDoneCount: 0 },
          },
        ],
        metrics: { pbiCount: 1, pbiDoneCount: 0, taskCount: 2, taskDoneCount: 0, storyPoints: 3 },
      },
      {
        id: '2',
        key: 'FEA-2',
        title: 'Billing',
        description: 'Stripe billing',
        status: 'backlog',
        priority: 'medium',
        assignee: '',
        team: '',
        iteration: '',
        labels: [],
        sort_order: 1,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        pbis: [],
        metrics: { pbiCount: 0, pbiDoneCount: 0, taskCount: 0, taskDoneCount: 0, storyPoints: 0 },
      },
    ],
    standaloneTasks: [],
    stats: null,
  };
}

function createMemoryHistory(initialSearch = '') {
  let search = initialSearch;
  return {
    getSearch: () => search,
    replaceSearch: (next) => {
      search = next;
    },
    current: () => search,
  };
}

function createFakeTransport({ sourceType = 'local' } = {}) {
  let tree = createSampleTree();
  const calls = [];
  let failNextUpdate = null;

  const transport = {
    async fetchTree(filters, options) {
      calls.push({ op: 'fetchTree', filters, options });
      return {
        ...tree,
        source: { type: sourceType, label: sourceType, configured: true, capabilities: {} },
      };
    },
    async fetchOptions(field, query, options) {
      calls.push({ op: 'fetchOptions', field, query, options });
      if (field === 'status' && sourceType === 'jira') {
        return [{ id: '31', value: '31', label: 'In Progress' }];
      }
      return [{ value: 'Alice', label: 'Alice' }];
    },
    async createItem(kind, payload) {
      calls.push({ op: 'createItem', kind, payload });
      return { id: '999', ...payload };
    },
    async updateItem(kind, id, payload) {
      calls.push({ op: 'updateItem', kind, id, payload });
      if (failNextUpdate) {
        const err = failNextUpdate;
        failNextUpdate = null;
        throw err;
      }
      return { id, ...payload };
    },
    async deleteItem(kind, id) {
      calls.push({ op: 'deleteItem', kind, id });
      if (kind === 'feature') {
        tree = { ...tree, features: tree.features.filter((f) => String(f.id) !== String(id)) };
      }
      return { deleted: true, id };
    },
  };

  return {
    transport,
    calls,
    setTree: (next) => {
      tree = next;
    },
    failNextUpdateWith: (err) => {
      failNextUpdate = err;
    },
  };
}

describe('Workspace Controller', () => {
  it('restores initial URL deep-link state and keeps view/feature/pbi/item synced in one place', () => {
    const history = createMemoryHistory('?view=board&feature=1&pbi=10&item=task:100');
    const fake = createFakeTransport();
    const controller = createWorkspaceController({ transport: fake.transport, history });

    const snap = controller.getSnapshot();
    assert.equal(snap.view, 'board');
    assert.equal(snap.drillLevel, 2);
    assert.equal(snap.selectedFeatureId, '1');
    assert.equal(snap.selectedPbiId, '10');
    assert.deepEqual(snap.expandedTile, { kind: 'task', id: '100', stage: 'full' });

    controller.setView('hierarchy');
    assert.equal(history.current(), '?feature=1&pbi=10&item=task%3A100');

    controller.drillBackTo(1);
    assert.equal(history.current(), '?feature=1');
  });

  it('reconciles drill-down selection back to root when the selected feature is deleted', async () => {
    const history = createMemoryHistory('?feature=1&pbi=10');
    const fake = createFakeTransport();
    const toasts = [];
    const controller = createWorkspaceController({
      transport: fake.transport,
      history,
      onToast: (msg, isError) => toasts.push({ msg, isError: Boolean(isError) }),
    });

    await controller.refreshTree();
    assert.equal(controller.getSnapshot().drillLevel, 2);

    await controller.removeItem('feature', { id: '1', key: 'FEA-1', title: 'Auth' });
    assert.equal(controller.getSnapshot().drillLevel, 0);
    assert.equal(controller.getSnapshot().selectedFeatureId, null);
    assert.equal(controller.getSnapshot().selectedPbiId, null);
    assert.equal(history.current(), '');
    assert.ok(toasts.some((t) => t.msg === 'Deleted FEA-1.'));
  });

  it('builds unified create/edit drafts (including labels) and parses Jira transition selections', () => {
    const createDraft = buildWorkItemDraft('pbi', null, { feature_id: '1' });
    assert.equal(createDraft.labels, '');
    assert.equal(createDraft.feature_id, '1');
    assert.equal(createDraft.status, 'backlog');

    const createPayload = buildWorkItemPatch('pbi', {
      ...createDraft,
      title: 'New PBI',
      story_points: '5',
      labels: 'alpha, beta',
    });
    assert.equal(createPayload.story_points, 5);
    assert.deepEqual(createPayload.labels, ['alpha', 'beta']);

    const original = {
      id: '1',
      key: 'PH-1',
      title: 'Old',
      description: 'Original ADF text',
      status: 'backlog',
      priority: 'medium',
      assignee: '',
      team: '',
      iteration: '',
      labels: ['alpha'],
      target_date: null,
    };
    const editDraft = buildWorkItemDraft('feature', original);
    assert.equal(editDraft.labels, 'alpha');

    const editPayload = buildWorkItemPatch(
      'feature',
      { ...editDraft, status: 'transition:31', title: 'Renamed' },
      original
    );
    assert.equal(editPayload.title, 'Renamed');
    assert.equal(editPayload.transition_id, '31');
    assert.equal('status' in editPayload, false);
    assert.equal('description' in editPayload, false);
  });

  it('fetches live status options only when active source is jira', async () => {
    const localFake = createFakeTransport({ sourceType: 'local' });
    const localCtrl = createWorkspaceController({ transport: localFake.transport });
    await localCtrl.refreshTree();
    const localOpts = await localCtrl.loadLiveStatusOptions('task', 'TSK-1');
    assert.deepEqual(localOpts, []);
    assert.equal(localFake.calls.filter((c) => c.op === 'fetchOptions').length, 0);

    const jiraFake = createFakeTransport({ sourceType: 'jira' });
    const jiraCtrl = createWorkspaceController({ transport: jiraFake.transport });
    await jiraCtrl.refreshTree();
    const jiraOpts = await jiraCtrl.loadLiveStatusOptions('task', 'PH-1');
    assert.deepEqual(jiraOpts, [{ id: '31', value: '31', label: 'In Progress' }]);
  });

  it('surfaces 422 validOptions hints on status change failure', async () => {
    const fake = createFakeTransport();
    const toasts = [];
    const controller = createWorkspaceController({
      transport: fake.transport,
      onToast: (msg, isError) => toasts.push({ msg, isError: Boolean(isError) }),
    });
    const err = new Error('No matching transition.');
    err.status = 422;
    err.details = { field: 'status', validOptions: ['In Review', 'Done'] };
    fake.failNextUpdateWith(err);

    await controller.changeItemStatus('task', '100', 'done', 'TSK-100');
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].isError, true);
    assert.match(toasts[0].msg, /In Review, Done/);
  });

  it('optimistically reorders scoped items and rolls back on transport failure', async () => {
    const fake = createFakeTransport();
    const controller = createWorkspaceController({ transport: fake.transport });
    await controller.refreshTree();

    await controller.reorderWithinScope('task', 'tasks:10', '101', '100', false);
    assert.deepEqual(
      controller.getSnapshot().tree.features[0].pbis[0].tasks.map((t) => t.id),
      ['101', '100']
    );
    const rankCall = fake.calls.find((c) => c.op === 'updateItem' && String(c.id) === '101');
    assert.equal(rankCall.payload.rank_before, '100');
    assert.equal(rankCall.payload.sort_order, 0);

    // Roll back on failure
    fake.failNextUpdateWith(new Error('Network down'));
    await controller.reorderWithinScope('task', 'tasks:10', '100', '101', false);
    // Refreshed from fake tree -> original order restored
    assert.deepEqual(
      controller.getSnapshot().tree.features[0].pbis[0].tasks.map((t) => t.id),
      ['100', '101']
    );
  });

  it('loads fieldOptions for labels and priority', async () => {
    const fake = createFakeTransport();
    const controller = createWorkspaceController({
      transport: {
        ...fake.transport,
        fetchOptions: async (field, query = '') => {
          if (field === 'labels') {
            return [{ value: 'security', label: 'security' }].filter((o) =>
              o.value.includes(query)
            );
          }
          if (field === 'priority') {
            return [{ value: 'high', label: 'High' }];
          }
          return [];
        },
      },
    });

    await controller.loadFieldOptions('labels', 'sec');
    await controller.loadFieldOptions('priority');
    assert.deepEqual(controller.getSnapshot().fieldOptions.labels, [
      { value: 'security', label: 'security' },
    ]);
    assert.deepEqual(controller.getSnapshot().fieldOptions.priority, [
      { value: 'high', label: 'High' },
    ]);
  });
});

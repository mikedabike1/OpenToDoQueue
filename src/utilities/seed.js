import { LocalSqliteAdapter } from '../adapters/local.js';
import { DB_PATH } from '../config.js';
import { openDatabase } from '../db.js';

const SEED_FEATURES = [
  {
    feature: {
      title: 'Core Project Hierarchy',
      description: 'Define the relational data model and APIs for Features, PBIs, and Tasks.',
      status: 'in_progress',
      priority: 'critical',
      assignee: 'Alex',
      team: 'Platform',
      iteration: 'Sprint 1',
      target_date: '2027-01-15',
      sort_order: 0,
    },
    pbis: [
      {
        title: 'SQLite schema with cascade integrity',
        description: 'Store Features, PBIs, and Tasks in a single embedded database file.',
        acceptance_criteria:
          '- Foreign keys enabled on every connection\n- Deleting a Feature cascades to its PBIs and Tasks\n- Automatic readable keys (FEA-1, PBI-1, TSK-1)',
        status: 'done',
        priority: 'high',
        assignee: 'Alex',
        team: 'Platform',
        iteration: 'Sprint 1',
        story_points: 3,
        tasks: [
          {
            title: 'Create tables and indexes in src/db.js',
            status: 'done',
            priority: 'high',
            assignee: 'Alex',
            team: 'Platform',
            iteration: 'Sprint 1',
            estimate_hours: 2,
          },
          {
            title: 'Verify cascade delete behavior in unit tests',
            status: 'done',
            priority: 'medium',
            assignee: 'Sam',
            team: 'QA',
            iteration: 'Sprint 1',
            estimate_hours: 1.5,
          },
        ],
      },
      {
        title: 'REST API for backlog CRUD',
        description:
          'Expose validated JSON endpoints for creating, updating, and removing work items.',
        acceptance_criteria:
          '- /api/tree returns nested hierarchy with rollup metrics\n- Validation returns 400 with actionable error messages',
        status: 'in_progress',
        priority: 'high',
        assignee: 'Jordan',
        team: 'Platform',
        iteration: 'Sprint 1',
        story_points: 5,
        tasks: [
          {
            title: 'Implement feature and PBI endpoints',
            status: 'done',
            priority: 'high',
            assignee: 'Jordan',
            team: 'Platform',
            iteration: 'Sprint 1',
            estimate_hours: 3,
          },
          {
            title: 'Support moving tasks between PBIs',
            status: 'implementation',
            priority: 'medium',
            assignee: 'Jordan',
            team: 'Platform',
            iteration: 'Sprint 2',
            estimate_hours: 2,
          },
        ],
      },
    ],
  },
  {
    feature: {
      title: 'Planning & Tracking Interface',
      description: 'Clean web app for browsing, filtering, and editing Features, PBIs, and Tasks.',
      status: 'planned',
      priority: 'high',
      assignee: 'Taylor',
      team: 'Web',
      iteration: 'Sprint 2',
      target_date: '2027-02-01',
      sort_order: 1,
    },
    pbis: [
      {
        title: 'Collapsible hierarchy tree view',
        description:
          'Scan Features, expand child PBIs, and inspect task progress rollups in one place.',
        acceptance_criteria:
          '- Inline status dropdowns update immediately\n- Progress bars reflect completed child tasks',
        status: 'in_progress',
        priority: 'high',
        assignee: 'Taylor',
        team: 'Web',
        iteration: 'Sprint 2',
        story_points: 5,
        tasks: [
          {
            title: 'Build feature and PBI row templates',
            status: 'done',
            priority: 'high',
            assignee: 'Taylor',
            team: 'Web',
            iteration: 'Sprint 2',
            estimate_hours: 3,
          },
          {
            title: 'Add live search and priority filters',
            status: 'todo',
            priority: 'medium',
            assignee: 'Taylor',
            team: 'Web',
            iteration: 'Sprint 2',
            estimate_hours: 2.5,
          },
        ],
      },
      {
        title: 'Task board grouped by status',
        description:
          'Switch between the hierarchy outline and a status board for daily task execution.',
        acceptance_criteria:
          '- Shows To Do, In Progress, Blocked, and Done columns\n- Clicking any card opens the detail editor',
        status: 'planned',
        priority: 'medium',
        assignee: 'Morgan',
        team: 'Web',
        iteration: 'Sprint 2',
        story_points: 3,
        tasks: [
          {
            title: 'Render task columns with counts',
            status: 'todo',
            priority: 'medium',
            assignee: 'Morgan',
            team: 'Web',
            iteration: 'Sprint 2',
            estimate_hours: 2,
          },
        ],
      },
    ],
  },
  {
    feature: {
      title: 'Export & Backup Workflows',
      description: 'Keep local project data portable and easy to archive.',
      status: 'backlog',
      priority: 'low',
      assignee: '',
      team: 'Platform',
      iteration: 'Backlog',
      target_date: null,
      sort_order: 2,
    },
    pbis: [
      {
        title: 'JSON snapshot export',
        description: 'Download the entire project hierarchy for backups or external scripts.',
        acceptance_criteria: '- Exports features, PBIs, and tasks with stable keys',
        status: 'backlog',
        priority: 'low',
        assignee: '',
        team: 'Platform',
        iteration: 'Backlog',
        story_points: 2,
        tasks: [
          {
            title: 'Design export payload schema',
            status: 'todo',
            priority: 'low',
            assignee: '',
            team: 'Platform',
            iteration: 'Backlog',
            estimate_hours: 1,
          },
        ],
      },
    ],
  },
];

export async function seedDatabase(db) {
  const adapter = new LocalSqliteAdapter({ db });
  const existing = await adapter.listItems('feature');
  if (existing.length > 0) {
    console.log(`Database already has ${existing.length} feature(s). Skipping seed.`);
    return false;
  }

  for (const { feature, pbis } of SEED_FEATURES) {
    const createdFeature = await adapter.createItem('feature', feature);
    for (let pIdx = 0; pIdx < pbis.length; pIdx += 1) {
      const { tasks = [], ...pbiFields } = pbis[pIdx];
      const createdPbi = await adapter.createItem('pbi', {
        ...pbiFields,
        feature_id: createdFeature.id,
        sort_order: pIdx,
      });
      for (let tIdx = 0; tIdx < tasks.length; tIdx += 1) {
        await adapter.createItem('task', {
          ...tasks[tIdx],
          pbi_id: createdPbi.id,
          sort_order: tIdx,
        });
      }
    }
  }

  await adapter.createItem('task', {
    pbi_id: null,
    title: 'Document local backup command in README',
    description: 'Add a short note explaining how to copy data/project-harness.db safely.',
    status: 'todo',
    priority: 'low',
    assignee: 'Docs',
    team: 'Platform',
    iteration: 'Sprint 1',
    estimate_hours: 0.5,
    sort_order: 0,
  });

  console.log('Seeded database with sample Features, PBIs, and Tasks.');
  return true;
}

if (import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const db = openDatabase(DB_PATH);
  await seedDatabase(db);
  db.close();
}

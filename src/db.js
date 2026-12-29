import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DB_PATH } from './config.js';

export function openDatabase(dbPath = DB_PATH) {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    // dbPath comes from trusted server configuration, not request input.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA busy_timeout = 5000;');

  migrate(db);
  return db;
}

function ensureColumn(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

const TASKS_TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS tasks (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    key            TEXT UNIQUE,
    pbi_id         INTEGER,
    title          TEXT NOT NULL,
    description    TEXT NOT NULL DEFAULT '',
    status         TEXT NOT NULL DEFAULT 'todo'
                   CHECK (status IN ('todo', 'in_planning', 'implementation', 'ready_for_review', 'blocked', 'done')),
    priority       TEXT NOT NULL DEFAULT 'medium'
                   CHECK (priority IN ('low', 'medium', 'high', 'critical')),
    assignee       TEXT NOT NULL DEFAULT '',
    team           TEXT NOT NULL DEFAULT '',
    iteration      TEXT NOT NULL DEFAULT '',
    estimate_hours REAL,
    sort_order     INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    FOREIGN KEY (pbi_id) REFERENCES pbis(id) ON DELETE CASCADE
  );
`;

export function migrateLegacyTasksTable(db) {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tasks'")
    .get();
  if (!row || row.sql.includes('in_planning')) return false;

  ensureColumn(db, 'tasks', 'team', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'tasks', 'iteration', "TEXT NOT NULL DEFAULT ''");

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE tasks_migrated (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        key            TEXT UNIQUE,
        pbi_id         INTEGER,
        title          TEXT NOT NULL,
        description    TEXT NOT NULL DEFAULT '',
        status         TEXT NOT NULL DEFAULT 'todo'
                       CHECK (status IN ('todo', 'in_planning', 'implementation', 'ready_for_review', 'blocked', 'done')),
        priority       TEXT NOT NULL DEFAULT 'medium'
                       CHECK (priority IN ('low', 'medium', 'high', 'critical')),
        assignee       TEXT NOT NULL DEFAULT '',
        team           TEXT NOT NULL DEFAULT '',
        iteration      TEXT NOT NULL DEFAULT '',
        estimate_hours REAL,
        sort_order     INTEGER NOT NULL DEFAULT 0,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL,
        FOREIGN KEY (pbi_id) REFERENCES pbis(id) ON DELETE CASCADE
      );
      INSERT INTO tasks_migrated (
        id, key, pbi_id, title, description, status, priority,
        assignee, team, iteration, estimate_hours, sort_order, created_at, updated_at
      )
      SELECT
        id, key, pbi_id, title, description,
        CASE WHEN status = 'in_progress' THEN 'implementation' ELSE status END,
        priority, assignee, team, iteration, estimate_hours, sort_order, created_at, updated_at
      FROM tasks;
      DROP TABLE tasks;
      ALTER TABLE tasks_migrated RENAME TO tasks;
      COMMIT;
    `);
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
  return true;
}

export function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS features (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      key         TEXT UNIQUE,
      title       TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'backlog'
                  CHECK (status IN ('backlog', 'planned', 'in_progress', 'review', 'done')),
      priority    TEXT NOT NULL DEFAULT 'medium'
                  CHECK (priority IN ('low', 'medium', 'high', 'critical')),
      assignee    TEXT NOT NULL DEFAULT '',
      team        TEXT NOT NULL DEFAULT '',
      iteration   TEXT NOT NULL DEFAULT '',
      target_date TEXT,
      sort_order  INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pbis (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      key                 TEXT UNIQUE,
      feature_id          INTEGER NOT NULL,
      title               TEXT NOT NULL,
      description         TEXT NOT NULL DEFAULT '',
      acceptance_criteria TEXT NOT NULL DEFAULT '',
      status              TEXT NOT NULL DEFAULT 'backlog'
                          CHECK (status IN ('backlog', 'planned', 'in_progress', 'review', 'done')),
      priority            TEXT NOT NULL DEFAULT 'medium'
                          CHECK (priority IN ('low', 'medium', 'high', 'critical')),
      assignee            TEXT NOT NULL DEFAULT '',
      team                TEXT NOT NULL DEFAULT '',
      iteration           TEXT NOT NULL DEFAULT '',
      story_points        INTEGER,
      sort_order          INTEGER NOT NULL DEFAULT 0,
      created_at          TEXT NOT NULL,
      updated_at          TEXT NOT NULL,
      FOREIGN KEY (feature_id) REFERENCES features(id) ON DELETE CASCADE
    );

    ${TASKS_TABLE_DDL}

    CREATE TABLE IF NOT EXISTS agent_task_sessions (
      task_id      TEXT PRIMARY KEY,
      session_name TEXT NOT NULL,
      stage        TEXT NOT NULL,
      has_history  INTEGER NOT NULL DEFAULT 0,
      updated_at   TEXT NOT NULL
    );
  `);

  migrateLegacyTasksTable(db);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_pbis_feature_id ON pbis(feature_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_pbi_id ON tasks(pbi_id);
    CREATE INDEX IF NOT EXISTS idx_features_status ON features(status);
    CREATE INDEX IF NOT EXISTS idx_pbis_status ON pbis(status);
    CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
  `);

  // Safe additive migrations for existing databases created before adapter fields
  ensureColumn(db, 'features', 'assignee', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'features', 'team', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'features', 'iteration', "TEXT NOT NULL DEFAULT ''");

  ensureColumn(db, 'pbis', 'assignee', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'pbis', 'team', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'pbis', 'iteration', "TEXT NOT NULL DEFAULT ''");

  ensureColumn(db, 'tasks', 'team', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'tasks', 'iteration', "TEXT NOT NULL DEFAULT ''");

  ensureColumn(db, 'features', 'labels', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'pbis', 'labels', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'tasks', 'labels', "TEXT NOT NULL DEFAULT '[]'");

  db.exec(`
    CREATE TABLE IF NOT EXISTS comments (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      item_kind  TEXT NOT NULL,
      item_id    TEXT NOT NULL,
      author     TEXT NOT NULL DEFAULT 'Local User',
      body       TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS issue_links (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      source_key TEXT NOT NULL,
      target_key TEXT NOT NULL,
      link_type  TEXT NOT NULL DEFAULT 'Relates',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_comments_item ON comments(item_kind, item_id);
    CREATE INDEX IF NOT EXISTS idx_issue_links_source ON issue_links(source_key);
    CREATE INDEX IF NOT EXISTS idx_issue_links_target ON issue_links(target_key);
  `);
}

export function nowIso() {
  return new Date().toISOString();
}

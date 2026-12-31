import { DB_PATH } from '../config.js';
import { nowIso, openDatabase } from '../db.js';
import { ValidationError, parseId } from '../validation.js';
import {
  assertWorkItemKind,
  buildHierarchyTree,
  filterOptionsByQuery,
  getPriorityOptions,
  getStaticStatusOptions,
  parseLabels,
  unsupportedOptionsFieldError,
} from '../work-items.js';
import { SourceOfTruthAdapter } from './base.js';

const TABLE_BY_KIND = {
  feature: 'features',
  pbi: 'pbis',
  task: 'tasks',
};

const LABEL_BY_KIND = {
  feature: 'Feature',
  pbi: 'PBI',
  task: 'Task',
};

const KEY_PREFIX_BY_KIND = {
  feature: 'FEA-',
  pbi: 'PBI-',
  task: 'TSK-',
};

function serializeValue(key, val) {
  if (key === 'labels' && Array.isArray(val)) {
    return JSON.stringify(val);
  }
  return val;
}

function hydrateRow(row) {
  if (!row) return row;
  return { ...row, labels: parseLabels(row.labels) };
}

function buildUpdate(table, id, fields) {
  const keys = Object.keys(fields).filter((k) => fields[k] !== undefined);
  if (keys.length === 0) {
    throw new ValidationError('No valid fields provided to update.');
  }
  const sets = keys.map((k) => `${k} = ?`);
  const values = keys.map((k) => serializeValue(k, fields[k]));
  sets.push('updated_at = ?');
  values.push(nowIso());
  values.push(id);
  return {
    sql: `UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`,
    values,
  };
}

export class LocalSqliteAdapter extends SourceOfTruthAdapter {
  constructor({ dbPath = DB_PATH, db = null } = {}) {
    super({ type: 'local', label: 'Local SQLite', configured: true });
    this.dbPath = dbPath;
    this.db = db ?? openDatabase(dbPath);
  }

  /** @returns {Record<string, any>} */
  getMetadata() {
    return {
      ...super.getMetadata(),
      database: this.dbPath,
    };
  }

  /**
   * @param {string} sql query returning a single `max_order` column
   * @param {...any} params
   * @returns {number}
   */
  maxSortOrder(sql, ...params) {
    const row = /** @type {{ max_order: number } | undefined} */ (
      /** @type {unknown} */ (this.db.prepare(sql).get(...params))
    );
    return row?.max_order ?? -1;
  }

  assertExists(table, id, label) {
    const row = this.db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(id);
    if (!row) {
      throw new ValidationError(`${label} not found.`, 404);
    }
  }

  /** @param {{ field?: string, query?: string, kind?: string, id?: string }} [params] */
  async searchOptions({ field, query = '', kind = '' } = {}) {
    if (field === 'status') {
      return getStaticStatusOptions(kind, query);
    }

    if (field === 'priority') {
      return getPriorityOptions(query);
    }

    if (field === 'assignee' || field === 'team' || field === 'iteration') {
      const rows = this.db
        .prepare(
          `SELECT DISTINCT ${field} AS val FROM (
             SELECT ${field} FROM features
             UNION
             SELECT ${field} FROM pbis
             UNION
             SELECT ${field} FROM tasks
           )
           WHERE TRIM(${field}) <> ''
           ORDER BY LOWER(${field}) ASC`
        )
        .all();
      return filterOptionsByQuery(
        rows.map((r) => ({ value: r.val, label: r.val })),
        query
      );
    }

    if (field === 'labels') {
      const rows = this.db
        .prepare(
          `SELECT labels FROM features WHERE labels IS NOT NULL AND TRIM(labels) NOT IN ('', '[]')
           UNION ALL
           SELECT labels FROM pbis WHERE labels IS NOT NULL AND TRIM(labels) NOT IN ('', '[]')
           UNION ALL
           SELECT labels FROM tasks WHERE labels IS NOT NULL AND TRIM(labels) NOT IN ('', '[]')`
        )
        .all();
      const unique = new Set();
      for (const row of rows) {
        for (const label of parseLabels(row.labels)) {
          unique.add(label);
        }
      }
      const sorted = [...unique].sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: 'base' })
      );
      return filterOptionsByQuery(
        sorted.map((value) => ({ value, label: value })),
        query
      );
    }

    throw unsupportedOptionsFieldError(field);
  }

  async getTree(filters = {}) {
    const features = await this.listItems('feature');
    const pbis = await this.listItems('pbi');
    const tasks = await this.listItems('task');
    return buildHierarchyTree({ features, pbis, tasks }, filters);
  }

  async listItems(rawKind, options = {}) {
    const kind = assertWorkItemKind(rawKind);
    const table = TABLE_BY_KIND[kind];

    if (
      kind === 'pbi' &&
      options.featureId !== null &&
      options.featureId !== undefined &&
      options.featureId !== ''
    ) {
      const parsed = parseId(options.featureId, 'feature_id');
      return this.db
        .prepare('SELECT * FROM pbis WHERE feature_id = ? ORDER BY sort_order ASC, id ASC')
        .all(parsed)
        .map(hydrateRow);
    }

    if (kind === 'task') {
      if (options.pbiId === 'null' || options.pbiId === null) {
        return this.db
          .prepare('SELECT * FROM tasks WHERE pbi_id IS NULL ORDER BY sort_order ASC, id ASC')
          .all()
          .map(hydrateRow);
      }
      if (options.pbiId !== undefined && options.pbiId !== '') {
        const parsed = parseId(options.pbiId, 'pbi_id');
        return this.db
          .prepare('SELECT * FROM tasks WHERE pbi_id = ? ORDER BY sort_order ASC, id ASC')
          .all(parsed)
          .map(hydrateRow);
      }
    }

    return this.db
      .prepare(`SELECT * FROM ${table} ORDER BY sort_order ASC, id ASC`)
      .all()
      .map(hydrateRow);
  }

  async getItem(rawKind, rawId) {
    const kind = assertWorkItemKind(rawKind);
    const table = TABLE_BY_KIND[kind];
    const label = LABEL_BY_KIND[kind];
    const id = parseId(rawId, `${label} ID`);
    const row = hydrateRow(this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id));
    if (!row) throw new ValidationError(`${label} not found.`, 404);

    if (kind === 'feature') {
      const pbis = await this.listItems('pbi', { featureId: id });
      const enrichedPbis = await Promise.all(
        pbis.map(async (pbi) => ({
          ...pbi,
          tasks: await this.listItems('task', { pbiId: pbi.id }),
        }))
      );
      return { ...row, pbis: enrichedPbis };
    }

    if (kind === 'pbi') {
      const tasks = await this.listItems('task', { pbiId: id });
      return { ...row, tasks };
    }

    return row;
  }

  async createItem(rawKind, fields = {}) {
    const kind = assertWorkItemKind(rawKind);
    const table = TABLE_BY_KIND[kind];
    const prefix = KEY_PREFIX_BY_KIND[kind];
    const now = nowIso();
    const labelsJson = JSON.stringify(parseLabels(fields.labels));
    let id;

    if (kind === 'feature') {
      const maxOrder = this.maxSortOrder(
        'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM features'
      );
      const info = this.db
        .prepare(
          `INSERT INTO features (title, description, status, priority, assignee, team, iteration, labels, target_date, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          fields.title,
          fields.description ?? '',
          fields.status,
          fields.priority,
          fields.assignee ?? '',
          fields.team ?? '',
          fields.iteration ?? '',
          labelsJson,
          fields.target_date ?? null,
          fields.sort_order ?? maxOrder + 1,
          now,
          now
        );
      id = Number(info.lastInsertRowid);
    } else if (kind === 'pbi') {
      const featureId = parseId(fields.feature_id, 'feature_id');
      this.assertExists('features', featureId, 'Parent feature');
      const maxOrder = this.maxSortOrder(
        'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM pbis WHERE feature_id = ?',
        featureId
      );
      const info = this.db
        .prepare(
          `INSERT INTO pbis (feature_id, title, description, acceptance_criteria, status, priority, assignee, team, iteration, labels, story_points, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          featureId,
          fields.title,
          fields.description ?? '',
          fields.acceptance_criteria ?? '',
          fields.status,
          fields.priority,
          fields.assignee ?? '',
          fields.team ?? '',
          fields.iteration ?? '',
          labelsJson,
          fields.story_points ?? null,
          fields.sort_order ?? maxOrder + 1,
          now,
          now
        );
      id = Number(info.lastInsertRowid);
    } else {
      const pbiId =
        fields.pbi_id === null || fields.pbi_id === undefined
          ? null
          : parseId(fields.pbi_id, 'pbi_id');
      if (pbiId !== null) {
        this.assertExists('pbis', pbiId, 'Parent PBI');
      }
      const maxOrder =
        pbiId === null
          ? this.maxSortOrder(
              'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM tasks WHERE pbi_id IS NULL'
            )
          : this.maxSortOrder(
              'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM tasks WHERE pbi_id = ?',
              pbiId
            );
      const info = this.db
        .prepare(
          `INSERT INTO tasks (pbi_id, title, description, status, priority, assignee, team, iteration, labels, estimate_hours, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          pbiId,
          fields.title,
          fields.description ?? '',
          fields.status,
          fields.priority,
          fields.assignee ?? '',
          fields.team ?? '',
          fields.iteration ?? '',
          labelsJson,
          fields.estimate_hours ?? null,
          fields.sort_order ?? maxOrder + 1,
          now,
          now
        );
      id = Number(info.lastInsertRowid);
    }

    this.db.prepare(`UPDATE ${table} SET key = ? || id WHERE id = ?`).run(prefix, id);
    return hydrateRow(this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id));
  }

  async updateItem(rawKind, rawId, fields = {}) {
    const kind = assertWorkItemKind(rawKind);
    const table = TABLE_BY_KIND[kind];
    const label = LABEL_BY_KIND[kind];
    const id = parseId(rawId, `${label} ID`);
    this.assertExists(table, id, label);

    /** @type {Record<string, any>} */
    const next = { ...fields };
    if (kind === 'pbi' && next.feature_id !== undefined) {
      next.feature_id = parseId(next.feature_id, 'feature_id');
      this.assertExists('features', next.feature_id, 'Parent feature');
    } else if (kind === 'task' && next.pbi_id !== undefined && next.pbi_id !== null) {
      next.pbi_id = parseId(next.pbi_id, 'pbi_id');
      this.assertExists('pbis', next.pbi_id, 'Parent PBI');
    }

    const { sql, values } = buildUpdate(table, id, next);
    this.db.prepare(sql).run(...values);
    return hydrateRow(this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id));
  }

  async deleteItem(rawKind, rawId) {
    const kind = assertWorkItemKind(rawKind);
    const table = TABLE_BY_KIND[kind];
    const label = LABEL_BY_KIND[kind];
    const id = parseId(rawId, `${label} ID`);
    const info = this.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    if (info.changes === 0) throw new ValidationError(`${label} not found.`, 404);
    return { deleted: true, id };
  }

  // ---------------- COMMENTS ----------------
  async listComments(kind, rawId) {
    return this.db
      .prepare(
        'SELECT id, item_kind, item_id, author, body, created_at FROM comments WHERE item_kind = ? AND item_id = ? ORDER BY id ASC'
      )
      .all(String(kind), String(rawId));
  }

  async addComment(kind, rawId, body) {
    const text = String(body ?? '').trim();
    if (!text) {
      throw new ValidationError('Comment body cannot be empty.');
    }
    const createdAt = nowIso();
    const info = this.db
      .prepare(
        'INSERT INTO comments (item_kind, item_id, author, body, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(String(kind), String(rawId), 'Local User', text, createdAt);
    return this.db
      .prepare('SELECT id, item_kind, item_id, author, body, created_at FROM comments WHERE id = ?')
      .get(Number(info.lastInsertRowid));
  }

  // ---------------- ISSUE LINKS ----------------
  async listIssueLinks(_kind, rawId) {
    const key = String(rawId);
    const rows = this.db
      .prepare(
        'SELECT id, source_key, target_key, link_type, created_at FROM issue_links WHERE source_key = ? OR target_key = ? ORDER BY id ASC'
      )
      .all(key, key);
    return rows.map((row) => ({
      id: String(row.id),
      type: row.link_type,
      direction: row.source_key === key ? 'outward' : 'inward',
      targetKey: row.source_key === key ? row.target_key : row.source_key,
      created_at: row.created_at,
    }));
  }

  async addIssueLink(_kind, rawId, data = {}) {
    const targetKey = String(data.targetKey ?? '').trim();
    const linkType = String(data.type ?? 'Relates').trim() || 'Relates';
    if (!targetKey) {
      throw new ValidationError('targetKey is required.');
    }
    const createdAt = nowIso();
    const info = this.db
      .prepare(
        'INSERT INTO issue_links (source_key, target_key, link_type, created_at) VALUES (?, ?, ?, ?)'
      )
      .run(String(rawId), targetKey, linkType, createdAt);
    return {
      id: String(info.lastInsertRowid),
      type: linkType,
      direction: 'outward',
      targetKey,
      created_at: createdAt,
    };
  }

  async removeIssueLink(_kind, _rawId, linkId) {
    const id = parseId(linkId, 'link ID');
    const info = this.db.prepare('DELETE FROM issue_links WHERE id = ?').run(id);
    if (info.changes === 0) throw new ValidationError('Issue link not found.', 404);
    return { deleted: true, id: String(id) };
  }

  async close() {
    try {
      this.db.close();
    } catch {
      // Ignore if already closed
    }
  }
}

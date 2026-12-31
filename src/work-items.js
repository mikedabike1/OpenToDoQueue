import {
  FEATURE_STATUSES,
  PBI_STATUSES,
  PRIORITIES,
  STATUS_LABELS,
  TASK_STATUSES,
} from './config.js';
import { ValidationError, parseRefId } from './validation.js';

export const WORK_ITEM_KINDS = ['feature', 'pbi', 'task'];

export const ALLOWED_OPTION_FIELDS = [
  'assignee',
  'team',
  'iteration',
  'status',
  'priority',
  'labels',
];

export const UNIFIED_WORK_ITEM_FIELDS = [
  'title',
  'description',
  'assignee',
  'status',
  'team',
  'iteration',
  'priority',
  'labels',
];

const DEFAULT_STATUS_BY_KIND = {
  feature: 'backlog',
  pbi: 'backlog',
  task: 'todo',
};

const STATUSES_BY_KIND = {
  feature: FEATURE_STATUSES,
  pbi: PBI_STATUSES,
  task: TASK_STATUSES,
};

/**
 * @param {string} kind
 * @returns {'feature' | 'pbi' | 'task'}
 */
export function assertWorkItemKind(kind) {
  if (kind === 'feature' || kind === 'pbi' || kind === 'task') {
    return kind;
  }
  throw new ValidationError(
    `Invalid work item kind "${kind}". Allowed: ${WORK_ITEM_KINDS.join(', ')}.`,
    400,
    { kind, validOptions: WORK_ITEM_KINDS }
  );
}

/**
 * Normalizes labels stored as an array, JSON array string, or comma-separated string.
 * @param {unknown} raw
 * @returns {string[]}
 */
export function parseLabels(raw) {
  if (Array.isArray(raw)) {
    return raw
      .map((s) => String(s ?? '').trim())
      .filter(Boolean)
      .slice(0, 50);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed)
          ? parsed
              .map((s) => String(s ?? '').trim())
              .filter(Boolean)
              .slice(0, 50)
          : [];
      } catch {
        return [];
      }
    }
    return trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 50);
  }
  return [];
}

function asTrimmedString(value, fieldName, { required = false, maxLength = 200 } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new ValidationError(`${fieldName} is required.`);
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new ValidationError(`${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (required && !trimmed) {
    throw new ValidationError(`${fieldName} cannot be empty.`);
  }
  if (trimmed.length > maxLength) {
    throw new ValidationError(`${fieldName} must be ${maxLength} characters or fewer.`);
  }
  return trimmed;
}

function asEnum(value, allowed, fieldName, fallback) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new ValidationError(
      `Invalid ${fieldName}: "${value}". Allowed values: ${allowed.join(', ')}.`
    );
  }
  return value;
}

function asOptionalInteger(value, fieldName, { min = 0, max = 1000 } = {}) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new ValidationError(`${fieldName} must be an integer between ${min} and ${max}.`);
  }
  return num;
}

function asOptionalFloat(value, fieldName, { min = 0, max = 10000 } = {}) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new ValidationError(`${fieldName} must be a number between ${min} and ${max}.`);
  }
  return Math.round(num * 100) / 100;
}

function asOptionalDate(value, fieldName) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    throw new ValidationError(`${fieldName} must be a date in YYYY-MM-DD format.`);
  }
  return value.trim();
}

function extractWorkflowActions(body) {
  /** @type {Record<string, any>} */
  const actions = {};
  const transitionId = asTrimmedString(body.transition_id, 'transition_id', { maxLength: 64 });
  if (transitionId !== undefined) actions.transition_id = transitionId;

  const rankBefore = asTrimmedString(body.rank_before, 'rank_before', { maxLength: 64 });
  if (rankBefore !== undefined) actions.rank_before = rankBefore;

  const rankAfter = asTrimmedString(body.rank_after, 'rank_after', { maxLength: 64 });
  if (rankAfter !== undefined) actions.rank_after = rankAfter;

  return actions;
}

function applySharedWorkItemFields(body, fields, { maxLength = 120 } = {}) {
  const assignee = asTrimmedString(body.assignee, 'assignee', { maxLength });
  if (assignee !== undefined) fields.assignee = assignee;

  const team = asTrimmedString(body.team, 'team', { maxLength });
  if (team !== undefined) fields.team = team;

  const iteration = asTrimmedString(body.iteration, 'iteration', { maxLength });
  if (iteration !== undefined) fields.iteration = iteration;

  if (body.labels !== undefined) {
    if (Array.isArray(body.labels)) {
      fields.labels = body.labels
        .map((l) => String(l ?? '').trim())
        .filter(Boolean)
        .slice(0, 50);
    } else if (typeof body.labels === 'string') {
      fields.labels = body.labels
        .split(',')
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 50);
    } else if (body.labels === null) {
      fields.labels = [];
    } else {
      throw new ValidationError('labels must be an array of strings or comma-separated string.');
    }
  }
}

/**
 * Validates and splits a Work Item payload into persisted `fields` and operational
 * `actions` (such as `transition_id`, `rank_before`, `rank_after`).
 *
 * @param {'feature' | 'pbi' | 'task'} kind
 * @param {Record<string, any>} body
 * @param {{ partial?: boolean }} [options]
 * @returns {{ fields: Record<string, any>, actions: Record<string, any> }}
 */
export function parseWorkItemInput(kind, body = {}, { partial = false } = {}) {
  const validKind = assertWorkItemKind(kind);
  /** @type {Record<string, any>} */
  const fields = {};

  if (validKind === 'pbi' && (!partial || body.feature_id !== undefined)) {
    fields.feature_id = parseRefId(body.feature_id, 'feature_id');
  }

  if (validKind === 'task') {
    if (body.pbi_id !== undefined) {
      fields.pbi_id =
        body.pbi_id === null || body.pbi_id === '' ? null : parseRefId(body.pbi_id, 'pbi_id');
    } else if (!partial) {
      fields.pbi_id = null;
    }
  }

  const title = asTrimmedString(body.title, 'title', { required: !partial, maxLength: 180 });
  if (title !== undefined) fields.title = title;

  const description = asTrimmedString(body.description, 'description', { maxLength: 4000 });
  if (description !== undefined) fields.description = description;

  if (validKind === 'pbi') {
    const acceptanceCriteria = asTrimmedString(body.acceptance_criteria, 'acceptance_criteria', {
      maxLength: 4000,
    });
    if (acceptanceCriteria !== undefined) fields.acceptance_criteria = acceptanceCriteria;
  }

  if (!partial || body.status !== undefined) {
    fields.status = asEnum(
      body.status,
      STATUSES_BY_KIND[validKind],
      'status',
      partial ? undefined : DEFAULT_STATUS_BY_KIND[validKind]
    );
  }
  if (!partial || body.priority !== undefined) {
    fields.priority = asEnum(body.priority, PRIORITIES, 'priority', partial ? undefined : 'medium');
  }

  applySharedWorkItemFields(body, fields);

  if (validKind === 'feature') {
    const targetDate = asOptionalDate(body.target_date, 'target_date');
    if (targetDate !== undefined) fields.target_date = targetDate;
  } else if (validKind === 'pbi') {
    const storyPoints = asOptionalInteger(body.story_points, 'story_points', { min: 0, max: 200 });
    if (storyPoints !== undefined) fields.story_points = storyPoints;
  } else if (validKind === 'task') {
    const estimateHours = asOptionalFloat(body.estimate_hours, 'estimate_hours', {
      min: 0,
      max: 1000,
    });
    if (estimateHours !== undefined) fields.estimate_hours = estimateHours;
  }

  const sortOrder = asOptionalInteger(body.sort_order, 'sort_order', { min: 0, max: 100000 });
  if (sortOrder !== undefined && sortOrder !== null) fields.sort_order = sortOrder;

  const actions = extractWorkflowActions(body);
  return { fields, actions };
}

/**
 * Extracts all supported Hierarchy Tree filter parameters from URLSearchParams or a plain object.
 * Single source of truth so HTTP handlers and adapters never drop filter fields.
 *
 * @param {URLSearchParams | Record<string, any>} source
 */
export function parseTreeFilters(source = {}) {
  const get = (key) =>
    source instanceof URLSearchParams ? (source.get(key) ?? '') : (source[key] ?? '');
  const refreshRaw = get('refresh');
  const refresh = refreshRaw === true || refreshRaw === '1' || refreshRaw === 'true';

  return {
    search: String(get('search') ?? ''),
    status: String(get('status') ?? ''),
    priority: String(get('priority') ?? ''),
    iteration: String(get('iteration') ?? ''),
    assignee: String(get('assignee') ?? ''),
    team: String(get('team') ?? ''),
    label: String(get('label') ?? ''),
    refresh,
  };
}

// ---------------- FIELD OPTIONS ----------------

export function filterOptionsByQuery(items, query = '') {
  const q = String(query ?? '')
    .trim()
    .toLowerCase();
  if (!q) return items;
  return items.filter(
    (opt) => opt.value.toLowerCase().includes(q) || opt.label.toLowerCase().includes(q)
  );
}

export function getStaticStatusOptions(kind, query = '') {
  const list = kind === 'task' ? TASK_STATUSES : kind === 'pbi' ? PBI_STATUSES : FEATURE_STATUSES;
  return filterOptionsByQuery(
    list.map((value) => ({ value, label: STATUS_LABELS[value] ?? value.replaceAll('_', ' ') })),
    query
  );
}

export function getPriorityOptions(query = '') {
  return filterOptionsByQuery(
    PRIORITIES.map((value) => ({
      value,
      label: value.charAt(0).toUpperCase() + value.slice(1),
    })),
    query
  );
}

export function unsupportedOptionsFieldError(field) {
  return new ValidationError(
    `Unsupported options field "${field}". Allowed: ${ALLOWED_OPTION_FIELDS.join(', ')}.`,
    400,
    { field, validOptions: ALLOWED_OPTION_FIELDS }
  );
}

// ---------------- HIERARCHY TREE & FILTERING ----------------

function groupTasksByPbi(tasks) {
  const tasksByPbi = new Map();
  const standaloneTasks = [];
  for (const task of tasks) {
    if (task.pbi_id === null || task.pbi_id === undefined || task.pbi_id === '') {
      standaloneTasks.push(task);
    } else {
      const key = String(task.pbi_id);
      if (!tasksByPbi.has(key)) tasksByPbi.set(key, []);
      tasksByPbi.get(key).push(task);
    }
  }
  return { tasksByPbi, standaloneTasks };
}

function groupPbisByFeature(pbis, tasksByPbi) {
  const pbisByFeature = new Map();
  for (const pbi of pbis) {
    const pbiTasks = tasksByPbi.get(String(pbi.id)) ?? [];
    const enrichedPbi = {
      ...pbi,
      tasks: pbiTasks,
      metrics: {
        taskCount: pbiTasks.length,
        taskDoneCount: pbiTasks.filter((t) => t.status === 'done').length,
      },
    };
    const fKey = String(pbi.feature_id);
    if (!pbisByFeature.has(fKey)) pbisByFeature.set(fKey, []);
    pbisByFeature.get(fKey).push(enrichedPbi);
  }
  return pbisByFeature;
}

function createItemFilter(filters = {}) {
  const { search, status, priority, iteration, assignee, team, label } = parseTreeFilters(filters);
  const q = search.trim().toLowerCase();
  const iterFilter = iteration.trim().toLowerCase();
  const assigneeFilter = assignee.trim().toLowerCase();
  const teamFilter = team.trim().toLowerCase();
  const labelFilter = label.trim().toLowerCase();
  const hasAttributeFilter = Boolean(
    status || priority || iterFilter || assigneeFilter || teamFilter || labelFilter
  );
  const hasFilter = Boolean(q || hasAttributeFilter);

  const matches = (item) => {
    const itemLabels = parseLabels(item.labels);
    if (priority && item.priority !== priority) return false;
    if (status && item.status !== status) return false;
    if (iterFilter && (item.iteration ?? '').trim().toLowerCase() !== iterFilter) return false;
    if (assigneeFilter && (item.assignee ?? '').trim().toLowerCase() !== assigneeFilter)
      return false;
    if (teamFilter && (item.team ?? '').trim().toLowerCase() !== teamFilter) return false;
    if (labelFilter && !itemLabels.some((l) => l.toLowerCase() === labelFilter)) return false;
    if (!q) return true;
    const hay = [
      item.key,
      item.title,
      item.description,
      item.acceptance_criteria,
      item.assignee,
      item.team,
      item.iteration,
      ...itemLabels,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  };

  return { hasFilter, hasAttributeFilter, matches };
}

function filterFeaturePbis(feature, allPbis, filter) {
  if (!filter.hasFilter) return allPbis;

  const featureSelfMatches = filter.matches(feature);
  const filteredPbis = allPbis
    .map((pbi) => {
      if (filter.matches(pbi)) return pbi;
      const matchingTasks = pbi.tasks.filter(filter.matches);
      if (matchingTasks.length > 0) return { ...pbi, tasks: matchingTasks };
      if (featureSelfMatches && !filter.hasAttributeFilter) return pbi;
      return null;
    })
    .filter(Boolean);

  if (!featureSelfMatches && filteredPbis.length === 0) return null;
  return filteredPbis;
}

function collectUniqueValues(items, field) {
  const values = new Set();
  for (const item of items) {
    const val = item[field]?.trim();
    if (val) values.add(val);
  }
  return [...values].sort((a, b) => a.localeCompare(b));
}

function collectUniqueLabels(items) {
  const values = new Set();
  for (const item of items) {
    for (const label of parseLabels(item.labels)) {
      values.add(label);
    }
  }
  return [...values].sort((a, b) => a.localeCompare(b));
}

function computeWorkspaceStats({ features, pbis, tasks, standaloneCount }) {
  const allItems = [...features, ...pbis, ...tasks];
  return {
    features: {
      total: features.length,
      done: features.filter((f) => f.status === 'done').length,
      inProgress: features.filter((f) => f.status === 'in_progress').length,
    },
    pbis: {
      total: pbis.length,
      done: pbis.filter((p) => p.status === 'done').length,
      inProgress: pbis.filter((p) => p.status === 'in_progress').length,
      storyPoints: pbis.reduce((sum, p) => sum + (p.story_points ?? 0), 0),
    },
    tasks: {
      total: tasks.length,
      done: tasks.filter((t) => t.status === 'done').length,
      inProgress: tasks.filter((t) =>
        ['in_planning', 'implementation', 'ready_for_review'].includes(t.status)
      ).length,
      blocked: tasks.filter((t) => t.status === 'blocked').length,
      standalone: standaloneCount,
    },
    iterations: collectUniqueValues(allItems, 'iteration'),
    teams: collectUniqueValues(allItems, 'team'),
    assignees: collectUniqueValues(allItems, 'assignee'),
    labels: collectUniqueLabels(allItems),
  };
}

/**
 * Assembles the nested Hierarchy Tree, applies Work Item filters, and computes rollup metrics.
 *
 * @param {{ features?: any[], pbis?: any[], tasks?: any[] }} collections
 * @param {Record<string, any>} [filters]
 */
export function buildHierarchyTree({ features = [], pbis = [], tasks = [] }, filters = {}) {
  const { tasksByPbi, standaloneTasks } = groupTasksByPbi(tasks);
  const pbisByFeature = groupPbisByFeature(pbis, tasksByPbi);
  const filter = createItemFilter(filters);

  const enrichedFeatures = [];
  for (const feature of features) {
    const allPbis = pbisByFeature.get(String(feature.id)) ?? [];
    const filteredPbis = filterFeaturePbis(feature, allPbis, filter);
    if (filteredPbis === null) continue;

    enrichedFeatures.push({
      ...feature,
      pbis: filteredPbis,
      metrics: {
        pbiCount: allPbis.length,
        pbiDoneCount: allPbis.filter((p) => p.status === 'done').length,
        taskCount: allPbis.reduce((sum, p) => sum + p.metrics.taskCount, 0),
        taskDoneCount: allPbis.reduce((sum, p) => sum + p.metrics.taskDoneCount, 0),
        storyPoints: allPbis.reduce((sum, p) => sum + (p.story_points ?? 0), 0),
      },
    });
  }

  return {
    features: enrichedFeatures,
    standaloneTasks: filter.hasFilter ? standaloneTasks.filter(filter.matches) : standaloneTasks,
    stats: computeWorkspaceStats({
      features,
      pbis,
      tasks,
      standaloneCount: standaloneTasks.length,
    }),
  };
}

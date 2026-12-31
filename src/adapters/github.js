import { GITHUB_CONFIG } from '../config.js';
import { ValidationError } from '../validation.js';
import {
  assertWorkItemKind,
  buildHierarchyTree,
  filterOptionsByQuery,
  getPriorityOptions,
  getStaticStatusOptions,
  unsupportedOptionsFieldError,
} from '../work-items.js';
import { SourceOfTruthAdapter } from './base.js';

function labelNames(issue) {
  return (issue?.labels ?? [])
    .map((l) => (typeof l === 'string' ? l : (l?.name ?? '')))
    .filter(Boolean);
}

function getScopedLabel(labels, prefix) {
  const found = (labels ?? []).find((l) => l.startsWith(prefix));
  return found ? found.slice(prefix.length) : '';
}

function replaceScopedLabel(labels, prefix, value) {
  const filtered = (labels ?? []).filter((l) => !l.startsWith(prefix));
  if (value !== undefined && value !== null && String(value).trim() !== '') {
    filtered.push(`${prefix}${String(value).trim()}`);
  }
  return filtered;
}

function resolveRepoParts(config) {
  const rawRepo = String(config.repo ?? '').trim();
  if (rawRepo.includes('/') && !config.owner) {
    const [owner, repo] = rawRepo.split('/', 2);
    return { owner: owner.trim(), repo: repo.trim() };
  }
  return {
    owner: String(config.owner ?? '').trim(),
    repo: rawRepo,
  };
}

function parseNextPageUrl(linkHeader) {
  if (!linkHeader) return null;
  const parts = String(linkHeader).split(',');
  for (const part of parts) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (match) return match[1];
  }
  return null;
}

export class GitHubAdapter extends SourceOfTruthAdapter {
  constructor({ config = GITHUB_CONFIG, fetchImpl = globalThis.fetch } = {}) {
    const baseUrl = (config.baseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
    const { owner, repo } = resolveRepoParts(config);
    const configured = Boolean(baseUrl && config.token && owner && repo);
    super({ type: 'github', label: 'GitHub', configured });
    this.config = { ...GITHUB_CONFIG, ...config, baseUrl, owner, repo };
    this.fetchImpl = fetchImpl;
  }

  /** @returns {Record<string, any>} */
  getMetadata() {
    return {
      ...super.getMetadata(),
      baseUrl: this.config.baseUrl || null,
      repo:
        this.config.owner && this.config.repo ? `${this.config.owner}/${this.config.repo}` : null,
    };
  }

  assertConfigured() {
    if (!this.configured) {
      throw new ValidationError(
        'GitHub adapter is not fully configured. Set GITHUB_TOKEN and GITHUB_REPO (owner/repo, or GITHUB_OWNER + GITHUB_REPO).',
        503
      );
    }
  }

  repoPath() {
    return `/repos/${encodeURIComponent(this.config.owner)}/${encodeURIComponent(this.config.repo)}`;
  }

  /**
   * @param {string} pathOrUrl
   * @param {{ method?: string, body?: any }} [options]
   * @returns {Promise<{ data: any, headers: Headers | null }>}
   */
  async requestWithHeaders(pathOrUrl, { method = 'GET', body = undefined } = {}) {
    this.assertConfigured();
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${this.config.baseUrl}${pathOrUrl}`;
    const res = await this.fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'project-harness',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (res.status === 204) return { data: null, headers: res.headers ?? null };
    const text = await res.text();
    /** @type {any} */
    let json;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }

    if (!res.ok) {
      const msg =
        (typeof json?.message === 'string' ? json.message : '') ||
        json?.error ||
        `GitHub API error (${res.status})`;
      throw new ValidationError(
        msg,
        res.status === 404 ? 404 : res.status >= 400 && res.status < 500 ? res.status : 502
      );
    }
    return { data: json, headers: res.headers ?? null };
  }

  async request(pathOrUrl, options = {}) {
    const { data } = await this.requestWithHeaders(pathOrUrl, options);
    return data;
  }

  async fetchPaginated(initialPath, maxPages = 10) {
    const items = [];
    let nextUrl = initialPath;
    for (let page = 0; page < maxPages && nextUrl; page += 1) {
      const { data, headers } = await this.requestWithHeaders(nextUrl);
      if (Array.isArray(data)) {
        items.push(...data);
      }
      nextUrl = parseNextPageUrl(headers?.get?.('link'));
    }
    return items;
  }

  classifyKind(issue) {
    const labels = labelNames(issue);
    if (labels.includes(this.config.featureLabel)) return 'feature';
    if (labels.includes(this.config.pbiLabel)) return 'pbi';
    return 'task';
  }

  isInternalLabel(label) {
    return (
      label === this.config.featureLabel ||
      label === this.config.pbiLabel ||
      label === this.config.taskLabel ||
      label.startsWith(this.config.statusPrefix) ||
      label.startsWith(this.config.priorityPrefix) ||
      label.startsWith(this.config.teamPrefix) ||
      label.startsWith(this.config.parentPrefix)
    );
  }

  /** @returns {Record<string, any>} */
  mapIssue(issue, kind) {
    const labels = labelNames(issue);
    const statusLabel = getScopedLabel(labels, this.config.statusPrefix);
    const defaultStatus = kind === 'task' ? 'todo' : 'backlog';
    const status = issue.state === 'closed' ? 'done' : statusLabel || defaultStatus;
    const priority = getScopedLabel(labels, this.config.priorityPrefix) || 'medium';
    const team = getScopedLabel(labels, this.config.teamPrefix);
    const parentNumber = getScopedLabel(labels, this.config.parentPrefix);
    const assigneeObj = issue.assignees?.[0] ?? issue.assignee ?? null;
    const assignee = assigneeObj ? (assigneeObj.login ?? assigneeObj.name ?? '') : '';
    const iteration = issue.milestone?.title ?? '';

    const freeformLabels = labels.filter((l) => !this.isInternalLabel(l));

    const common = {
      id: String(issue.number),
      key: `#${issue.number}`,
      title: issue.title ?? '',
      description: issue.body ?? '',
      status,
      priority,
      assignee,
      team,
      iteration,
      labels: freeformLabels,
      sort_order: 0,
      created_at: issue.created_at ?? new Date().toISOString(),
      updated_at: issue.updated_at ?? new Date().toISOString(),
      external_url: issue.html_url ?? '',
    };

    if (kind === 'feature') {
      return { ...common, target_date: null };
    }
    if (kind === 'pbi') {
      return {
        ...common,
        feature_id: parentNumber || '',
        acceptance_criteria: '',
        story_points: null,
      };
    }
    return {
      ...common,
      pbi_id: parentNumber || null,
      estimate_hours: null,
    };
  }

  async fetchRepoAssignees() {
    return this.fetchPaginated(`${this.repoPath()}/assignees?per_page=100`, 5);
  }

  async resolveAssignees(assignee) {
    if (!assignee) return [];
    const users = await this.fetchRepoAssignees();
    const target = assignee.trim().toLowerCase();
    const exact = users.find((u) => (u.login ?? '').toLowerCase() === target);
    if (exact?.login) return [exact.login];

    const validOptions = users.map((u) => u.login).filter(Boolean);
    throw new ValidationError(
      validOptions.length > 0
        ? `GitHub assignee "${assignee}" was not found among repo assignees. Valid assignees: ${validOptions.join(', ')}.`
        : `GitHub assignee "${assignee}" was not found and no assignable collaborators were returned.`,
      422,
      { field: 'assignee', value: assignee, validOptions }
    );
  }

  async fetchRepoMilestones() {
    return this.fetchPaginated(`${this.repoPath()}/milestones?state=all&per_page=100`, 5);
  }

  async resolveMilestoneNumber(iterationName) {
    if (!iterationName) return null;
    const milestones = await this.fetchRepoMilestones();
    const match = milestones.find(
      (m) => (m.title ?? '').toLowerCase() === iterationName.trim().toLowerCase()
    );
    if (match?.number !== undefined) return match.number;

    const validOptions = milestones.map((m) => m.title).filter(Boolean);
    throw new ValidationError(
      validOptions.length > 0
        ? `GitHub milestone/iteration "${iterationName}" was not found. Valid milestones: ${validOptions.join(', ')}.`
        : `GitHub milestone/iteration "${iterationName}" was not found and no milestones exist in this repository.`,
      422,
      { field: 'iteration', value: iterationName, validOptions }
    );
  }

  async searchAssigneeOptions(query) {
    const users = await this.fetchRepoAssignees();
    return filterOptionsByQuery(
      users.map((u) => ({
        value: u.login,
        label: u.login,
        id: u.id,
      })),
      query
    );
  }

  async searchIterationOptions(query) {
    const milestones = await this.fetchRepoMilestones();
    return filterOptionsByQuery(
      milestones.map((m) => ({
        value: m.title,
        label: m.title,
        id: m.number,
        meta: m.state ?? undefined,
      })),
      query
    );
  }

  async fetchRepoLabels() {
    return this.fetchPaginated(`${this.repoPath()}/labels?per_page=100`, 5);
  }

  async searchTeamOptions(query) {
    const labels = await this.fetchRepoLabels();
    const teams = labels
      .map((l) => l.name ?? '')
      .filter((name) => name.startsWith(this.config.teamPrefix))
      .map((name) => name.slice(this.config.teamPrefix.length))
      .filter(Boolean);
    return filterOptionsByQuery(
      teams.map((t) => ({ value: t, label: t })),
      query
    );
  }

  async searchLabelOptions(query) {
    const labels = await this.fetchRepoLabels();
    const options = labels
      .filter((l) => l?.name && !this.isInternalLabel(l.name))
      .map((l) => ({
        value: l.name,
        label: l.name,
        id: l.id,
        meta: l.description || undefined,
      }));
    return filterOptionsByQuery(options, query);
  }

  /** @param {{ field?: string, query?: string, kind?: string, id?: string }} [params] */
  async searchOptions({ field, query = '', kind = '' } = {}) {
    switch (field) {
      case 'assignee':
        return this.searchAssigneeOptions(query);
      case 'iteration':
        return this.searchIterationOptions(query);
      case 'team':
        return this.searchTeamOptions(query);
      case 'status':
        return getStaticStatusOptions(kind, query);
      case 'priority':
        return getPriorityOptions(query);
      case 'labels':
        return this.searchLabelOptions(query);
      default:
        throw unsupportedOptionsFieldError(field);
    }
  }

  async buildIssuePayload(data, kind, existingLabels = []) {
    let labels = [...existingLabels];
    const typeLabel =
      kind === 'feature'
        ? this.config.featureLabel
        : kind === 'pbi'
          ? this.config.pbiLabel
          : this.config.taskLabel;

    if (!labels.includes(typeLabel)) {
      labels = labels.filter(
        (l) =>
          l !== this.config.featureLabel &&
          l !== this.config.pbiLabel &&
          l !== this.config.taskLabel
      );
      labels.push(typeLabel);
    }

    const payload = {};
    if (data.title !== undefined) payload.title = data.title;
    if (data.description !== undefined) payload.body = data.description;

    if (data.status !== undefined) {
      labels = replaceScopedLabel(labels, this.config.statusPrefix, data.status);
      payload.state = data.status === 'done' ? 'closed' : 'open';
    }
    if (data.priority !== undefined) {
      labels = replaceScopedLabel(labels, this.config.priorityPrefix, data.priority);
    }
    if (data.team !== undefined) {
      labels = replaceScopedLabel(labels, this.config.teamPrefix, data.team);
    }

    if (kind === 'pbi' && data.feature_id !== undefined) {
      labels = replaceScopedLabel(labels, this.config.parentPrefix, data.feature_id);
    }
    if (kind === 'task' && data.pbi_id !== undefined) {
      labels = replaceScopedLabel(labels, this.config.parentPrefix, data.pbi_id ?? '');
    }

    if (data.labels !== undefined) {
      const internalLabels = labels.filter((l) => this.isInternalLabel(l));
      const freeform = (Array.isArray(data.labels) ? data.labels : [])
        .map((l) => String(l ?? '').trim())
        .filter((l) => l && !this.isInternalLabel(l));
      labels = [...internalLabels, ...freeform];
    }

    payload.labels = labels;

    if (data.assignee !== undefined) {
      payload.assignees = await this.resolveAssignees(data.assignee);
    }

    if (data.iteration !== undefined) {
      payload.milestone = await this.resolveMilestoneNumber(data.iteration);
    }

    return payload;
  }

  async fetchIssues() {
    const raw = await this.fetchPaginated(`${this.repoPath()}/issues?state=all&per_page=100`);
    return raw.filter((issue) => !issue.pull_request && issue.state_reason !== 'not_planned');
  }

  /** @param {Record<string, any>} [filters] */
  async getTree(filters = {}) {
    const issues = await this.fetchIssues();
    /** @type {any[]} */
    const features = [];
    /** @type {any[]} */
    const pbis = [];
    /** @type {any[]} */
    const tasks = [];

    for (const issue of issues) {
      const kind = this.classifyKind(issue);
      const mapped = this.mapIssue(issue, kind);
      if (kind === 'feature') features.push(mapped);
      else if (kind === 'pbi') pbis.push(mapped);
      else tasks.push(mapped);
    }

    return buildHierarchyTree({ features, pbis, tasks }, filters);
  }

  /** @param {string} rawKind @param {Record<string, any>} [options] */
  async listItems(rawKind, options = {}) {
    const kind = assertWorkItemKind(rawKind);
    const issues = await this.fetchIssues();
    const mapped = issues
      .filter((i) => this.classifyKind(i) === kind)
      .map((i) => this.mapIssue(i, kind));

    if (kind === 'pbi' && options.featureId) {
      return mapped.filter((p) => String(p.feature_id) === String(options.featureId));
    }
    if (kind === 'task') {
      if (options.pbiId === 'null' || options.pbiId === null) {
        return mapped.filter((t) => !t.pbi_id);
      }
      if (options.pbiId !== undefined && options.pbiId !== '') {
        return mapped.filter((t) => String(t.pbi_id) === String(options.pbiId));
      }
    }
    return mapped;
  }

  /** @param {string} rawKind @param {any} id */
  async getItem(rawKind, id) {
    const kind = assertWorkItemKind(rawKind);
    const issue = await this.request(`${this.repoPath()}/issues/${encodeURIComponent(id)}`);
    if (kind === 'feature') {
      const tree = await this.getTree();
      const match = tree.features.find((f) => f.id === String(issue.number));
      return match ?? { ...this.mapIssue(issue, 'feature'), pbis: [] };
    }
    if (kind === 'pbi') {
      const mapped = this.mapIssue(issue, 'pbi');
      const tasks = await this.listItems('task', { pbiId: String(issue.number) });
      return { ...mapped, tasks };
    }
    return this.mapIssue(issue, 'task');
  }

  /** @param {string} rawKind @param {Record<string, any>} fields */
  async createItem(rawKind, fields = {}) {
    const kind = assertWorkItemKind(rawKind);
    const body = await this.buildIssuePayload(fields, kind, []);
    const created = await this.request(`${this.repoPath()}/issues`, { method: 'POST', body });
    return this.mapIssue(created, kind);
  }

  /** @param {string} rawKind @param {any} id @param {Record<string, any>} fields */
  async updateItem(rawKind, id, fields = {}) {
    const kind = assertWorkItemKind(rawKind);
    const existing = await this.request(`${this.repoPath()}/issues/${encodeURIComponent(id)}`);
    const body = await this.buildIssuePayload(fields, kind, labelNames(existing));
    const updated = await this.request(`${this.repoPath()}/issues/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body,
    });
    return this.mapIssue(updated, kind);
  }

  /** @param {string} rawKind @param {any} id */
  async deleteItem(rawKind, id) {
    assertWorkItemKind(rawKind);
    await this.request(`${this.repoPath()}/issues/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { state: 'closed', state_reason: 'not_planned' },
    });
    return { deleted: true, id };
  }

  /** @param {string} rawKind @param {any} id */
  async listComments(rawKind, id) {
    assertWorkItemKind(rawKind);
    const comments = await this.fetchPaginated(
      `${this.repoPath()}/issues/${encodeURIComponent(id)}/comments?per_page=100`,
      5
    );
    return comments.map((c) => ({
      id: c.id,
      author: c.user?.login ?? 'github',
      body: c.body ?? '',
      created_at: c.created_at ?? new Date().toISOString(),
    }));
  }

  /** @param {string} rawKind @param {any} id @param {string} bodyText */
  async addComment(rawKind, id, bodyText) {
    assertWorkItemKind(rawKind);
    const comment = await this.request(
      `${this.repoPath()}/issues/${encodeURIComponent(id)}/comments`,
      {
        method: 'POST',
        body: { body: String(bodyText ?? '') },
      }
    );
    return {
      id: comment.id,
      author: comment.user?.login ?? 'github',
      body: comment.body ?? '',
      created_at: comment.created_at ?? new Date().toISOString(),
    };
  }
}

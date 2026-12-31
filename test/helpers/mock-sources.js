import { GitHubAdapter } from '../../src/adapters/github.js';
import { GitLabAdapter } from '../../src/adapters/gitlab.js';
import { JiraAdapter } from '../../src/adapters/jira.js';

export function jsonResponse(body, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createInitialJiraStatuses() {
  return [
    {
      name: 'Epic',
      statuses: [
        { id: '1', name: 'Backlog', statusCategory: { key: 'new', name: 'To Do' } },
        { id: '2', name: 'Planned', statusCategory: { key: 'new', name: 'To Do' } },
        {
          id: '3',
          name: 'In Progress',
          statusCategory: { key: 'indeterminate', name: 'In Progress' },
        },
        {
          id: '4',
          name: 'In Review',
          statusCategory: { key: 'indeterminate', name: 'In Progress' },
        },
        { id: '5', name: 'Done', statusCategory: { key: 'done', name: 'Done' } },
      ],
    },
    {
      name: 'Story',
      statuses: [
        { id: '1', name: 'Backlog', statusCategory: { key: 'new', name: 'To Do' } },
        { id: '2', name: 'Planned', statusCategory: { key: 'new', name: 'To Do' } },
        {
          id: '3',
          name: 'In Progress',
          statusCategory: { key: 'indeterminate', name: 'In Progress' },
        },
        {
          id: '4',
          name: 'In Review',
          statusCategory: { key: 'indeterminate', name: 'In Progress' },
        },
        { id: '5', name: 'Done', statusCategory: { key: 'done', name: 'Done' } },
      ],
    },
    {
      name: 'Task',
      statuses: [
        { id: '10', name: 'To Do', statusCategory: { key: 'new', name: 'To Do' } },
        {
          id: '11',
          name: 'In Planning',
          statusCategory: { key: 'indeterminate', name: 'In Progress' },
        },
        {
          id: '12',
          name: 'Implementation',
          statusCategory: { key: 'indeterminate', name: 'In Progress' },
        },
        {
          id: '13',
          name: 'Ready for Review',
          statusCategory: { key: 'indeterminate', name: 'In Progress' },
        },
        {
          id: '14',
          name: 'Blocked',
          statusCategory: { key: 'indeterminate', name: 'In Progress' },
        },
        { id: '15', name: 'Done', statusCategory: { key: 'done', name: 'Done' } },
      ],
    },
    {
      name: 'Sub-task',
      statuses: [
        { id: '10', name: 'To Do', statusCategory: { key: 'new', name: 'To Do' } },
        {
          id: '11',
          name: 'In Planning',
          statusCategory: { key: 'indeterminate', name: 'In Progress' },
        },
        {
          id: '12',
          name: 'Implementation',
          statusCategory: { key: 'indeterminate', name: 'In Progress' },
        },
        {
          id: '13',
          name: 'Ready for Review',
          statusCategory: { key: 'indeterminate', name: 'In Progress' },
        },
        {
          id: '14',
          name: 'Blocked',
          statusCategory: { key: 'indeterminate', name: 'In Progress' },
        },
        { id: '15', name: 'Done', statusCategory: { key: 'done', name: 'Done' } },
      ],
    },
  ];
}

export function createInMemoryJiraAdapter({
  users = [
    { accountId: 'a1', displayName: 'Alice', emailAddress: 'alice@example.com' },
    { accountId: 'a2', displayName: 'Bob', emailAddress: 'bob@example.com' },
  ],
  sprints = [{ id: 10, name: 'Sprint 1', state: 'active' }],
  priorities = [
    { id: '1', name: 'Highest', description: 'Critical urgency' },
    { id: '2', name: 'High', description: 'High urgency' },
    { id: '3', name: 'Medium', description: 'Medium urgency' },
    { id: '4', name: 'Low', description: 'Low urgency' },
  ],
  seedLabels = ['core', 'security'],
} = {}) {
  let seq = 1;
  const issues = new Map();
  const commentsByKey = new Map();
  const issueLinks = [];
  const projectStatuses = createInitialJiraStatuses();

  const collectLabels = () => {
    const all = new Set(seedLabels);
    for (const issue of issues.values()) {
      for (const l of issue.fields?.labels ?? []) all.add(l);
    }
    return [...all].sort((a, b) => a.localeCompare(b));
  };

  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const parsedUrl = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;

    if (parsedUrl.pathname === '/rest/api/3/search/jql') {
      return jsonResponse({ issues: [...issues.values()], isLast: true });
    }
    if (parsedUrl.pathname === '/rest/api/3/user/search') {
      const q = (parsedUrl.searchParams.get('query') ?? '').toLowerCase();
      const matched = q
        ? users.filter(
            (u) =>
              u.displayName.toLowerCase().includes(q) || u.emailAddress.toLowerCase().includes(q)
          )
        : users;
      return jsonResponse(matched);
    }
    if (parsedUrl.pathname === '/rest/agile/1.0/board') {
      return jsonResponse({ values: [{ id: 7, name: 'PH Board' }] });
    }
    if (parsedUrl.pathname.endsWith('/sprint')) {
      return jsonResponse({ values: sprints, isLast: true });
    }
    if (parsedUrl.pathname === '/rest/api/3/label') {
      const startAt = Number(parsedUrl.searchParams.get('startAt') ?? '0');
      const maxResults = Number(parsedUrl.searchParams.get('maxResults') ?? '100');
      const all = collectLabels();
      const slice = all.slice(startAt, startAt + maxResults);
      return jsonResponse({
        values: slice,
        isLast: startAt + slice.length >= all.length,
      });
    }
    if (parsedUrl.pathname === '/rest/api/3/priority') {
      return jsonResponse(priorities);
    }
    if (parsedUrl.pathname.endsWith('/statuses')) {
      return jsonResponse(projectStatuses);
    }
    if (parsedUrl.pathname === '/rest/agile/1.0/issue/rank' && method === 'PUT') {
      return jsonResponse(null, 204);
    }
    if (parsedUrl.pathname === '/rest/api/3/issueLink' && method === 'POST') {
      issueLinks.push(body);
      return jsonResponse(null, 201);
    }
    if (parsedUrl.pathname === '/rest/api/3/issue' && method === 'POST') {
      const key = `PH-${seq++}`;
      const f = body.fields ?? {};
      const issue = {
        id: String(seq),
        key,
        fields: {
          summary: f.summary ?? '',
          description: f.description ?? null,
          issuetype: f.issuetype ?? { name: 'Task' },
          status: { name: 'Backlog', statusCategory: { key: 'new' } },
          priority: f.priority ?? { name: 'Medium' },
          assignee: f.assignee
            ? (users.find((u) => u.accountId === f.assignee.accountId) ?? null)
            : null,
          customfield_10001: f.customfield_10001 ?? null,
          customfield_10020: f.customfield_10020
            ? [sprints.find((s) => s.id === f.customfield_10020) ?? { name: 'Sprint 1' }]
            : [],
          labels: Array.isArray(f.labels) ? f.labels : [],
          parent: f.parent ?? null,
          created: new Date().toISOString(),
          updated: new Date().toISOString(),
        },
      };
      issues.set(key, issue);
      return jsonResponse({ key }, 201);
    }

    const commentMatch = parsedUrl.pathname.match(/\/rest\/api\/3\/issue\/([^/]+)\/comment$/);
    if (commentMatch) {
      const key = decodeURIComponent(commentMatch[1]);
      if (!issues.has(key)) return jsonResponse({ errorMessages: ['Not found'] }, 404);
      const list = commentsByKey.get(key) ?? [];
      if (method === 'GET') return jsonResponse({ comments: list });
      if (method === 'POST') {
        const entry = {
          id: String(list.length + 1),
          author: { displayName: users[0]?.displayName ?? 'Alice' },
          body: body.body,
          created: new Date().toISOString(),
        };
        list.push(entry);
        commentsByKey.set(key, list);
        return jsonResponse(entry, 201);
      }
    }

    const transitionMatch = parsedUrl.pathname.match(
      /\/rest\/api\/3\/issue\/([^/]+)\/transitions$/
    );
    if (transitionMatch) {
      const key = decodeURIComponent(transitionMatch[1]);
      const issue = issues.get(key);
      if (!issue) return jsonResponse({ errorMessages: ['Not found'] }, 404);
      if (method === 'GET') {
        return jsonResponse({
          transitions: [
            {
              id: '1',
              name: 'Backlog',
              to: { name: 'Backlog', statusCategory: { key: 'new', name: 'To Do' } },
            },
            {
              id: '2',
              name: 'Planned',
              to: { name: 'Planned', statusCategory: { key: 'new', name: 'To Do' } },
            },
            {
              id: '3',
              name: 'In Progress',
              to: {
                name: 'In Progress',
                statusCategory: { key: 'indeterminate', name: 'In Progress' },
              },
            },
            {
              id: '4',
              name: 'Done',
              to: { name: 'Done', statusCategory: { key: 'done', name: 'Done' } },
            },
          ],
        });
      }
      if (method === 'POST') {
        const map = { 1: 'Backlog', 2: 'Planned', 3: 'In Progress', 4: 'Done' };
        issue.fields.status = { name: map[body?.transition?.id] ?? 'In Progress' };
        return jsonResponse(null, 204);
      }
    }

    const issueMatch = parsedUrl.pathname.match(/\/rest\/api\/3\/issue\/([^/]+)$/);
    if (issueMatch) {
      const key = decodeURIComponent(issueMatch[1]);
      const issue = issues.get(key);
      if (method === 'GET') {
        return issue ? jsonResponse(issue) : jsonResponse({ errorMessages: ['Not found'] }, 404);
      }
      if (method === 'PUT') {
        if (!issue) return jsonResponse({ errorMessages: ['Not found'] }, 404);
        Object.assign(issue.fields, body.fields ?? {});
        if (body.fields?.assignee) {
          issue.fields.assignee =
            users.find((u) => u.accountId === body.fields.assignee.accountId) ?? null;
        }
        issue.fields.updated = new Date().toISOString();
        return jsonResponse(null, 204);
      }
      if (method === 'DELETE') {
        issues.delete(key);
        return jsonResponse(null, 204);
      }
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
    cacheTtlMs: 0,
    fetchImpl,
  });
}

export function createInMemoryGitLabAdapter({
  users = [
    { id: 1, name: 'Alice', username: 'alice' },
    { id: 2, name: 'Bob', username: 'bob' },
  ],
  milestones = [{ id: 10, title: 'Sprint 1', state: 'active' }],
  seedLabels = ['team::Platform', 'team::Web', 'core', 'security'],
} = {}) {
  let seq = 1;
  const issues = new Map();
  const notesByIid = new Map();

  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const parsedUrl = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;

    if (parsedUrl.pathname === '/api/v4/users') {
      const q = (parsedUrl.searchParams.get('search') ?? '').toLowerCase();
      const matched = q
        ? users.filter(
            (u) => u.name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q)
          )
        : users;
      return jsonResponse(matched);
    }
    if (parsedUrl.pathname.endsWith('/milestones')) {
      const q = (parsedUrl.searchParams.get('search') ?? '').toLowerCase();
      const matched = q ? milestones.filter((m) => m.title.toLowerCase().includes(q)) : milestones;
      return jsonResponse(matched);
    }
    if (parsedUrl.pathname.endsWith('/labels')) {
      const q = (parsedUrl.searchParams.get('search') ?? '').toLowerCase();
      const seen = new Set(seedLabels);
      for (const issue of issues.values()) {
        for (const l of issue.labels ?? []) seen.add(l);
      }
      const list = [...seen]
        .filter((name) => !q || name.toLowerCase().includes(q))
        .map((name, idx) => ({ id: idx + 1, name }));
      return jsonResponse(list);
    }
    if (parsedUrl.pathname.endsWith('/issues') && method === 'GET') {
      return jsonResponse([...issues.values()]);
    }
    if (parsedUrl.pathname.endsWith('/issues') && method === 'POST') {
      const iid = seq++;
      const labels = Array.isArray(body.labels)
        ? body.labels
        : typeof body.labels === 'string'
          ? body.labels
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      const assigneeList = Array.isArray(body.assignee_ids)
        ? body.assignee_ids.map((id) => users.find((u) => u.id === id)).filter(Boolean)
        : [];
      const milestone = body.milestone_id
        ? (milestones.find((m) => m.id === body.milestone_id) ?? null)
        : null;
      const issue = {
        iid,
        title: body.title ?? '',
        description: body.description ?? '',
        state: 'opened',
        labels,
        assignees: assigneeList,
        milestone,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        web_url: `https://gitlab.example.com/group/proj/-/issues/${iid}`,
      };
      issues.set(String(iid), issue);
      return jsonResponse(issue, 201);
    }

    const notesMatch = parsedUrl.pathname.match(/\/issues\/([^/]+)\/notes$/);
    if (notesMatch) {
      const iid = decodeURIComponent(notesMatch[1]);
      if (!issues.has(iid)) return jsonResponse({ message: 'Not found' }, 404);
      const list = notesByIid.get(iid) ?? [];
      if (method === 'GET') return jsonResponse(list);
      if (method === 'POST') {
        const entry = {
          id: list.length + 1,
          author: { name: users[0]?.name ?? 'Alice', username: users[0]?.username ?? 'alice' },
          body: body.body,
          created_at: new Date().toISOString(),
        };
        list.push(entry);
        notesByIid.set(iid, list);
        return jsonResponse(entry, 201);
      }
    }

    const issueMatch = parsedUrl.pathname.match(/\/issues\/([^/?]+)$/);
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
        if (body.state_event === 'close') issue.state = 'closed';
        if (body.state_event === 'reopen') issue.state = 'opened';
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

export function createInMemoryGitHubAdapter() {
  let seq = 1;
  const issues = new Map();
  const commentsByNumber = new Map();
  const users = [
    { id: 1, login: 'Alice' },
    { id: 2, login: 'Bob' },
  ];
  const milestones = [{ number: 1, title: 'Sprint 1', state: 'open' }];

  const fetchImpl = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : {};
    const parsedUrl = new URL(url);

    if (parsedUrl.pathname.endsWith('/assignees')) {
      return jsonResponse(users);
    }
    if (parsedUrl.pathname.endsWith('/milestones')) {
      return jsonResponse(milestones);
    }
    if (parsedUrl.pathname.endsWith('/labels')) {
      const seen = new Set();
      for (const issue of issues.values()) {
        for (const l of issue.labels) seen.add(typeof l === 'string' ? l : l.name);
      }
      const list = [...seen].map((name, idx) => ({ id: idx + 1, name }));
      return jsonResponse(list);
    }
    if (parsedUrl.pathname.endsWith('/issues') && method === 'GET') {
      return jsonResponse([...issues.values()]);
    }
    if (parsedUrl.pathname.endsWith('/issues') && method === 'POST') {
      const number = seq++;
      const rawLabels = Array.isArray(body.labels) ? body.labels : [];
      const labels = rawLabels.map((name) => ({ name }));
      const assignees = Array.isArray(body.assignees)
        ? body.assignees.map((login) => users.find((u) => u.login === login)).filter(Boolean)
        : [];
      const milestone =
        body.milestone !== null && body.milestone !== undefined
          ? (milestones.find((m) => m.number === body.milestone) ?? null)
          : null;
      const issue = {
        number,
        title: body.title ?? '',
        body: body.body ?? '',
        state: 'open',
        state_reason: null,
        labels,
        assignees,
        milestone,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        html_url: `https://github.com/org/repo/issues/${number}`,
      };
      issues.set(String(number), issue);
      return jsonResponse(issue, 201);
    }

    const commentsMatch = parsedUrl.pathname.match(/\/issues\/([^/]+)\/comments$/);
    if (commentsMatch) {
      const number = decodeURIComponent(commentsMatch[1]);
      if (!issues.has(number)) return jsonResponse({ message: 'Not Found' }, 404);
      const list = commentsByNumber.get(number) ?? [];
      if (method === 'GET') return jsonResponse(list);
      if (method === 'POST') {
        const entry = {
          id: list.length + 1,
          user: { login: users[0]?.login ?? 'Alice' },
          body: body.body,
          created_at: new Date().toISOString(),
        };
        list.push(entry);
        commentsByNumber.set(number, list);
        return jsonResponse(entry, 201);
      }
    }

    const issueMatch = parsedUrl.pathname.match(/\/issues\/([^/?]+)$/);
    if (issueMatch) {
      const number = decodeURIComponent(issueMatch[1]);
      if (method === 'GET') {
        const issue = issues.get(number);
        return issue ? jsonResponse(issue) : jsonResponse({ message: 'Not Found' }, 404);
      }
      if (method === 'PATCH') {
        const issue = issues.get(number);
        if (!issue) return jsonResponse({ message: 'Not Found' }, 404);
        if (body.title !== undefined) issue.title = body.title;
        if (body.body !== undefined) issue.body = body.body;
        if (body.state !== undefined) issue.state = body.state;
        if (body.state_reason !== undefined) issue.state_reason = body.state_reason;
        if (Array.isArray(body.labels)) {
          issue.labels = body.labels.map((name) => ({ name }));
        }
        issue.updated_at = new Date().toISOString();
        return jsonResponse(issue);
      }
    }

    return jsonResponse({ error: `Unexpected GitHub request: ${method} ${url}` }, 500);
  };

  return new GitHubAdapter({
    config: { baseUrl: 'https://api.github.com', token: 'tok', owner: 'org', repo: 'repo' },
    fetchImpl,
  });
}

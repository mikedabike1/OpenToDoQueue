import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');
export const DIST_DIR = path.join(ROOT_DIR, 'dist');
export const DATA_DIR = path.join(ROOT_DIR, 'data');

export const PORT = Number.parseInt(process.env.PORT ?? '3000', 10);
export const HOST = process.env.HOST ?? '127.0.0.1';
export const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(DATA_DIR, 'project-harness.db');

export const SOURCE_OF_TRUTH = (process.env.SOURCE_OF_TRUTH ?? 'local').trim().toLowerCase();

export const JIRA_CONFIG = {
  baseUrl: process.env.JIRA_BASE_URL ?? '',
  email: process.env.JIRA_EMAIL ?? '',
  apiToken: process.env.JIRA_API_TOKEN ?? '',
  projectKey: process.env.JIRA_PROJECT_KEY ?? '',
  boardId: process.env.JIRA_BOARD_ID ?? '',
  featureIssueType: process.env.JIRA_FEATURE_ISSUE_TYPE ?? 'Epic',
  pbiIssueType: process.env.JIRA_PBI_ISSUE_TYPE ?? 'Story',
  taskIssueType: process.env.JIRA_TASK_ISSUE_TYPE ?? 'Sub-task',
  standaloneTaskIssueType: process.env.JIRA_STANDALONE_TASK_ISSUE_TYPE ?? 'Task',
  sprintField: process.env.JIRA_SPRINT_FIELD ?? 'customfield_10020',
  teamField: process.env.JIRA_TEAM_FIELD ?? 'customfield_10001',
  storyPointsField: process.env.JIRA_STORY_POINTS_FIELD ?? 'customfield_10016',
  acceptanceCriteriaField: process.env.JIRA_ACCEPTANCE_CRITERIA_FIELD ?? '',
  cacheTtlMs: Number.parseInt(process.env.JIRA_CACHE_TTL_MS ?? '15000', 10),
};

export const GITLAB_CONFIG = {
  baseUrl: process.env.GITLAB_BASE_URL ?? 'https://gitlab.com',
  token: process.env.GITLAB_TOKEN ?? '',
  projectId: process.env.GITLAB_PROJECT_ID ?? '',
  groupId: process.env.GITLAB_GROUP_ID ?? '',
  featureLabel: process.env.GITLAB_FEATURE_LABEL ?? 'type::feature',
  pbiLabel: process.env.GITLAB_PBI_LABEL ?? 'type::pbi',
  taskLabel: process.env.GITLAB_TASK_LABEL ?? 'type::task',
  statusPrefix: process.env.GITLAB_STATUS_PREFIX ?? 'status::',
  priorityPrefix: process.env.GITLAB_PRIORITY_PREFIX ?? 'priority::',
  teamPrefix: process.env.GITLAB_TEAM_PREFIX ?? 'team::',
  parentPrefix: process.env.GITLAB_PARENT_PREFIX ?? 'parent::',
};

const rawGithubRepo = (process.env.GITHUB_REPO ?? '').trim();
const [splitOwner, splitRepo] = rawGithubRepo.includes('/')
  ? rawGithubRepo.split('/', 2)
  : ['', rawGithubRepo];

export const GITHUB_CONFIG = {
  baseUrl: process.env.GITHUB_BASE_URL ?? 'https://api.github.com',
  token: process.env.GITHUB_TOKEN ?? '',
  owner: (process.env.GITHUB_OWNER ?? splitOwner ?? '').trim(),
  repo: (splitOwner ? splitRepo : (process.env.GITHUB_REPO ?? '')).trim(),
  featureLabel: process.env.GITHUB_FEATURE_LABEL ?? 'type::feature',
  pbiLabel: process.env.GITHUB_PBI_LABEL ?? 'type::pbi',
  taskLabel: process.env.GITHUB_TASK_LABEL ?? 'type::task',
  statusPrefix: process.env.GITHUB_STATUS_PREFIX ?? 'status::',
  priorityPrefix: process.env.GITHUB_PRIORITY_PREFIX ?? 'priority::',
  teamPrefix: process.env.GITHUB_TEAM_PREFIX ?? 'team::',
  parentPrefix: process.env.GITHUB_PARENT_PREFIX ?? 'parent::',
};

export const FEATURE_STATUSES = ['backlog', 'planned', 'in_progress', 'review', 'done'];
export const PBI_STATUSES = ['backlog', 'planned', 'in_progress', 'review', 'done'];
export const TASK_STATUSES = [
  'todo',
  'in_planning',
  'implementation',
  'ready_for_review',
  'blocked',
  'done',
];
export const AGENT_TASK_STATUSES = ['in_planning', 'implementation', 'ready_for_review'];
export const PRIORITIES = ['low', 'medium', 'high', 'critical'];

export const STATUS_LABELS = {
  backlog: 'Backlog',
  planned: 'Planned',
  todo: 'To Do',
  in_progress: 'In Progress',
  in_planning: 'In Planning',
  implementation: 'Implementation',
  ready_for_review: 'Ready for Review',
  review: 'In Review',
  blocked: 'Blocked',
  done: 'Done',
};

/**
 * Resolves the active agent CLI provider ('antigravity', 'gemini', or 'claude').
 * Defaults to 'antigravity', unless an explicit provider is set or the binary name matches claude/gemini.
 *
 * @param {string | undefined} rawProvider
 * @param {string | undefined} rawBin
 * @returns {'antigravity' | 'gemini' | 'claude'}
 */
export function resolveAgentProvider(rawProvider, rawBin) {
  const normalized = (rawProvider ?? '').trim().toLowerCase();
  if (normalized === 'antigravity' || normalized === 'agy') {
    return 'antigravity';
  }
  if (normalized === 'claude' || normalized === 'gemini') {
    return normalized;
  }
  const binName = rawBin ? path.basename(rawBin).toLowerCase() : '';
  if (binName.includes('claude')) {
    return 'claude';
  }
  if (binName.includes('gemini')) {
    return 'gemini';
  }
  return 'antigravity';
}

const DEFAULT_AGENT_BINS = {
  antigravity: 'agy',
  gemini: 'gemini',
  claude: 'claude',
};

const rawExplicitAgentBin = process.env.AGENT_BIN;
const inferredBin =
  rawExplicitAgentBin ?? process.env.AGY_BIN ?? process.env.GEMINI_BIN ?? process.env.CLAUDE_BIN;
const agentProvider = resolveAgentProvider(process.env.AGENT_PROVIDER, inferredBin);
const providerBinFallback =
  agentProvider === 'claude'
    ? process.env.CLAUDE_BIN
    : agentProvider === 'gemini'
      ? process.env.GEMINI_BIN
      : process.env.AGY_BIN;
const agentWorkdir =
  process.env.AGENT_WORKDIR ??
  process.env.AGY_WORKDIR ??
  process.env.GEMINI_WORKDIR ??
  process.env.CLAUDE_WORKDIR;

export const AGENT_CONFIG = {
  provider: agentProvider,
  bin: rawExplicitAgentBin ?? providerBinFallback ?? DEFAULT_AGENT_BINS[agentProvider],
  workdir: agentWorkdir ? path.resolve(agentWorkdir) : ROOT_DIR,
  extraArgs: (
    process.env.AGENT_ARGS ??
    process.env.AGY_ARGS ??
    process.env.GEMINI_ARGS ??
    process.env.CLAUDE_ARGS ??
    ''
  )
    .split(/\s+/)
    .filter(Boolean),
};

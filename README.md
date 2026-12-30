# Project Harness

An all-in-one project tracking webserver, web app, and pluggable **Source of Truth** backend for organizing **Features**, **PBIs** (Product Backlog Items), and **Tasks**.

Designed as a clean, zero-dependency Node.js 22 foundation that can later host agentic harness workflows. Agentic features are intentionally left out for now.

## Stack

- **Webserver**: Node.js 22 built-in `node:http` (serves both `/api/*` and compiled frontend assets from `dist/`)
- **Source of Truth Adapters** (`src/adapters/`):
  - `local` (**default**): Embedded SQLite via Node.js 22 built-in `node:sqlite` (`data/project-harness.db` with WAL mode and foreign-key cascades)
  - `jira`: Jira Cloud REST API v3 + Agile API (Epics → Stories → Sub-tasks)
  - `gitlab`: GitLab REST API v4 (scoped type/parent/status/team/priority labels + milestones/iterations)
- **Web App**: TypeScript + React (`web/`) built into `dist/` with Vite
- **Tests**: Node.js built-in test runner (`node --test`)

## Unified Fields

All three adapters pass through the core project-tracking fields on **Features**, **PBIs**, and **Tasks**:

- `title`
- `description`
- `assignee` (assignment)
- `status`
- `team` (team assignment)
- `iteration` (sprint / iteration name)
- `priority`
- `labels`

Additional hierarchy fields: `target_date` (features), `acceptance_criteria` & `story_points` (PBIs), `estimate_hours` (tasks).

## Quick Start

Requires **Node.js 22.5+**.

```bash
# Build the web app into dist/
npm run build:web

# Start with Local SQLite (default)
npm start

# Optional: populate sample Features, PBIs, and Tasks
npm run seed

# Development mode (auto-reloads on file changes)
npm run dev

# Run API, adapter, contract, and controller tests
npm test

# Run headless Playwright UI smoke tests (builds dist/ automatically)
npm run test:ui
```

Open **http://127.0.0.1:3000** in your browser.

## Attaching a Project Management (PM) Tool

By default, Project Harness stores Features, PBIs, and Tasks in the embedded `local` SQLite database (`data/project-harness.db`). To attach an external PM tool as the active **Source of Truth**, set `SOURCE_OF_TRUTH` and the adapter's credentials before starting the server.

### Jira Cloud (`SOURCE_OF_TRUTH=jira`)

1. Generate a Jira Cloud API token for your Atlassian account.
2. Export the required environment variables and start the server:

```bash
npm run build:web

SOURCE_OF_TRUTH=jira \
JIRA_BASE_URL=https://your-org.atlassian.net \
JIRA_EMAIL=you@example.com \
JIRA_API_TOKEN=your-api-token \
JIRA_PROJECT_KEY=PH \
npm start
```

3. Verify the connection by opening **http://127.0.0.1:3000** or checking `GET /api/source` (returns `"source": "jira"`).

- If your Jira project uses custom issue type names (defaults: `Epic`, `Story`, `Sub-task`, `Task`) or non-default custom field IDs for Sprint, Team, Story Points, or Acceptance Criteria, override them with the `JIRA_*` variables in [Configuration](#jira-adapter-source_of_truthjira).
- Optionally set `JIRA_BOARD_ID` if auto-detection finds multiple Agile boards.

### GitLab (`SOURCE_OF_TRUTH=gitlab`)

1. Create a GitLab personal or project access token with `api` scope.
2. Export the required environment variables and start the server:

```bash
npm run build:web

SOURCE_OF_TRUTH=gitlab \
GITLAB_BASE_URL=https://gitlab.com \
GITLAB_TOKEN=glpat-xxxxxxxxxxxx \
GITLAB_PROJECT_ID=group/project \
npm start
```

3. Verify the connection by checking `GET /api/source` (returns `"source": "gitlab"`).

- Project Harness maps Features, PBIs, Tasks, status, priority, team, and parent links using scoped GitLab labels (`type::*`, `status::*`, `priority::*`, `team::*`, `parent::*`). You can customize any label or prefix via the `GITLAB_*` variables in [Configuration](#gitlab-adapter-source_of_truthgitlab).

## Attaching a Local Coding Agent

Project Harness can attach a local coding agent CLI (such as `claude`) to Tasks on the **Task Board**, running each session inside a PTY (`python3` + `src/agent/pty-bridge.py`) and streaming live terminal output to the web UI.

### Prerequisites

- **Python 3** (`python3` on `PATH`) for the PTY bridge.
- A local coding agent CLI installed and authenticated on your machine (defaults to `claude`).

### Configure and Start

Set `AGENT_BIN`, `AGENT_WORKDIR`, and `AGENT_ARGS` (or their `CLAUDE_*` aliases) to point at your coding agent and target repository:

```bash
npm run build:web

AGENT_BIN=claude \
AGENT_WORKDIR=/path/to/your/repo \
AGENT_ARGS="" \
npm start
```

- `AGENT_BIN` defaults to `claude` (if omitted, `claude` must be on `PATH`).
- `AGENT_WORKDIR` defaults to the Project Harness repository root.
- `AGENT_ARGS` is split on whitespace and appended as extra flags when launching the agent.

### Using the Agent on the Task Board

1. Open the **Task Board** in the web UI.
2. Move a Task into an agent workflow stage (**In Planning**, **Implementation**, or **Ready for Review**). Project Harness automatically starts a PTY session (or resumes an existing one with `--resume` across stages).
3. Open the Task's terminal modal to view live output, respond to permission prompts or questions (`needs_input`), or send follow-up instructions.
4. Moving a Task to **Done** stops the active PTY session. Session `--resume` metadata is persisted in SQLite independently of whichever PM tool (`local`, `jira`, or `gitlab`) is active.

## Configuration

### Common

| Variable          | Default                   | Description                                                                             |
| ----------------- | ------------------------- | --------------------------------------------------------------------------------------- |
| `PORT`            | `3000`                    | Port for the HTTP server                                                                |
| `HOST`            | `127.0.0.1`               | Host interface to bind                                                                  |
| `SOURCE_OF_TRUTH` | `local`                   | Active adapter: `local`, `jira`, or `gitlab`                                            |
| `DB_PATH`         | `data/project-harness.db` | SQLite file path (when `SOURCE_OF_TRUTH=local`)                                         |
| `AGENT_BIN`       | `claude`                  | Local coding agent CLI binary invoked for Task Board sessions (also reads `CLAUDE_BIN`) |
| `AGENT_WORKDIR`   | repo root                 | Working directory for spawned agent PTY sessions (also reads `CLAUDE_WORKDIR`)          |
| `AGENT_ARGS`      | `""`                      | Optional extra CLI flags appended when launching the agent (also reads `CLAUDE_ARGS`)   |

### Jira Adapter (`SOURCE_OF_TRUTH=jira`)

| Variable                  | Default             | Description                                               |
| ------------------------- | ------------------- | --------------------------------------------------------- |
| `JIRA_BASE_URL`           | —                   | Jira instance URL (e.g. `https://your-org.atlassian.net`) |
| `JIRA_EMAIL`              | —                   | Atlassian account email                                   |
| `JIRA_API_TOKEN`          | —                   | Atlassian API token                                       |
| `JIRA_PROJECT_KEY`        | —                   | Target Jira project key (e.g. `PH`)                       |
| `JIRA_BOARD_ID`           | auto                | Optional Agile board ID for sprint lookups                |
| `JIRA_FEATURE_ISSUE_TYPE` | `Epic`              | Issue type mapped to Features                             |
| `JIRA_PBI_ISSUE_TYPE`     | `Story`             | Issue type mapped to PBIs                                 |
| `JIRA_TASK_ISSUE_TYPE`    | `Sub-task`          | Issue type mapped to Tasks                                |
| `JIRA_SPRINT_FIELD`       | `customfield_10020` | Custom field ID for Sprint / Iteration                    |
| `JIRA_TEAM_FIELD`         | `customfield_10001` | Custom field ID for Team                                  |
| `JIRA_STORY_POINTS_FIELD` | `customfield_10016` | Custom field ID for Story Points                          |

### GitLab Adapter (`SOURCE_OF_TRUTH=gitlab`)

| Variable                 | Default              | Description                                              |
| ------------------------ | -------------------- | -------------------------------------------------------- |
| `GITLAB_BASE_URL`        | `https://gitlab.com` | GitLab instance URL                                      |
| `GITLAB_TOKEN`           | —                    | GitLab personal/project access token                     |
| `GITLAB_PROJECT_ID`      | —                    | Numeric project ID or URL-encoded path (`group/project`) |
| `GITLAB_GROUP_ID`        | —                    | Optional group ID                                        |
| `GITLAB_FEATURE_LABEL`   | `type::feature`      | Label identifying Feature issues                         |
| `GITLAB_PBI_LABEL`       | `type::pbi`          | Label identifying PBI issues                             |
| `GITLAB_TASK_LABEL`      | `type::task`         | Label identifying Task issues                            |
| `GITLAB_STATUS_PREFIX`   | `status::`           | Scoped label prefix for status                           |
| `GITLAB_PRIORITY_PREFIX` | `priority::`         | Scoped label prefix for priority                         |
| `GITLAB_TEAM_PREFIX`     | `team::`             | Scoped label prefix for team assignment                  |
| `GITLAB_PARENT_PREFIX`   | `parent::`           | Scoped label prefix linking child issues to parent IID   |

## REST API

- `GET /api/health` — server health check and active source type
- `GET /api/source` — active source-of-truth adapter metadata and supported fields
- `GET /api/options?field=<field>&q=<query>&kind=<kind>&id=<id>` — search valid options within the active source (`assignee`, `team`, `iteration`, `status`, `priority`). Passing an Jira issue key in `id` with `field=status` returns live workflow transitions.
- `GET /api/tree?search=&status=&priority=&iteration=` — full nested hierarchy, standalone tasks, and rollup stats
- **Features**: `GET/POST /api/features`, `GET/PATCH/DELETE /api/features/:id`
- **PBIs**: `GET/POST /api/pbis?feature_id=`, `GET/PATCH/DELETE /api/pbis/:id`
- **Tasks**: `GET/POST /api/tasks?pbi_id=`, `GET/PATCH/DELETE /api/tasks/:id`
- **Agent Sessions**: `GET /api/agent/sessions`, `GET /api/agent/events` (SSE), `GET /api/agent/sessions/:taskId`, `GET /api/agent/sessions/:taskId/stream` (SSE), `POST /api/agent/sessions/:taskId/{start,input,resize,stop}`

Validation and unmatched remote reference errors (e.g. unknown Jira assignee, sprint, or transition; unknown GitLab assignee or milestone) fail loudly with HTTP `422` and include `{ error, details: { field, value, validOptions } }` so clients can surface valid choices directly.

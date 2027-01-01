# Project Harness

An all-in-one project tracking webserver, web app, and pluggable **Source of Truth** backend for organizing **Features**, **PBIs** (Product Backlog Items), and **Tasks**.

Designed as a clean, zero-dependency Node.js 22 foundation that can later host agentic harness workflows. Agentic features are intentionally left out for now.

## Stack

- **Webserver**: Node.js 22 built-in `node:http` (serves both `/api/*` and compiled frontend assets from `dist/`)
- **Source of Truth Adapters** (`src/adapters/`):
  - `local` (**default**): Embedded SQLite via Node.js 22 built-in `node:sqlite` (`data/project-harness.db` with WAL mode and foreign-key cascades)
  - `jira`: Jira Cloud REST API v3 + Agile API (Epics → Stories → Sub-tasks)
  - `gitlab`: GitLab REST API v4 (scoped type/parent/status/team/priority labels + milestones/iterations)
  - `github`: GitHub REST API v3 (scoped type/parent/status/team/priority labels + milestones)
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

### GitHub Adapter (`SOURCE_OF_TRUTH=github`)

| Variable                 | Default                  | Description                                                                    |
| ------------------------ | ------------------------ | ------------------------------------------------------------------------------ |
| `GITHUB_BASE_URL`        | `https://api.github.com` | GitHub REST API base URL                                                       |
| `GITHUB_TOKEN`           | —                        | GitHub personal access token (`repo` scope) or `gh auth token`                 |
| `GITHUB_REPO`            | —                        | Target repository (`owner/repo`, or repo name when `GITHUB_OWNER` is also set) |
| `GITHUB_OWNER`           | —                        | Optional repository owner (if not included in `GITHUB_REPO`)                   |
| `GITHUB_FEATURE_LABEL`   | `type::feature`          | Label identifying Feature issues                                               |
| `GITHUB_PBI_LABEL`       | `type::pbi`              | Label identifying PBI issues                                                   |
| `GITHUB_TASK_LABEL`      | `type::task`             | Label identifying Task issues                                                  |
| `GITHUB_STATUS_PREFIX`   | `status::`               | Scoped label prefix for status                                                 |
| `GITHUB_PRIORITY_PREFIX` | `priority::`             | Scoped label prefix for priority                                               |
| `GITHUB_TEAM_PREFIX`     | `team::`                 | Scoped label prefix for team assignment                                        |
| `GITHUB_PARENT_PREFIX`   | `parent::`               | Scoped label prefix linking child issues to parent issue number                |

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

## Dev Deploy (`app-host`)

Deploy the compiled frontend (`dist/`), zero-dependency Node.js 22 backend (`src/`), `deploy-defaults.env` (defaulting `SOURCE_OF_TRUTH=github` and `GITHUB_REPO=mikedabike1/OpenToDoQueue`), and a minimal runtime `package.json` (which binds `0.0.0.0` by default inside Docker unless `HOST` is set and loads `deploy-defaults.env` before `.env`) to the `app-host` container on `serve-purs-alot` (`/srv/apps/node`), preserving `/srv/apps/node/data/` and `.env*` files.

To authenticate GitHub API calls from `app-host`, set `GITHUB_TOKEN` in `/srv/apps/node/.env` (or configure the `DEV_GITHUB_TOKEN` secret in the GitHub `dev` environment so CI injects it into `.env` on deploy). Values in `.env` override `deploy-defaults.env`, while variables set directly in the Docker container environment take precedence over both.

### Trigger Locally

```bash
# Build dist/, sync to mikedabike@serve-purs-alot:/srv/apps/node, restart node-app, and verify /api/health
npm run deploy:dev

# Preview commands and verify bundle staging without syncing or restarting
npm run deploy:dev -- --dry-run

# From inside dev-box (sync directly to /home/dev/apps/node, then restart via SSH)
npm run deploy:dev -- --dev-box
```

### Trigger via CI/CD

The `deploy-dev` job in `.github/workflows/ci.yml` runs on a `self-hosted` runner on your local network:

- **Automatic**: runs after `check` passes on every push to `main`.
- **Manual**: run the `CI` workflow via `workflow_dispatch` with `deploy_dev` enabled.

### Environment Variables & Overrides

| Variable                     | Default                     | Description                                                                               |
| ---------------------------- | --------------------------- | ----------------------------------------------------------------------------------------- |
| `DEV_DEPLOY_HOST`            | `serve-purs-alot`           | Target SSH host (e.g. `192.168.1.128`)                                                    |
| `DEV_DEPLOY_USER`            | `mikedabike`                | SSH username                                                                              |
| `DEV_DEPLOY_SSH_KEY`         | `~/.ssh/id_ed25519`         | SSH private key path (auto-detected if present; optional CI secret also supported)        |
| `DEV_DEPLOY_SSH_PORT`        | —                           | Optional SSH port                                                                         |
| `DEV_DEPLOY_REMOTE_PATH`     | `/srv/apps/node`            | Remote host deploy path                                                                   |
| `DEV_DEPLOY_LOCAL_PATH`      | —                           | Optional local bind-mount sync path (e.g. `/home/dev/apps/node` inside `dev-box`)         |
| `DEV_DEPLOY_CONTAINER`       | `app-host`                  | Docker container name running `supervisord`                                               |
| `DEV_DEPLOY_SERVICE`         | `node-app`                  | `supervisord` service name to restart                                                     |
| `DEV_DEPLOY_HEALTH_URL`      | —                           | Optional direct HTTP `/api/health` URL (defaults to in-container `/api/health`)           |
| `DEV_DEPLOY_SOURCE_OF_TRUTH` | `github`                    | Default `SOURCE_OF_TRUTH` written to `deploy-defaults.env`                                |
| `DEV_DEPLOY_GITHUB_REPO`     | `mikedabike1/OpenToDoQueue` | Default `GITHUB_REPO` written to `deploy-defaults.env` (CI uses `github.repository`)      |
| `DEV_DEPLOY_GITHUB_TOKEN`    | —                           | Optional secret injected as `GITHUB_TOKEN` in `.env` (CI uses `secrets.DEV_GITHUB_TOKEN`) |
| `DEV_DEPLOY_URL`             | `http://192.168.1.128:3000` | GitHub Actions `dev` environment URL (CI variable)                                        |

## Agent CLI (`agy`) Setup in `app-host`

`app-host` runs `node-app` and `python-app` as `user=app` (UID/GID `1000`). To make the Antigravity CLI (`agy`) available and persistently authenticated inside `app-host`:

### 1. Mount the CLI binary and persistent auth directory

On `<Host Server>`, create a host directory for persistent `agy` state (matching UID/GID `1000`):

```bash
mkdir -p /home/<user>/host-gemini
chmod 700 /home/<user>/host-gemini
```

Add both bind mounts to `host/docker-compose.yml` under the `app-host` service `volumes`:

```yaml
volumes:
  - /srv/apps:/app
  - /srv/dev/home/.local/bin/agy:/usr/local/bin/agy:ro
  - /home/<user>/host-gemini:/home/app/.gemini
```

- The `:ro` binary mount keeps `agy` on `PATH` for both `root` and `app` with zero extra image size and stays in sync with `dev-box`.
- The `/home/app/.gemini` mount persists `antigravity-cli/` and `config/` across container restarts and rebuilds.

### 2. Recreate `app-host`

```bash
cd ~/dev-host-setup/host
docker compose up -d
```

### 3. Authenticate `agy` once as `app`

```bash
ssh -t <Host Server> 'docker exec -it -u app app-host agy'
```

Complete the interactive sign-in flow; credentials and config are saved under `/home/<user>/host-gemini` on `<Host Server>`.

### 4. Verify

```bash
docker exec -u app app-host which agy
docker exec -u app app-host agy --version
ls -la /home/<user>/host-gemini
```

Confirm `/usr/local/bin/agy` resolves, prints a version, and `host-gemini/` contains `antigravity-cli/` and `config/`.

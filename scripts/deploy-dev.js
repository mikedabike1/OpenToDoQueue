#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const DEFAULT_DEPLOY_CONFIG = Object.freeze({
  host: 'serve-purs-alot',
  user: 'mikedabike',
  remotePath: '/srv/apps/node',
  devBoxPath: '/home/dev/apps/node',
  container: 'app-host',
  service: 'node-app',
  defaultKeyRelativePath: path.join('.ssh', 'id_ed25519'),
  endpointPort: 3000,
  logTailLines: 50,
  sourceOfTruth: 'github',
  githubRepo: 'mikedabike1/OpenToDoQueue',
  defaultsEnvFile: 'deploy-defaults.env',
});

export const HEALTH_CHECK_DEFAULTS = Object.freeze({
  maxAttempts: 10,
  delayMs: 1000,
  timeoutMs: 3000,
});

const SAFE_IDENTIFIER_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const SAFE_HOST_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;
const SAFE_USER_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/;
const SAFE_PATH_RE = /^[a-zA-Z0-9/_.-]+$/;
const SAFE_PORT_RE = /^[0-9]{1,5}$/;
const SAFE_GITHUB_REPO_RE = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/;

export const REMOTE_HEALTH_CHECK_SCRIPT = `
const port = process.env.PORT || '${DEFAULT_DEPLOY_CONFIG.endpointPort}';
const url = \`http://127.0.0.1:\${port}/api/health\`;
const maxAttempts = ${HEALTH_CHECK_DEFAULTS.maxAttempts};
const delayMs = ${HEALTH_CHECK_DEFAULTS.delayMs};
const timeoutMs = ${HEALTH_CHECK_DEFAULTS.timeoutMs};

for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) {
      const body = await res.json();
      if (body && body.status === 'ok') {
        console.log(\`Health check passed (\${url}): \${JSON.stringify(body)}\`);
        process.exit(0);
      }
    }
  } catch {
    // Wait for service startup before retrying.
  }
  if (attempt < maxAttempts) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
}

console.error(\`Health check failed after \${maxAttempts} attempts: \${url}\`);
process.exit(1);
`.trim();

/**
 * @typedef {object} DeployConfig
 * @property {string} rootDir
 * @property {string} host
 * @property {string} user
 * @property {string} sshKey
 * @property {boolean} sshKeyExplicit
 * @property {string} sshPort
 * @property {string} remotePath
 * @property {string} localPath
 * @property {string} container
 * @property {string} service
 * @property {string} healthUrl
 * @property {string} sourceOfTruth
 * @property {string} githubRepo
 * @property {string} githubToken
 * @property {boolean} dryRun
 * @property {boolean} skipBuild
 * @property {boolean} restart
 * @property {boolean} healthCheck
 * @property {boolean} help
 */

/**
 * @param {string} value
 * @param {RegExp} pattern
 * @param {string} label
 */
function assertSafeValue(value, pattern, label) {
  if (!pattern.test(value)) {
    throw new Error(`Invalid ${label}: "${value}"`);
  }
}

/**
 * @param {string | undefined} raw
 * @param {string} fallback
 */
function envOrDefault(raw, fallback) {
  const trimmed = (raw ?? '').trim();
  return trimmed || fallback;
}

/**
 * @param {string} targetPath
 * @param {string} homeDir
 */
function expandHome(targetPath, homeDir) {
  if (targetPath === '~') return homeDir;
  if (targetPath.startsWith('~/')) return path.join(homeDir, targetPath.slice(2));
  return targetPath;
}

/**
 * @param {string} value
 */
function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * Formats a single token for rsync's `-e` remote shell string without adding
 * unnecessary quotes that older/openrsync implementations may not strip.
 *
 * @param {string} value
 */
function formatRsyncSshArg(value) {
  return /[\s'"]/.test(value) ? shellQuote(value) : value;
}

/**
 * @param {string[]} argv
 * @param {{ env?: Record<string, string | undefined>, rootDir?: string, homeDir?: string, existsSync?: (target: string) => boolean }} [options]
 * @returns {DeployConfig}
 */
export function resolveDeployConfig(argv = [], options = {}) {
  const env = options.env ?? process.env;
  const rootDir = options.rootDir ?? ROOT_DIR;
  const homeDir = options.homeDir ?? os.homedir();
  const exists = options.existsSync ?? fs.existsSync;

  const envKey = (env.DEV_DEPLOY_SSH_KEY ?? '').trim();
  const envLocalPath = (env.DEV_DEPLOY_LOCAL_PATH ?? '').trim();

  /** @type {DeployConfig} */
  const config = {
    rootDir,
    host: envOrDefault(env.DEV_DEPLOY_HOST, DEFAULT_DEPLOY_CONFIG.host),
    user: envOrDefault(env.DEV_DEPLOY_USER, DEFAULT_DEPLOY_CONFIG.user),
    sshKey: envKey ? expandHome(envKey, homeDir) : '',
    sshKeyExplicit: Boolean(envKey),
    sshPort: (env.DEV_DEPLOY_SSH_PORT ?? '').trim(),
    remotePath: envOrDefault(env.DEV_DEPLOY_REMOTE_PATH, DEFAULT_DEPLOY_CONFIG.remotePath),
    localPath: envLocalPath ? expandHome(envLocalPath, homeDir) : '',
    container: envOrDefault(env.DEV_DEPLOY_CONTAINER, DEFAULT_DEPLOY_CONFIG.container),
    service: envOrDefault(env.DEV_DEPLOY_SERVICE, DEFAULT_DEPLOY_CONFIG.service),
    healthUrl: (env.DEV_DEPLOY_HEALTH_URL ?? '').trim(),
    sourceOfTruth: envOrDefault(
      env.DEV_DEPLOY_SOURCE_OF_TRUTH,
      DEFAULT_DEPLOY_CONFIG.sourceOfTruth
    ).toLowerCase(),
    githubRepo: envOrDefault(env.DEV_DEPLOY_GITHUB_REPO, DEFAULT_DEPLOY_CONFIG.githubRepo),
    githubToken: (env.DEV_DEPLOY_GITHUB_TOKEN ?? '').trim(),
    dryRun: false,
    skipBuild: false,
    restart: true,
    healthCheck: true,
    help: false,
  };

  /**
   * @param {number} index
   * @param {string} flag
   */
  const requireValue = (index, flag) => {
    const next = argv[index + 1];
    if (!next || next.startsWith('--')) {
      throw new Error(`Missing value for ${flag}`);
    }
    return next;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      config.help = true;
    } else if (arg === '--dry-run') {
      config.dryRun = true;
    } else if (arg === '--skip-build') {
      config.skipBuild = true;
    } else if (arg === '--no-restart') {
      config.restart = false;
    } else if (arg === '--no-health-check') {
      config.healthCheck = false;
    } else if (arg === '--dev-box') {
      config.localPath = DEFAULT_DEPLOY_CONFIG.devBoxPath;
    } else if (arg === '--host') {
      config.host = requireValue(i, '--host').trim();
      i += 1;
    } else if (arg === '--user') {
      config.user = requireValue(i, '--user').trim();
      i += 1;
    } else if (arg === '--ssh-key') {
      config.sshKey = expandHome(requireValue(i, '--ssh-key').trim(), homeDir);
      config.sshKeyExplicit = true;
      i += 1;
    } else if (arg === '--ssh-port') {
      config.sshPort = requireValue(i, '--ssh-port').trim();
      i += 1;
    } else if (arg === '--remote-path') {
      config.remotePath = requireValue(i, '--remote-path').trim();
      i += 1;
    } else if (arg === '--local-path') {
      config.localPath = expandHome(requireValue(i, '--local-path').trim(), homeDir);
      i += 1;
    } else if (arg === '--container') {
      config.container = requireValue(i, '--container').trim();
      i += 1;
    } else if (arg === '--service') {
      config.service = requireValue(i, '--service').trim();
      i += 1;
    } else if (arg === '--health-url') {
      config.healthUrl = requireValue(i, '--health-url').trim();
      i += 1;
    } else if (arg === '--source-of-truth') {
      config.sourceOfTruth = requireValue(i, '--source-of-truth').trim().toLowerCase();
      i += 1;
    } else if (arg === '--github-repo') {
      config.githubRepo = requireValue(i, '--github-repo').trim();
      i += 1;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (config.help) {
    return config;
  }

  if (!config.sshKeyExplicit) {
    const defaultKey = path.join(homeDir, DEFAULT_DEPLOY_CONFIG.defaultKeyRelativePath);
    if (exists(defaultKey)) {
      config.sshKey = defaultKey;
    }
  } else if (!exists(config.sshKey)) {
    throw new Error(`SSH key not found: ${config.sshKey}`);
  }

  if (config.sshKey && /[\r\n\0]/.test(config.sshKey)) {
    throw new Error(`Invalid sshKey: "${config.sshKey}"`);
  }
  if (config.localPath && /[\r\n\0]/.test(config.localPath)) {
    throw new Error(`Invalid localPath: "${config.localPath}"`);
  }

  assertSafeValue(config.host, SAFE_HOST_RE, 'host');
  assertSafeValue(config.user, SAFE_USER_RE, 'user');
  assertSafeValue(config.remotePath, SAFE_PATH_RE, 'remotePath');
  assertSafeValue(config.container, SAFE_IDENTIFIER_RE, 'container');
  assertSafeValue(config.service, SAFE_IDENTIFIER_RE, 'service');

  if (config.sshPort) {
    assertSafeValue(config.sshPort, SAFE_PORT_RE, 'sshPort');
    const portNum = Number.parseInt(config.sshPort, 10);
    if (portNum < 1 || portNum > 65535) {
      throw new Error(`Invalid sshPort: "${config.sshPort}"`);
    }
  }

  if (config.healthUrl) {
    let parsed;
    try {
      parsed = new URL(config.healthUrl);
    } catch {
      throw new Error(`Invalid healthUrl: "${config.healthUrl}"`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Invalid healthUrl protocol: "${parsed.protocol}"`);
    }
  }

  assertSafeValue(config.sourceOfTruth, SAFE_IDENTIFIER_RE, 'sourceOfTruth');
  if (config.githubRepo) {
    assertSafeValue(config.githubRepo, SAFE_GITHUB_REPO_RE, 'githubRepo');
  }
  if (config.githubToken && /[\r\n\0]/.test(config.githubToken)) {
    throw new Error('Invalid githubToken: must not contain newlines or null bytes');
  }

  return config;
}

/**
 * Generates a minimal runtime package.json for app-host.
 * Ensures app-host detects `scripts.start` -> `npm start` and binds 0.0.0.0 by default
 * inside Docker unless HOST is explicitly set in the container environment.
 *
 * @param {{ name?: string, version?: string, description?: string, type?: string, main?: string, engines?: Record<string, string>, license?: string }} sourcePkg
 */
export function createRuntimePackageJson(sourcePkg) {
  return {
    name: sourcePkg.name ?? 'project-harness',
    version: sourcePkg.version ?? '0.1.0',
    description: sourcePkg.description ?? '',
    private: true,
    type: sourcePkg.type ?? 'module',
    main: sourcePkg.main ?? 'src/server.js',
    engines: sourcePkg.engines ?? { node: '>=22.5.0' },
    license: sourcePkg.license ?? 'Apache-2.0',
    scripts: {
      start: `HOST=\${HOST:-0.0.0.0} exec node --disable-warning=ExperimentalWarning --env-file-if-exists=${DEFAULT_DEPLOY_CONFIG.defaultsEnvFile} --env-file-if-exists=.env src/server.js`,
    },
  };
}

/**
 * Generates non-secret dev deploy defaults loaded before `.env` (and overridden
 * by both `.env` and container environment variables).
 *
 * @param {{ sourceOfTruth?: string, githubRepo?: string }} [config]
 */
export function createDeployDefaultsEnv(config = {}) {
  const sourceOfTruth = config.sourceOfTruth || DEFAULT_DEPLOY_CONFIG.sourceOfTruth;
  const githubRepo = config.githubRepo || DEFAULT_DEPLOY_CONFIG.githubRepo;
  const lines = [
    '# Generated by scripts/deploy-dev.js; overridden by .env or container environment.',
    `SOURCE_OF_TRUTH=${sourceOfTruth}`,
  ];
  if (githubRepo) {
    lines.push(`GITHUB_REPO=${githubRepo}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Stages `dist/`, `src/`, `deploy-defaults.env`, and a minimal runtime `package.json`
 * into a clean directory ready to be synced to `/srv/apps/node`.
 *
 * @param {string} rootDir
 * @param {string} [stageDir]
 * @param {{ sourceOfTruth?: string, githubRepo?: string }} [deployConfig]
 * @returns {string}
 */
export function stageDeployBundle(rootDir, stageDir, deployConfig = {}) {
  const distDir = path.join(rootDir, 'dist');
  const distIndex = path.join(distDir, 'index.html');
  const srcDir = path.join(rootDir, 'src');
  const serverEntry = path.join(srcDir, 'server.js');
  const pkgPath = path.join(rootDir, 'package.json');

  if (!fs.existsSync(distIndex)) {
    throw new Error(
      `Frontend build missing (${distIndex}). Run "npm run build:web" or omit --skip-build.`
    );
  }
  if (!fs.existsSync(serverEntry)) {
    throw new Error(`Backend entrypoint missing (${serverEntry}).`);
  }

  const targetDir = stageDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'opentodoqueue-dev-deploy-'));
  fs.mkdirSync(targetDir, { recursive: true });
  // mkdtempSync creates 0700; set 0755 so `rsync -a` does not narrow target dir permissions.
  fs.chmodSync(targetDir, 0o755);

  fs.cpSync(distDir, path.join(targetDir, 'dist'), { recursive: true });
  fs.cpSync(srcDir, path.join(targetDir, 'src'), { recursive: true });

  const sourcePkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const runtimePkg = createRuntimePackageJson(sourcePkg);
  fs.writeFileSync(
    path.join(targetDir, 'package.json'),
    `${JSON.stringify(runtimePkg, null, 2)}\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(targetDir, DEFAULT_DEPLOY_CONFIG.defaultsEnvFile),
    createDeployDefaultsEnv(deployConfig),
    'utf8'
  );

  return targetDir;
}

/**
 * @param {DeployConfig} config
 * @returns {string[]}
 */
export function buildSshBaseArgs(config) {
  const args = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new'];
  if (config.sshKey) {
    args.push('-o', 'IdentitiesOnly=yes', '-i', config.sshKey);
  }
  if (config.sshPort) {
    args.push('-p', config.sshPort);
  }
  return args;
}

/**
 * @param {DeployConfig} config
 */
export function formatSshTarget(config) {
  return `${config.user}@${config.host}`;
}

/**
 * @typedef {object} CommandSpec
 * @property {string} cmd
 * @property {string[]} args
 * @property {string} [stdin]
 */

/**
 * Atomically sets or replaces a single `KEY=VALUE` line in a dotenv file with 0600 permissions,
 * preserving unrelated keys and comments.
 *
 * @param {string} envFilePath
 * @param {string} key
 * @param {string} value
 */
export function upsertEnvVarInFile(envFilePath, key, value) {
  assertSafeValue(key, SAFE_IDENTIFIER_RE, 'env key');
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`Invalid value for ${key}: must not contain newlines or null bytes`);
  }
  const existing = fs.existsSync(envFilePath) ? fs.readFileSync(envFilePath, 'utf8') : '';
  const lines = existing
    .split(/\r?\n/)
    .filter((line) => !line.startsWith(`${key}=`))
    .filter((line, idx, arr) => !(idx === arr.length - 1 && line === ''));
  lines.push(`${key}=${value}`);
  const content = `${lines.join('\n')}\n`;

  fs.mkdirSync(path.dirname(envFilePath), { recursive: true });
  const tmpPath = `${envFilePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, envFilePath);
}

/**
 * Builds a POSIX sh script that reads a single secret value from stdin and atomically
 * upserts `GITHUB_TOKEN=<value>` into `remoteEnvPath` with mode 0600.
 *
 * @param {string} remoteEnvPath
 */
export function buildRemoteEnvUpdateScript(remoteEnvPath) {
  assertSafeValue(remoteEnvPath, SAFE_PATH_RE, 'remoteEnvPath');
  return [
    'set -eu',
    `env_file=${shellQuote(remoteEnvPath)}`,
    'tmp_file="${env_file}.tmp.$$"',
    'IFS= read -r token || true',
    'umask 077',
    'touch "$env_file"',
    'grep -v "^GITHUB_TOKEN=" "$env_file" > "$tmp_file" || true',
    'if [ -s "$tmp_file" ] && [ -n "$(tail -c 1 "$tmp_file")" ]; then printf \'\\n\' >> "$tmp_file"; fi',
    'printf \'GITHUB_TOKEN=%s\\n\' "$token" >> "$tmp_file"',
    'chmod 600 "$tmp_file"',
    'mv "$tmp_file" "$env_file"',
  ].join('; ');
}

/**
 * Builds the exact rsync and ssh commands for a deploy run.
 *
 * @param {DeployConfig} config
 * @param {string} stageDir
 */
export function buildDeployCommands(config, stageDir) {
  const normalizedStage = `${stageDir.replace(/\/+$/, '')}/`;
  const commonExcludes = ['--exclude=/data/', '--exclude=/.env', '--exclude=/.env.*'];
  const sshBaseArgs = buildSshBaseArgs(config);
  const sshTarget = formatSshTarget(config);

  /**
   * @param {string[]} remoteArgs
   * @param {string} [stdin]
   * @returns {CommandSpec}
   */
  const sshCommand = (remoteArgs, stdin) => ({
    cmd: 'ssh',
    args: [...sshBaseArgs, sshTarget, ...remoteArgs],
    ...(stdin ? { stdin } : {}),
  });

  /**
   * @param {string[]} dockerExecArgs
   * @param {string} [stdin]
   */
  const dockerExec = (dockerExecArgs, stdin) =>
    sshCommand(['docker', 'exec', ...dockerExecArgs], stdin);

  /** @type {CommandSpec} */
  let sync;
  if (config.localPath) {
    const normalizedLocal = `${config.localPath.replace(/\/+$/, '')}/`;
    sync = {
      cmd: 'rsync',
      args: ['-av', '--delete', ...commonExcludes, normalizedStage, normalizedLocal],
    };
  } else {
    const normalizedRemote = `${config.remotePath.replace(/\/+$/, '')}/`;
    const sshTransport = ['ssh', ...sshBaseArgs].map(formatRsyncSshArg).join(' ');
    sync = {
      cmd: 'rsync',
      args: [
        '-avz',
        '--delete',
        ...commonExcludes,
        '-e',
        sshTransport,
        normalizedStage,
        `${sshTarget}:${normalizedRemote}`,
      ],
    };
  }

  /** @type {CommandSpec | null} */
  let updateEnv = null;
  if (config.githubToken && !config.localPath) {
    const remoteEnvPath = `${config.remotePath.replace(/\/+$/, '')}/.env`;
    const script = buildRemoteEnvUpdateScript(remoteEnvPath);
    updateEnv = sshCommand(['sh', '-c', shellQuote(script)], `${config.githubToken}\n`);
  }

  const restart = dockerExec([config.container, 'supervisorctl', 'restart', config.service]);
  const status = dockerExec([config.container, 'supervisorctl', 'status', config.service]);
  const logs = sshCommand([
    'docker',
    'logs',
    '--tail',
    String(DEFAULT_DEPLOY_CONFIG.logTailLines),
    config.container,
  ]);
  const remoteHealthCheck = dockerExec(
    ['-i', config.container, 'node', '--input-type=module'],
    REMOTE_HEALTH_CHECK_SCRIPT
  );

  return { sync, updateEnv, restart, status, logs, remoteHealthCheck };
}

/**
 * @param {CommandSpec} spec
 */
export function formatCommandForDisplay(spec) {
  return [
    spec.cmd,
    ...spec.args.map((arg) => (/[\s'"$\\]/.test(arg) ? shellQuote(arg) : arg)),
  ].join(' ');
}

/**
 * @param {string} url
 * @param {{ fetchImpl?: typeof fetch, sleep?: (ms: number) => Promise<void>, maxAttempts?: number, delayMs?: number, timeoutMs?: number }} [options]
 */
export async function verifyHttpHealth(url, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const maxAttempts = options.maxAttempts ?? HEALTH_CHECK_DEFAULTS.maxAttempts;
  const delayMs = options.delayMs ?? HEALTH_CHECK_DEFAULTS.delayMs;
  const timeoutMs = options.timeoutMs ?? HEALTH_CHECK_DEFAULTS.timeoutMs;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) {
        const body = await res.json();
        if (body && body.status === 'ok') {
          return body;
        }
      }
    } catch {
      // Wait for service startup before retrying.
    }
    if (attempt < maxAttempts) {
      await sleep(delayMs);
    }
  }

  throw new Error(`Health check failed after ${maxAttempts} attempts: ${url}`);
}

/**
 * @param {CommandSpec} spec
 * @param {string} cwd
 */
function defaultRunCommand(spec, cwd) {
  const result = spawnSync(spec.cmd, spec.args, {
    cwd,
    input: spec.stdin,
    stdio: spec.stdin ? ['pipe', 'inherit', 'inherit'] : 'inherit',
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`Command failed with exit code ${result.status}: ${spec.cmd}`);
  }
}

export function getUsageText() {
  return `Usage: npm run deploy:dev -- [options]

Deploy Project Harness (dist/, src/, deploy-defaults.env, and runtime package.json) to app-host.
Preserves /srv/apps/node/data/ and .env* files on the target host.

Options:
  --dry-run              Stage bundle and print commands without syncing or restarting
  --skip-build           Skip "npm run build:web" and deploy existing dist/
  --dev-box              Sync directly to ${DEFAULT_DEPLOY_CONFIG.devBoxPath} (dev-box mount)
  --local-path <dir>     Sync directly to a local mounted path instead of SSH rsync
  --host <host>          SSH host (default: ${DEFAULT_DEPLOY_CONFIG.host}, env: DEV_DEPLOY_HOST)
  --user <user>          SSH user (default: ${DEFAULT_DEPLOY_CONFIG.user}, env: DEV_DEPLOY_USER)
  --ssh-key <path>       SSH key path (default: ~/.ssh/id_ed25519 if present, env: DEV_DEPLOY_SSH_KEY)
  --ssh-port <port>      Optional SSH port (env: DEV_DEPLOY_SSH_PORT)
  --remote-path <path>   Remote deploy path (default: ${DEFAULT_DEPLOY_CONFIG.remotePath}, env: DEV_DEPLOY_REMOTE_PATH)
  --container <name>     Docker container name (default: ${DEFAULT_DEPLOY_CONFIG.container}, env: DEV_DEPLOY_CONTAINER)
  --service <name>       supervisord service name (default: ${DEFAULT_DEPLOY_CONFIG.service}, env: DEV_DEPLOY_SERVICE)
  --health-url <url>     Direct HTTP /api/health URL (env: DEV_DEPLOY_HEALTH_URL)
  --source-of-truth <id> Default SOURCE_OF_TRUTH (default: ${DEFAULT_DEPLOY_CONFIG.sourceOfTruth}, env: DEV_DEPLOY_SOURCE_OF_TRUTH)
  --github-repo <o/r>    Default GITHUB_REPO (default: ${DEFAULT_DEPLOY_CONFIG.githubRepo}, env: DEV_DEPLOY_GITHUB_REPO)
  --no-restart           Sync files only without restarting ${DEFAULT_DEPLOY_CONFIG.service}
  --no-health-check      Skip post-restart /api/health verification
  -h, --help             Show this help message

Environment-only secrets:
  DEV_DEPLOY_GITHUB_TOKEN  Optional token written as GITHUB_TOKEN in target .env (mode 0600, via stdin)
`;
}

/**
 * @param {DeployConfig} config
 * @param {{ runCommand?: (spec: CommandSpec, cwd: string) => void, verifyHealth?: typeof verifyHttpHealth, log?: (msg: string) => void }} [deps]
 */
export async function deployDev(config, deps = {}) {
  const runCommand = deps.runCommand ?? defaultRunCommand;
  const verifyHealth = deps.verifyHealth ?? verifyHttpHealth;
  const log = deps.log ?? console.log;

  if (config.help) {
    log(getUsageText());
    return { skipped: true };
  }

  if (!config.skipBuild) {
    log('Building frontend assets (npm run build:web)...');
    runCommand({ cmd: 'npm', args: ['run', 'build:web'] }, config.rootDir);
  }

  const stageDir = stageDeployBundle(config.rootDir, undefined, {
    sourceOfTruth: config.sourceOfTruth,
    githubRepo: config.githubRepo,
  });
  try {
    const commands = buildDeployCommands(config, stageDir);
    const destination = config.localPath
      ? config.localPath
      : `${formatSshTarget(config)}:${config.remotePath}`;

    /** @type {Array<{ dryRunLabel: string, dumpLogsOnFailure: boolean, run: () => Promise<void> | void }>} */
    const steps = [
      {
        dryRunLabel: `Sync: ${formatCommandForDisplay(commands.sync)}`,
        dumpLogsOnFailure: false,
        run: () => {
          log(`Syncing bundle to ${destination}...`);
          runCommand(commands.sync, config.rootDir);
        },
      },
    ];

    if (config.githubToken) {
      if (config.localPath) {
        const localEnvPath = path.join(config.localPath, '.env');
        steps.push({
          dryRunLabel: `Update GITHUB_TOKEN in ${localEnvPath} (secret redacted)`,
          dumpLogsOnFailure: false,
          run: () => {
            log(`Updating GITHUB_TOKEN in ${localEnvPath}...`);
            upsertEnvVarInFile(localEnvPath, 'GITHUB_TOKEN', config.githubToken);
          },
        });
      } else if (commands.updateEnv) {
        const remoteEnvPath = `${config.remotePath.replace(/\/+$/, '')}/.env`;
        const updateEnvCommand = commands.updateEnv;
        steps.push({
          dryRunLabel: `Update GITHUB_TOKEN in ${remoteEnvPath} (via stdin, secret redacted)`,
          dumpLogsOnFailure: false,
          run: () => {
            log(`Updating GITHUB_TOKEN in ${remoteEnvPath}...`);
            runCommand(updateEnvCommand, config.rootDir);
          },
        });
      }
    }

    if (config.restart) {
      steps.push(
        {
          dryRunLabel: `Restart: ${formatCommandForDisplay(commands.restart)}`,
          dumpLogsOnFailure: true,
          run: () => {
            log(`Restarting ${config.service} in ${config.container}...`);
            runCommand(commands.restart, config.rootDir);
          },
        },
        {
          dryRunLabel: `Status: ${formatCommandForDisplay(commands.status)}`,
          dumpLogsOnFailure: true,
          run: () => {
            runCommand(commands.status, config.rootDir);
          },
        }
      );

      if (config.healthCheck) {
        if (config.healthUrl) {
          steps.push({
            dryRunLabel: `Health check: GET ${config.healthUrl}`,
            dumpLogsOnFailure: true,
            run: async () => {
              log(`Verifying health at ${config.healthUrl}...`);
              const body = await verifyHealth(config.healthUrl);
              log(`Health check passed (${config.healthUrl}): ${JSON.stringify(body)}`);
            },
          });
        } else {
          steps.push({
            dryRunLabel: `Health check: ${formatCommandForDisplay(commands.remoteHealthCheck)} (via stdin)`,
            dumpLogsOnFailure: true,
            run: () => {
              log(`Verifying /api/health inside ${config.container}...`);
              runCommand(commands.remoteHealthCheck, config.rootDir);
            },
          });
        }
      }
    }

    if (config.dryRun) {
      log(`[dry-run] Staged deploy bundle in ${stageDir}`);
      for (const step of steps) {
        log(`[dry-run] ${step.dryRunLabel}`);
      }
      return { dryRun: true, commands };
    }

    for (const step of steps) {
      try {
        await step.run();
      } catch (err) {
        if (step.dumpLogsOnFailure) {
          log(
            `Fetching last ${DEFAULT_DEPLOY_CONFIG.logTailLines} lines of ${config.container} logs...`
          );
          try {
            runCommand(commands.logs, config.rootDir);
          } catch {
            // Preserve the primary deployment failure if fetching logs also fails.
          }
        }
        throw err;
      }
    }

    const endpoint =
      config.healthUrl || `http://${config.host}:${DEFAULT_DEPLOY_CONFIG.endpointPort}`;
    log(`Dev deploy complete: ${endpoint}`);
    return { dryRun: false, commands };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  try {
    const config = resolveDeployConfig(process.argv.slice(2));
    await deployDev(config);
  } catch (err) {
    console.error(`Dev deploy failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

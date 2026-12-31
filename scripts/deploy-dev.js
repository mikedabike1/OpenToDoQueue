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
});

const SAFE_IDENTIFIER_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const SAFE_HOST_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;
const SAFE_USER_RE = /^[a-zA-Z0-9._-]+$/;
const SAFE_PATH_RE = /^[a-zA-Z0-9/_.-]+$/;
const SAFE_PORT_RE = /^[0-9]{1,5}$/;

export const REMOTE_HEALTH_CHECK_SCRIPT = `
const port = process.env.PORT || '3000';
const url = \`http://127.0.0.1:\${port}/api/health\`;
const maxAttempts = 10;

for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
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
    await new Promise((resolve) => setTimeout(resolve, 1000));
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
 * @param {string} keyPath
 * @param {string} homeDir
 */
function expandHome(keyPath, homeDir) {
  if (keyPath === '~') return homeDir;
  if (keyPath.startsWith('~/')) return path.join(homeDir, keyPath.slice(2));
  return keyPath;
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

  /** @type {DeployConfig} */
  const config = {
    rootDir,
    host: (env.DEV_DEPLOY_HOST ?? DEFAULT_DEPLOY_CONFIG.host).trim(),
    user: (env.DEV_DEPLOY_USER ?? DEFAULT_DEPLOY_CONFIG.user).trim(),
    sshKey: envKey ? expandHome(envKey, homeDir) : '',
    sshKeyExplicit: Boolean(envKey),
    sshPort: (env.DEV_DEPLOY_SSH_PORT ?? '').trim(),
    remotePath: (env.DEV_DEPLOY_REMOTE_PATH ?? DEFAULT_DEPLOY_CONFIG.remotePath).trim(),
    localPath: (env.DEV_DEPLOY_LOCAL_PATH ?? '').trim(),
    container: (env.DEV_DEPLOY_CONTAINER ?? DEFAULT_DEPLOY_CONFIG.container).trim(),
    service: (env.DEV_DEPLOY_SERVICE ?? DEFAULT_DEPLOY_CONFIG.service).trim(),
    healthUrl: (env.DEV_DEPLOY_HEALTH_URL ?? '').trim(),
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
      config.localPath = requireValue(i, '--local-path').trim();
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
  if (config.user) {
    assertSafeValue(config.user, SAFE_USER_RE, 'user');
  }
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
      start: 'HOST=${HOST:-0.0.0.0} exec node --disable-warning=ExperimentalWarning src/server.js',
    },
  };
}

/**
 * Stages `dist/`, `src/`, and a minimal runtime `package.json` into a clean directory
 * ready to be synced to `/srv/apps/node`.
 *
 * @param {string} rootDir
 * @param {string} [stageDir]
 * @returns {string}
 */
export function stageDeployBundle(rootDir, stageDir) {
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

  fs.cpSync(distDir, path.join(targetDir, 'dist'), { recursive: true });
  fs.cpSync(srcDir, path.join(targetDir, 'src'), { recursive: true });

  const sourcePkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const runtimePkg = createRuntimePackageJson(sourcePkg);
  fs.writeFileSync(
    path.join(targetDir, 'package.json'),
    `${JSON.stringify(runtimePkg, null, 2)}\n`,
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
    args.push('-i', config.sshKey);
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
  return config.user ? `${config.user}@${config.host}` : config.host;
}

/**
 * @typedef {object} CommandSpec
 * @property {string} cmd
 * @property {string[]} args
 * @property {string} [stdin]
 */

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

  /** @type {CommandSpec} */
  const restart = {
    cmd: 'ssh',
    args: [
      ...sshBaseArgs,
      sshTarget,
      'docker',
      'exec',
      config.container,
      'supervisorctl',
      'restart',
      config.service,
    ],
  };

  /** @type {CommandSpec} */
  const status = {
    cmd: 'ssh',
    args: [
      ...sshBaseArgs,
      sshTarget,
      'docker',
      'exec',
      config.container,
      'supervisorctl',
      'status',
      config.service,
    ],
  };

  /** @type {CommandSpec} */
  const remoteHealthCheck = {
    cmd: 'ssh',
    args: [
      ...sshBaseArgs,
      sshTarget,
      'docker',
      'exec',
      '-i',
      config.container,
      'node',
      '--input-type=module',
    ],
    stdin: REMOTE_HEALTH_CHECK_SCRIPT,
  };

  return { sync, restart, status, remoteHealthCheck };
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
 * @param {{ fetchImpl?: typeof fetch, sleep?: (ms: number) => Promise<void>, maxAttempts?: number, delayMs?: number }} [options]
 */
export async function verifyHttpHealth(url, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const maxAttempts = options.maxAttempts ?? 10;
  const delayMs = options.delayMs ?? 1000;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(3000) });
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

Deploy Project Harness (dist/, src/, and runtime package.json) to app-host.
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
  --no-restart           Sync files only without restarting ${DEFAULT_DEPLOY_CONFIG.service}
  --no-health-check      Skip post-restart /api/health verification
  -h, --help             Show this help message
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

  const stageDir = stageDeployBundle(config.rootDir);
  try {
    const commands = buildDeployCommands(config, stageDir);

    if (config.dryRun) {
      log(`[dry-run] Staged deploy bundle in ${stageDir}`);
      log(`[dry-run] Sync: ${formatCommandForDisplay(commands.sync)}`);
      if (config.restart) {
        log(`[dry-run] Restart: ${formatCommandForDisplay(commands.restart)}`);
        log(`[dry-run] Status: ${formatCommandForDisplay(commands.status)}`);
        if (config.healthCheck) {
          if (config.healthUrl) {
            log(`[dry-run] Health check: GET ${config.healthUrl}`);
          } else {
            log(
              `[dry-run] Health check: ${formatCommandForDisplay(commands.remoteHealthCheck)} (via stdin)`
            );
          }
        }
      }
      return { dryRun: true, commands };
    }

    const destination = config.localPath
      ? config.localPath
      : `${formatSshTarget(config)}:${config.remotePath}`;
    log(`Syncing bundle to ${destination}...`);
    runCommand(commands.sync, config.rootDir);

    if (config.restart) {
      log(`Restarting ${config.service} in ${config.container}...`);
      runCommand(commands.restart, config.rootDir);
      runCommand(commands.status, config.rootDir);

      if (config.healthCheck) {
        if (config.healthUrl) {
          log(`Verifying health at ${config.healthUrl}...`);
          const body = await verifyHealth(config.healthUrl);
          log(`Health check passed (${config.healthUrl}): ${JSON.stringify(body)}`);
        } else {
          log(`Verifying /api/health inside ${config.container}...`);
          runCommand(commands.remoteHealthCheck, config.rootDir);
        }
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

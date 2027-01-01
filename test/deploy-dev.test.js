import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildDeployCommands,
  buildRemoteEnvUpdateScript,
  createDeployDefaultsEnv,
  createRuntimePackageJson,
  deployDev,
  resolveDeployConfig,
  stageDeployBundle,
  upsertEnvVarInFile,
  verifyHttpHealth,
} from '../scripts/deploy-dev.js';

function createFixtureRepo() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opentodoqueue-deploy-fixture-'));
  fs.mkdirSync(path.join(rootDir, 'dist', 'assets'), { recursive: true });
  fs.mkdirSync(path.join(rootDir, 'src', 'adapters'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'dist', 'index.html'), '<!doctype html><html></html>\n');
  fs.writeFileSync(path.join(rootDir, 'dist', 'assets', 'app.js'), 'console.log("ok");\n');
  fs.writeFileSync(path.join(rootDir, 'src', 'server.js'), 'export const ok = true;\n');
  fs.writeFileSync(path.join(rootDir, 'src', 'adapters', 'local.js'), 'export default {};\n');
  fs.writeFileSync(
    path.join(rootDir, 'package.json'),
    JSON.stringify(
      {
        name: 'project-harness',
        version: '0.1.0',
        description: 'Test app',
        type: 'module',
        main: 'src/server.js',
        engines: { node: '>=22.5.0' },
        license: 'Apache-2.0',
        dependencies: { react: '^19.3.1' },
        devDependencies: { vite: '^8.4.6' },
      },
      null,
      2
    )
  );
  return rootDir;
}

describe('deploy-dev configuration and validation', () => {
  it('resolves app-host defaults and auto-detects ~/.ssh/id_ed25519 when present', () => {
    const homeDir = '/home/mikedabike';
    const expectedKey = path.join(homeDir, '.ssh', 'id_ed25519');
    const config = resolveDeployConfig([], {
      env: {},
      homeDir,
      existsSync: (target) => target === expectedKey,
    });

    assert.equal(config.host, 'serve-purs-alot');
    assert.equal(config.user, 'mikedabike');
    assert.equal(config.sshKey, expectedKey);
    assert.equal(config.remotePath, '/srv/apps/node');
    assert.equal(config.localPath, '');
    assert.equal(config.container, 'app-host');
    assert.equal(config.service, 'node-app');
    assert.equal(config.sourceOfTruth, 'github');
    assert.equal(config.githubRepo, 'mikedabike1/OpenToDoQueue');
    assert.equal(config.restart, true);
    assert.equal(config.healthCheck, true);
  });

  it('falls back to defaults when CI passes empty env vars and omits -i when default key is absent', () => {
    const config = resolveDeployConfig([], {
      env: {
        DEV_DEPLOY_HOST: '',
        DEV_DEPLOY_USER: '  ',
        DEV_DEPLOY_REMOTE_PATH: '',
        DEV_DEPLOY_CONTAINER: '',
        DEV_DEPLOY_SERVICE: '',
      },
      homeDir: '/home/runner',
      existsSync: () => false,
    });

    assert.equal(config.host, 'serve-purs-alot');
    assert.equal(config.user, 'mikedabike');
    assert.equal(config.remotePath, '/srv/apps/node');
    assert.equal(config.container, 'app-host');
    assert.equal(config.service, 'node-app');
    assert.equal(config.sourceOfTruth, 'github');
    assert.equal(config.githubRepo, 'mikedabike1/OpenToDoQueue');
    assert.equal(config.sshKey, '');
  });

  it('supports env overrides, CLI overrides, tilde expansion, and --dev-box mode', () => {
    const customKey = '/tmp/ci_deploy_key';
    const config = resolveDeployConfig(
      [
        '--dev-box',
        '--host',
        '192.168.1.128',
        '--ssh-port',
        '2222',
        '--skip-build',
        '--dry-run',
        '--health-url',
        'http://192.168.1.128:3000/api/health',
        '--source-of-truth',
        'LOCAL',
        '--github-repo',
        'example-org/example-repo',
      ],
      {
        env: {
          DEV_DEPLOY_USER: 'dev',
          DEV_DEPLOY_SSH_KEY: customKey,
          DEV_DEPLOY_CONTAINER: 'custom-host',
          DEV_DEPLOY_SERVICE: 'custom-node',
          DEV_DEPLOY_SOURCE_OF_TRUTH: 'jira',
          DEV_DEPLOY_GITHUB_REPO: 'ignored/repo',
        },
        existsSync: (target) => target === customKey,
      }
    );

    assert.equal(config.host, '192.168.1.128');
    assert.equal(config.user, 'dev');
    assert.equal(config.sshKey, customKey);
    assert.equal(config.sshPort, '2222');
    assert.equal(config.localPath, '/home/dev/apps/node');
    assert.equal(config.container, 'custom-host');
    assert.equal(config.service, 'custom-node');
    assert.equal(config.skipBuild, true);
    assert.equal(config.dryRun, true);
    assert.equal(config.healthUrl, 'http://192.168.1.128:3000/api/health');
    assert.equal(config.sourceOfTruth, 'local');
    assert.equal(config.githubRepo, 'example-org/example-repo');

    const tildeConfig = resolveDeployConfig(['--local-path', '~/apps/node'], {
      env: {},
      homeDir: '/home/dev',
      existsSync: () => false,
    });
    assert.equal(tildeConfig.localPath, '/home/dev/apps/node');
  });

  it('rejects unsafe values, leading-dash users, missing explicit keys, invalid ports, and unknown flags', () => {
    assert.throws(
      () => resolveDeployConfig(['--host', 'serve-purs-alot; rm -rf /'], { env: {} }),
      /Invalid host/
    );
    assert.throws(
      () => resolveDeployConfig(['--user', '-oProxyCommand'], { env: {} }),
      /Invalid user/
    );
    assert.throws(
      () => resolveDeployConfig(['--container', 'app-host && id'], { env: {} }),
      /Invalid container/
    );
    assert.throws(
      () => resolveDeployConfig(['--service', 'node-app;whoami'], { env: {} }),
      /Invalid service/
    );
    assert.throws(
      () => resolveDeployConfig(['--ssh-port', '70000'], { env: {} }),
      /Invalid sshPort/
    );
    assert.throws(
      () => resolveDeployConfig(['--health-url', 'ftp://192.168.1.128/api/health'], { env: {} }),
      /Invalid healthUrl protocol/
    );
    assert.throws(
      () => resolveDeployConfig(['--source-of-truth', 'github;id'], { env: {} }),
      /Invalid sourceOfTruth/
    );
    assert.throws(
      () => resolveDeployConfig(['--github-repo', 'not-a-slug'], { env: {} }),
      /Invalid githubRepo/
    );
    assert.throws(
      () =>
        resolveDeployConfig(['--ssh-key', '/nonexistent/key'], {
          env: {},
          existsSync: () => false,
        }),
      /SSH key not found/
    );
    assert.throws(() => resolveDeployConfig(['--unknown-flag'], { env: {} }), /Unknown option/);
  });
});

describe('deploy-dev bundle staging and command construction', () => {
  it('stages dist/, src/, and a minimal runtime package.json with 0755 root mode and 0.0.0.0 HOST', () => {
    const repoDir = createFixtureRepo();
    let stageDir = '';
    try {
      stageDir = stageDeployBundle(repoDir);
      assert.equal(fs.statSync(stageDir).mode & 0o777, 0o755);
      assert.ok(fs.existsSync(path.join(stageDir, 'dist', 'index.html')));
      assert.ok(fs.existsSync(path.join(stageDir, 'dist', 'assets', 'app.js')));
      assert.ok(fs.existsSync(path.join(stageDir, 'src', 'server.js')));
      assert.ok(fs.existsSync(path.join(stageDir, 'src', 'adapters', 'local.js')));

      const runtimePkg = JSON.parse(fs.readFileSync(path.join(stageDir, 'package.json'), 'utf8'));
      assert.equal(runtimePkg.type, 'module');
      assert.equal(runtimePkg.private, true);
      assert.equal(runtimePkg.dependencies, undefined);
      assert.equal(runtimePkg.devDependencies, undefined);
      assert.match(runtimePkg.scripts.start, /HOST=\$\{HOST:-0\.0\.0\.0\}/);
      assert.match(
        runtimePkg.scripts.start,
        /--env-file-if-exists=deploy-defaults\.env --env-file-if-exists=\.env/
      );
      assert.match(runtimePkg.scripts.start, /src\/server\.js/);

      const defaultsEnv = fs.readFileSync(path.join(stageDir, 'deploy-defaults.env'), 'utf8');
      assert.match(defaultsEnv, /^SOURCE_OF_TRUTH=github$/m);
      assert.match(defaultsEnv, /^GITHUB_REPO=mikedabike1\/OpenToDoQueue$/m);
      assert.doesNotMatch(defaultsEnv, /GITHUB_TOKEN=/);
      assert.equal(createDeployDefaultsEnv(), defaultsEnv);
    } finally {
      if (stageDir) fs.rmSync(stageDir, { recursive: true, force: true });
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('fails loudly if dist/index.html is missing', () => {
    const emptyRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'opentodoqueue-empty-'));
    try {
      assert.throws(() => stageDeployBundle(emptyRepo), /Frontend build missing/);
    } finally {
      fs.rmSync(emptyRepo, { recursive: true, force: true });
    }
  });

  it('creates clean runtime package.json metadata', () => {
    const pkg = createRuntimePackageJson({ name: 'custom-app', version: '1.2.3' });
    assert.equal(pkg.name, 'custom-app');
    assert.equal(pkg.version, '1.2.3');
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.private, true);
  });

  it('builds SSH rsync, restart, status, logs, and remote health commands with IdentitiesOnly=yes', () => {
    const config = resolveDeployConfig([], {
      env: {},
      homeDir: '/home/mikedabike',
      existsSync: (target) => target === '/home/mikedabike/.ssh/id_ed25519',
    });

    const commands = buildDeployCommands(config, '/tmp/stage-dir');

    assert.equal(commands.sync.cmd, 'rsync');
    assert.deepEqual(commands.sync.args, [
      '-avz',
      '--delete',
      '--exclude=/data/',
      '--exclude=/.env',
      '--exclude=/.env.*',
      '-e',
      'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes -i /home/mikedabike/.ssh/id_ed25519',
      '/tmp/stage-dir/',
      'mikedabike@serve-purs-alot:/srv/apps/node/',
    ]);

    assert.equal(commands.restart.cmd, 'ssh');
    assert.deepEqual(commands.restart.args, [
      '-o',
      'BatchMode=yes',
      '-o',
      'StrictHostKeyChecking=accept-new',
      '-o',
      'IdentitiesOnly=yes',
      '-i',
      '/home/mikedabike/.ssh/id_ed25519',
      'mikedabike@serve-purs-alot',
      'docker',
      'exec',
      'app-host',
      'supervisorctl',
      'restart',
      'node-app',
    ]);

    assert.equal(commands.status.args.at(-2), 'status');
    assert.equal(commands.status.args.at(-1), 'node-app');
    assert.deepEqual(commands.logs.args.slice(-5), ['docker', 'logs', '--tail', '50', 'app-host']);
    assert.ok(commands.remoteHealthCheck.stdin?.includes('/api/health'));
  });

  it('builds local rsync command for --dev-box while keeping SSH restart', () => {
    const config = resolveDeployConfig(['--dev-box'], {
      env: {},
      homeDir: '/home/dev',
      existsSync: () => false,
    });

    const commands = buildDeployCommands(config, '/tmp/stage-dir');

    assert.equal(commands.sync.cmd, 'rsync');
    assert.deepEqual(commands.sync.args, [
      '-av',
      '--delete',
      '--exclude=/data/',
      '--exclude=/.env',
      '--exclude=/.env.*',
      '/tmp/stage-dir/',
      '/home/dev/apps/node/',
    ]);
    assert.equal(commands.restart.cmd, 'ssh');
  });
});

describe('deployDev execution and health checks', () => {
  it('runs build, sync, restart, status, and remote health check in order', async () => {
    const repoDir = createFixtureRepo();
    /** @type {Array<{ cmd: string, args: string[], hasStdin: boolean }>} */
    const executed = [];
    const logs = [];

    try {
      const config = resolveDeployConfig([], {
        env: {},
        rootDir: repoDir,
        existsSync: () => false,
      });

      await deployDev(config, {
        runCommand: (spec) => {
          executed.push({ cmd: spec.cmd, args: spec.args, hasStdin: Boolean(spec.stdin) });
        },
        log: (msg) => logs.push(msg),
      });

      assert.equal(executed.length, 5);
      assert.deepEqual(executed[0], { cmd: 'npm', args: ['run', 'build:web'], hasStdin: false });
      assert.equal(executed[1].cmd, 'rsync');
      assert.equal(executed[2].cmd, 'ssh');
      assert.equal(executed[2].args.at(-2), 'restart');
      assert.equal(executed[3].cmd, 'ssh');
      assert.equal(executed[3].args.at(-2), 'status');
      assert.equal(executed[4].cmd, 'ssh');
      assert.equal(executed[4].hasStdin, true);
      assert.ok(logs.some((line) => line.includes('Dev deploy complete')));
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('fetches docker logs on post-restart failure while preserving the original error', async () => {
    const repoDir = createFixtureRepo();
    const executed = [];

    try {
      const config = resolveDeployConfig(['--skip-build'], {
        env: {},
        rootDir: repoDir,
        existsSync: () => false,
      });

      await assert.rejects(
        () =>
          deployDev(config, {
            runCommand: (spec) => {
              executed.push(spec);
              if (spec.stdin) {
                throw new Error('health check failed');
              }
            },
            log: () => {},
          }),
        /health check failed/
      );

      assert.deepEqual(executed.at(-1)?.args.slice(-5), [
        'docker',
        'logs',
        '--tail',
        '50',
        'app-host',
      ]);
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('supports --dry-run and --skip-build without running rsync or ssh', async () => {
    const repoDir = createFixtureRepo();
    const executed = [];
    const logs = [];

    try {
      const config = resolveDeployConfig(['--dry-run', '--skip-build'], {
        env: {},
        rootDir: repoDir,
        existsSync: () => false,
      });

      const result = await deployDev(config, {
        runCommand: (spec) => executed.push(spec),
        log: (msg) => logs.push(msg),
      });

      assert.equal(result.dryRun, true);
      assert.equal(executed.length, 0);
      assert.ok(logs.some((line) => line.includes('[dry-run] Sync: rsync')));
      assert.ok(logs.some((line) => line.includes('[dry-run] Restart: ssh')));
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('uses verifyHealth directly when --health-url is provided', async () => {
    const repoDir = createFixtureRepo();
    const executed = [];
    const checkedUrls = [];

    try {
      const config = resolveDeployConfig(
        ['--skip-build', '--health-url', 'http://192.168.1.128:3000/api/health'],
        {
          env: {},
          rootDir: repoDir,
          existsSync: () => false,
        }
      );

      await deployDev(config, {
        runCommand: (spec) => executed.push(spec),
        verifyHealth: async (url) => {
          checkedUrls.push(url);
          return { status: 'ok', source: 'local' };
        },
        log: () => {},
      });

      assert.equal(executed.length, 3);
      assert.deepEqual(checkedUrls, ['http://192.168.1.128:3000/api/health']);
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('preserves destination data/, .env, and 0755 permissions while deleting stale files via real rsync', async () => {
    const repoDir = createFixtureRepo();
    const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opentodoqueue-deploy-target-'));
    try {
      fs.chmodSync(targetDir, 0o755);
      fs.mkdirSync(path.join(targetDir, 'data'), { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'data', 'project-harness.db'), 'sqlite-bytes');
      fs.writeFileSync(path.join(targetDir, '.env'), 'SOURCE_OF_TRUTH=local\n');
      fs.writeFileSync(path.join(targetDir, 'stale-old-file.txt'), 'should-be-removed');

      const config = resolveDeployConfig(
        ['--skip-build', '--local-path', targetDir, '--no-restart'],
        {
          env: {},
          rootDir: repoDir,
          existsSync: () => false,
        }
      );

      await deployDev(config, {
        log: () => {},
        runCommand: (spec, cwd) => {
          const res = spawnSync(spec.cmd, spec.args, { cwd, stdio: 'pipe' });
          assert.equal(res.status, 0, res.stderr?.toString());
        },
      });

      assert.equal(fs.statSync(targetDir).mode & 0o777, 0o755);
      assert.equal(
        fs.readFileSync(path.join(targetDir, 'data', 'project-harness.db'), 'utf8'),
        'sqlite-bytes'
      );
      assert.equal(
        fs.readFileSync(path.join(targetDir, '.env'), 'utf8'),
        'SOURCE_OF_TRUTH=local\n'
      );
      assert.equal(fs.existsSync(path.join(targetDir, 'stale-old-file.txt')), false);
      assert.equal(fs.existsSync(path.join(targetDir, 'dist', 'index.html')), true);
      assert.equal(fs.existsSync(path.join(targetDir, 'src', 'server.js')), true);
      assert.equal(fs.existsSync(path.join(targetDir, 'package.json')), true);
      const syncedDefaults = fs.readFileSync(path.join(targetDir, 'deploy-defaults.env'), 'utf8');
      assert.match(syncedDefaults, /^SOURCE_OF_TRUTH=github$/m);
      assert.match(syncedDefaults, /^GITHUB_REPO=mikedabike1\/OpenToDoQueue$/m);
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
      fs.rmSync(targetDir, { recursive: true, force: true });
    }
  });

  it('retries HTTP health checks before succeeding and fails after max attempts', async () => {
    let calls = 0;
    const body = await verifyHttpHealth('http://192.168.1.128:3000/api/health', {
      maxAttempts: 3,
      delayMs: 0,
      sleep: async () => {},
      fetchImpl: async () => {
        calls += 1;
        if (calls < 2) {
          throw new Error('ECONNREFUSED');
        }
        return /** @type {Response} */ ({
          ok: true,
          json: async () => ({ status: 'ok', source: 'local' }),
        });
      },
    });

    assert.equal(calls, 2);
    assert.deepEqual(body, { status: 'ok', source: 'local' });

    await assert.rejects(
      () =>
        verifyHttpHealth('http://192.168.1.128:3000/api/health', {
          maxAttempts: 2,
          delayMs: 0,
          sleep: async () => {},
          fetchImpl: async () => /** @type {Response} */ ({ ok: false, json: async () => ({}) }),
        }),
      /Health check failed after 2 attempts/
    );
  });
});

describe('GITHUB_TOKEN secret injection', () => {
  it('reads DEV_DEPLOY_GITHUB_TOKEN, defaults to empty, and rejects newlines without echoing the secret', () => {
    const emptyConfig = resolveDeployConfig([], { env: {}, existsSync: () => false });
    assert.equal(emptyConfig.githubToken, '');

    const config = resolveDeployConfig([], {
      env: { DEV_DEPLOY_GITHUB_TOKEN: '  github_pat_example_123  ' },
      existsSync: () => false,
    });
    assert.equal(config.githubToken, 'github_pat_example_123');

    assert.throws(
      () =>
        resolveDeployConfig([], {
          env: { DEV_DEPLOY_GITHUB_TOKEN: 'github_pat_secret\nEXTRA=1' },
          existsSync: () => false,
        }),
      (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Invalid githubToken/);
        assert.doesNotMatch(err.message, /github_pat_secret/);
        return true;
      }
    );
  });

  it('upserts GITHUB_TOKEN locally with 0600 permissions while preserving other entries', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opentodoqueue-env-upsert-'));
    const envPath = path.join(dir, '.env');
    try {
      upsertEnvVarInFile(envPath, 'GITHUB_TOKEN', 'github_pat_first');
      assert.equal(fs.statSync(envPath).mode & 0o777, 0o600);
      assert.equal(fs.readFileSync(envPath, 'utf8'), 'GITHUB_TOKEN=github_pat_first\n');

      // Missing trailing newline and existing GITHUB_TOKEN line should be handled cleanly.
      fs.writeFileSync(
        envPath,
        '# comment\nSOURCE_OF_TRUTH=github\nGITHUB_TOKEN=old_token\nCUSTOM_VAR=keep_me'
      );
      upsertEnvVarInFile(envPath, 'GITHUB_TOKEN', 'github_pat_second');
      assert.equal(fs.statSync(envPath).mode & 0o777, 0o600);
      assert.equal(
        fs.readFileSync(envPath, 'utf8'),
        '# comment\nSOURCE_OF_TRUTH=github\nCUSTOM_VAR=keep_me\nGITHUB_TOKEN=github_pat_second\n'
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('executes the remote POSIX sh upsert script reading the token from stdin', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opentodoqueue-remote-env-'));
    const envPath = path.join(dir, '.env');
    try {
      fs.writeFileSync(envPath, 'SOURCE_OF_TRUTH=github\nGITHUB_TOKEN=stale\nOTHER=1');
      const script = buildRemoteEnvUpdateScript(envPath);
      const res = spawnSync('sh', ['-c', script], {
        input: 'github_pat_new_value\n',
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, res.stderr);
      assert.equal(fs.statSync(envPath).mode & 0o777, 0o600);
      assert.equal(
        fs.readFileSync(envPath, 'utf8'),
        'SOURCE_OF_TRUTH=github\nOTHER=1\nGITHUB_TOKEN=github_pat_new_value\n'
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs remote updateEnv between sync and restart without exposing the token in args or dry-run logs', async () => {
    const repoDir = createFixtureRepo();
    const secret = 'github_pat_super_secret_token_999';
    /** @type {Array<{ cmd: string, args: string[], stdin?: string }>} */
    const executed = [];
    const logs = [];

    try {
      const dryConfig = resolveDeployConfig(['--skip-build', '--dry-run'], {
        env: { DEV_DEPLOY_GITHUB_TOKEN: secret },
        rootDir: repoDir,
        existsSync: () => false,
      });
      await deployDev(dryConfig, {
        runCommand: (spec) => executed.push(spec),
        log: (msg) => logs.push(msg),
      });
      assert.equal(executed.length, 0);
      assert.ok(logs.some((line) => line.includes('Update GITHUB_TOKEN')));
      assert.ok(logs.every((line) => !line.includes(secret)));

      const config = resolveDeployConfig(['--skip-build'], {
        env: { DEV_DEPLOY_GITHUB_TOKEN: secret },
        rootDir: repoDir,
        existsSync: () => false,
      });
      await deployDev(config, {
        runCommand: (spec) => executed.push(spec),
        log: () => {},
      });

      assert.equal(executed.length, 5);
      assert.equal(executed[0].cmd, 'rsync');
      assert.equal(executed[1].cmd, 'ssh');
      assert.equal(executed[1].stdin, `${secret}\n`);
      assert.ok(executed[1].args.every((arg) => !arg.includes(secret)));
      assert.equal(executed[2].args.at(-2), 'restart');
      assert.equal(executed[3].args.at(-2), 'status');
      assert.ok(executed[4].stdin?.includes('/api/health'));
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('updates local .env in --local-path mode and skips writing on --dry-run', async () => {
    const repoDir = createFixtureRepo();
    const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opentodoqueue-local-secret-'));
    const secret = 'github_pat_local_mode_456';
    try {
      fs.writeFileSync(path.join(targetDir, '.env'), 'KEEP_ME=yes\n');

      const dryConfig = resolveDeployConfig(
        ['--skip-build', '--dry-run', '--local-path', targetDir, '--no-restart'],
        { env: { DEV_DEPLOY_GITHUB_TOKEN: secret }, rootDir: repoDir, existsSync: () => false }
      );
      const dryLogs = [];
      await deployDev(dryConfig, { runCommand: () => {}, log: (msg) => dryLogs.push(msg) });
      assert.equal(fs.readFileSync(path.join(targetDir, '.env'), 'utf8'), 'KEEP_ME=yes\n');
      assert.ok(dryLogs.every((line) => !line.includes(secret)));

      const config = resolveDeployConfig(
        ['--skip-build', '--local-path', targetDir, '--no-restart'],
        { env: { DEV_DEPLOY_GITHUB_TOKEN: secret }, rootDir: repoDir, existsSync: () => false }
      );
      await deployDev(config, {
        log: () => {},
        runCommand: (spec, cwd) => {
          const res = spawnSync(spec.cmd, spec.args, { cwd, stdio: 'pipe' });
          assert.equal(res.status, 0, res.stderr?.toString());
        },
      });

      assert.equal(fs.statSync(path.join(targetDir, '.env')).mode & 0o777, 0o600);
      assert.equal(
        fs.readFileSync(path.join(targetDir, '.env'), 'utf8'),
        `KEEP_ME=yes\nGITHUB_TOKEN=${secret}\n`
      );
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
      fs.rmSync(targetDir, { recursive: true, force: true });
    }
  });
});

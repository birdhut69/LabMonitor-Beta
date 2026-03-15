/**
 * Icywall LockStep — Bootstrap / First-Run Checker
 *
 * Detects prerequisites (Node, MongoDB, ports) and generates
 * initial configuration so the system "just works" after install.
 *
 * All checks run in parallel with short timeouts for fast startup.
 */

const { exec, execSync, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const crypto = require('crypto');
const { createLogger } = require('./logger');

const log = createLogger('Bootstrap');

// ---------------------------------------------------------------------------
// Packaged-mode detection (all deps pre-bundled, skip npm/install checks)
// ---------------------------------------------------------------------------
function isPackaged() {
  const packaged = path.join(process.resourcesPath || '', 'backend');
  return fs.existsSync(packaged);
}

// ---------------------------------------------------------------------------
// Prerequisite checks (all designed for speed — short timeouts)
// ---------------------------------------------------------------------------

function checkNode() {
  try {
    const ver = process.version;
    const major = parseInt(ver.slice(1).split('.')[0], 10);
    return { ok: major >= 18, version: ver };
  } catch {
    return { ok: false, version: null };
  }
}

function checkMongoDB(port = 27017) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    sock.setTimeout(1500); // Fast timeout
    sock.once('connect', () => {
      sock.destroy();
      resolve({ ok: true, host: 'localhost', port });
    });
    sock.once('error', () => {
      sock.destroy();
      resolve({ ok: false, host: 'localhost', port });
    });
    sock.once('timeout', () => {
      sock.destroy();
      resolve({ ok: false, host: 'localhost', port });
    });
    sock.connect(port, '127.0.0.1');
  });
}

function checkPort(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => { srv.close(); resolve(true); });
    srv.listen(port, '0.0.0.0');
  });
}

function getNetworkInterfaces() {
  const ifaces = os.networkInterfaces();
  const result = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        result.push({ name, ip: addr.address, mac: addr.mac });
      }
    }
  }
  return result;
}

function getLanIp() {
  const ifaces = getNetworkInterfaces();
  return ifaces.length > 0 ? ifaces[0].ip : '127.0.0.1';
}

function checkRedis() {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    sock.setTimeout(1000); // Fast timeout
    sock.once('connect', () => {
      sock.destroy();
      resolve({ ok: true, host: 'localhost', port: 6379 });
    });
    sock.once('error', () => {
      sock.destroy();
      resolve({ ok: false });
    });
    sock.once('timeout', () => {
      sock.destroy();
      resolve({ ok: false });
    });
    sock.connect(6379, '127.0.0.1');
  });
}

/**
 * Check if npm is available on the system PATH.
 * In packaged mode, always returns ok (npm not needed).
 * Uses shell: true to avoid EINVAL on Windows.
 */
function checkNpm() {
  // In packaged mode, npm is not needed — deps are pre-bundled
  if (isPackaged()) {
    return Promise.resolve({ ok: true, version: 'bundled', packaged: true });
  }

  return new Promise((resolve) => {
    try {
      // Use execSync with shell: true for reliable cross-platform execution
      const version = execSync('npm --version', {
        encoding: 'utf-8',
        timeout: 5000,
        windowsHide: true,
        shell: true,
      }).trim();
      resolve({ ok: true, version });
    } catch {
      resolve({ ok: false, version: null });
    }
  });
}

/**
 * Check if a bundled portable MongoDB exists in resources.
 */
function checkBundledMongoDB() {
  const resourcesPath = process.resourcesPath || '';
  const ext = process.platform === 'win32' ? '.exe' : '';
  const mongodPath = path.join(resourcesPath, 'portable', `mongod${ext}`);
  return {
    available: fs.existsSync(mongodPath),
    path: mongodPath,
  };
}

/**
 * Check internet connectivity (with fast timeout).
 * Returns { online: boolean }.
 */
function checkInternet() {
  return new Promise((resolve) => {
    const dns = require('dns');
    dns.resolve('registry.npmjs.org', (err) => {
      resolve({ online: !err });
    });
    // Fast timeout
    setTimeout(() => resolve({ online: false }), 3000);
  });
}

/**
 * Get installation guidance for prerequisites — platform-aware.
 */
function getInstallGuidance() {
  const isWin = process.platform === 'win32';
  const isLinux = process.platform === 'linux';
  return {
    nodejs: {
      name: 'Node.js',
      downloadUrl: 'https://nodejs.org/en/download/',
      instructions: isWin
        ? [
            'Download the Windows Installer (.msi) from https://nodejs.org',
            'Run the installer with default options (includes npm)',
            'Restart this app after installation',
          ]
        : isLinux
        ? [
            'Run: curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -',
            'Then: sudo apt-get install -y nodejs',
            'Or use nvm: curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.0/install.sh | bash',
          ]
        : [
            'Install via Homebrew: brew install node',
            'Or download from https://nodejs.org/en/download/',
          ],
      required: !isPackaged(),
    },
    mongodb: {
      name: 'MongoDB',
      downloadUrl: 'https://www.mongodb.com/try/download/community',
      instructions: isWin
        ? [
            'Download MongoDB Community Server from https://www.mongodb.com/try/download/community',
            'Run the installer — select "Complete" setup type',
            'Check "Install MongoDB as a Service" during setup',
            'Default port 27017 will be used',
          ]
        : isLinux
        ? [
            'Follow: https://www.mongodb.com/docs/manual/tutorial/install-mongodb-on-ubuntu/',
            'Or run: sudo apt-get install -y mongodb-org',
            'Start: sudo systemctl start mongod',
          ]
        : [
            'Install via Homebrew: brew tap mongodb/brew && brew install mongodb-community',
            'Start: brew services start mongodb-community',
          ],
      required: true,
    },
    redis: {
      name: 'Redis (Optional)',
      downloadUrl: isWin
        ? 'https://github.com/tporadowski/redis/releases'
        : 'https://redis.io/download',
      instructions: isWin
        ? [
            'Redis is OPTIONAL — only needed for multi-instance deployments',
            'Download from https://github.com/tporadowski/redis/releases',
            'Run the installer and enable "Add to PATH"',
            'Or use Docker: docker run -p 6379:6379 redis',
          ]
        : isLinux
        ? [
            'Redis is OPTIONAL. Install: sudo apt-get install -y redis-server',
            'Start: sudo systemctl start redis',
          ]
        : [
            'Redis is OPTIONAL. Install: brew install redis',
            'Start: brew services start redis',
          ],
      required: false,
    },
  };
}

// ---------------------------------------------------------------------------
// Full bootstrap check — runs ALL checks in parallel for speed
// ---------------------------------------------------------------------------

async function runBootstrapChecks() {
  log.info('Running bootstrap checks...');

  // Run all async checks in parallel for speed
  const [npm, mongodb, redis, backendPort, sfuPort, internet] = await Promise.all([
    checkNpm(),
    checkMongoDB(),
    checkRedis(),
    checkPort(4000),
    checkPort(4002),
    checkInternet(),
  ]);

  const results = {
    node: checkNode(),
    npm,
    mongodb,
    redis,
    internet,
    ports: {
      backend: backendPort,
      sfu: sfuPort,
    },
    network: getNetworkInterfaces(),
    lanIp: getLanIp(),
    platform: {
      os: process.platform,
      arch: process.arch,
      hostname: os.hostname(),
      cpus: os.cpus().length,
      totalMemory: Math.round(os.totalmem() / 1024 / 1024),
    },
    isPackaged: isPackaged(),
    bundledMongo: checkBundledMongoDB(),
    installGuidance: getInstallGuidance(),
  };

  log.info('Bootstrap check results', {
    node: results.node.ok ? results.node.version : 'MISSING',
    npm: results.npm.ok ? `v${results.npm.version}` : 'MISSING',
    mongodb: results.mongodb.ok ? 'Connected' : 'NOT AVAILABLE',
    redis: results.redis.ok ? 'Connected' : 'Not available (optional)',
    internet: results.internet.online ? 'Online' : 'OFFLINE',
    backendPort: results.ports.backend ? 'Available' : 'IN USE',
    sfuPort: results.ports.sfu ? 'Available' : 'IN USE',
    lanIp: results.lanIp,
  });

  return results;
}

// ---------------------------------------------------------------------------
// First-run setup
// ---------------------------------------------------------------------------

function isFirstRun(store) {
  return !store.get('setupComplete', false);
}

function generateSecrets() {
  return {
    jwtSecret: crypto.randomBytes(48).toString('hex'),
    sessionSecret: crypto.randomBytes(32).toString('hex'),
    encryptionKey: crypto.randomBytes(16).toString('hex'),
  };
}

function createInitialEnv(backendDir, config) {
  // Use writable env path from ProcessManager (avoids EPERM on Windows Program Files)
  let envPath;
  try {
    const ProcessManager = require('./processManager');
    envPath = ProcessManager.resolveEnvPath(backendDir);
  } catch (_) {
    envPath = path.join(backendDir, '.env');
  }
  
  if (fs.existsSync(envPath)) {
    log.info('.env already exists — skipping generation');
    return;
  }

  const secrets = generateSecrets();
  const port = config.backendPort || 4000;
  const lanIp = getLanIp();
  const lines = [
    `# Generated by Icywall LockStep on ${new Date().toISOString()}`,
    `NODE_ENV=production`,
    `PORT=${port}`,
    `HOST=0.0.0.0`,
    `MONGODB_URI=${config.mongoUri || 'mongodb://localhost:27017/labmonitor'}`,
    `JWT_SECRET=${secrets.jwtSecret}`,
    `SESSION_SECRET=${secrets.sessionSecret}`,
    `ENCRYPTION_KEY=${secrets.encryptionKey}`,
    `SFU_PORT=${config.sfuPort || 4002}`,
    config.redisUrl ? `REDIS_URL=${config.redisUrl}` : '# REDIS_URL=redis://localhost:6379',
    `SCREENSHOT_RETENTION_MS=86400000`,
    `OFFLINE_MODE=true`,
    `ALLOW_OPEN_REGISTRATION=true`,
    `LAN_TESTING=true`,
    `FORCE_HTTPS=false`,
    `ALLOWED_ORIGINS=http://localhost:${port},http://127.0.0.1:${port},http://${lanIp}:${port},http://localhost:5173,http://127.0.0.1:5173`,
  ];

  fs.writeFileSync(envPath, lines.join('\n') + '\n');
  log.info('.env file created', { path: envPath });
}

// ---------------------------------------------------------------------------
// Seed admin user
// ---------------------------------------------------------------------------

async function seedAdminUser(backendDir) {
  // Try seed-superadmin.js first (current name), then seed.js (legacy)
  let seedScript = path.join(backendDir, 'scripts', 'seed-superadmin.js');
  if (!fs.existsSync(seedScript)) {
    seedScript = path.join(backendDir, 'scripts', 'seed.js');
  }
  if (!fs.existsSync(seedScript)) {
    log.warn('Seed script not found — skipping admin user creation', {
      tried: ['scripts/seed-superadmin.js', 'scripts/seed.js'],
    });
    return false;
  }

  // Read .env to get seed credentials (SEED_ADMIN_USERNAME/PASSWORD)
  // and map them to the env vars the seed script expects (SUPERADMIN_USERNAME/PASSWORD)
  let envPath;
  try {
    const ProcessManager = require('./processManager');
    envPath = ProcessManager.resolveEnvPath(backendDir);
  } catch (_) {
    envPath = path.join(backendDir, '.env');
  }
  const envVars = { ...process.env, NODE_ENV: 'production' };
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf-8');
    for (const line of content.split('\n')) {
      const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
      if (m) envVars[m[1]] = m[2];
    }
  }
  // Map SEED_ADMIN_* → SUPERADMIN_* for seed-superadmin.js compatibility
  if (envVars.SEED_ADMIN_USERNAME) envVars.SUPERADMIN_USERNAME = envVars.SEED_ADMIN_USERNAME;
  if (envVars.SEED_ADMIN_PASSWORD) envVars.SUPERADMIN_PASSWORD = envVars.SEED_ADMIN_PASSWORD;

  // When Electron is used as Node.js (no system node), set ELECTRON_RUN_AS_NODE
  // so the child process runs the seed script instead of launching a GUI window.
  envVars.ELECTRON_RUN_AS_NODE = '1';

  return new Promise((resolve) => {
    exec(`"${process.execPath}" "${seedScript}"`, {
      cwd: backendDir,
      env: envVars,
      timeout: 30000,
    }, (err, stdout, stderr) => {
      if (err) {
        log.warn('Seed script error (may already exist)', { error: err.message });
      } else {
        log.info('Admin user seeded', { stdout: stdout.trim() });
      }
      resolve(!err);
    });
  });
}

module.exports = {
  runBootstrapChecks,
  isFirstRun,
  generateSecrets,
  createInitialEnv,
  seedAdminUser,
  getNetworkInterfaces,
  getLanIp,
  checkMongoDB,
  checkPort,
  checkNode,
  checkRedis,
  checkNpm,
  checkBundledMongoDB,
  checkInternet,
  getInstallGuidance,
  isPackaged,
};

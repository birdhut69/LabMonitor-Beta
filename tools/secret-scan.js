const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const patterns = [
  /(?:API|JWT|SESSION|ENCRYPTION|ADMIN)_?SECRET\s*=\s*['\"][0-9a-zA-Z+/=]{8,}['\"]/i,
  /JWT_SECRET\s*=\s*.*/i,
  /ENCRYPTION_KEY\s*=\s*.*/i,
  /ADMIN_TOKEN\s*=\s*.*/i,
  /-----BEGIN PRIVATE KEY-----/i,
  /-----BEGIN RSA PRIVATE KEY-----/i
];

function scanDir(dir) {
  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (['node_modules', '.git', 'dist', 'build'].includes(e.name)) continue;
      results.push(...scanDir(full));
    } else {
      try {
        const content = fs.readFileSync(full, 'utf8');
        for (const p of patterns) {
          if (p.test(content)) {
            results.push({ file: path.relative(repoRoot, full), pattern: p.toString() });
            break;
          }
        }
      } catch (err) {
        // ignore binary files
      }
    }
  }
  return results;
}

const hits = scanDir(repoRoot);
if (hits.length === 0) {
  console.log('No obvious secrets found by quick-scan.');
  process.exit(0);
}
console.log('Potential secret locations:');
hits.forEach(h => console.log(' -', h.file, h.pattern));
process.exit(0);

#!/usr/bin/env node
/**
 * Safely mint a short-lived admin JWT locally.
 * Usage (from backend folder):
 * DEV_ADMIN_SECRET=yoursecret node scripts/mintDevToken.js --username=local-admin
 * This script requires shell access to the server and will not expose any HTTP endpoint.
 */
const jwt = require('jsonwebtoken');
const config = require('../config');

function parseArgs() {
  const args = process.argv.slice(2);
  const out = {};
  for (const a of args) {
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      out[k] = v === undefined ? true : v;
    }
  }
  return out;
}

async function main() {
  try {
    if (process.env.NODE_ENV === 'production') {
      console.error('Refusing to mint dev tokens in production');
      process.exit(1);
    }

    const secret = process.env.DEV_ADMIN_SECRET;
    if (!secret) {
      console.error('DEV_ADMIN_SECRET not set. Export it in your shell before running this script.');
      process.exit(1);
    }

    const args = parseArgs();
    const username = args.username || args.u || 'dev-admin';
    const role = 'admin';

    // Sign using centralized JWT secret (same as server uses)
    const token = jwt.sign({ username, role }, config.auth.jwtSecret, { expiresIn: '15m' });
    console.log(JSON.stringify({ token, expiresIn: 15 * 60, username }, null, 2));
    process.exit(0);
  } catch (err) {
    console.error('Failed to mint token:', err && err.message ? err.message : err);
    process.exit(2);
  }
}

main();

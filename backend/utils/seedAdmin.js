const User = require('../models/User');
const bcrypt = require('bcryptjs');
const logger = require('../utils/logger');
const config = require('../config');
const crypto = require('crypto');

// Seeds an admin user if none exists. Username/password MUST be set
// via environment variables: SEED_ADMIN_USERNAME / SEED_ADMIN_PASSWORD.
// In development, a random password will be generated and logged if not set.
async function seedAdmin() {
  try {
    if (process.env.NODE_ENV === 'test') return; // don't seed during tests

    const username = (process.env.SEED_ADMIN_USERNAME || 'IT_ADMIN').toLowerCase();
    let password = process.env.SEED_ADMIN_PASSWORD;
    
    // SECURITY: Require password in production, generate random in dev
    if (!password) {
      if (process.env.NODE_ENV === 'production') {
        logger.error('SEED_ADMIN_PASSWORD environment variable is required in production!');
        throw new Error('SEED_ADMIN_PASSWORD must be set in production');
      }
      // Generate a random secure password for development
      password = crypto.randomBytes(16).toString('hex');
      logger.warn({ username, password }, '⚠️  DEVELOPMENT ONLY: Generated random admin password. Set SEED_ADMIN_PASSWORD for production!');
    }

    const existing = await User.findOne({ username });
    if (existing) {
      logger.info({ username }, 'Admin user already exists, skipping seeding');
      return;
    }

    const rounds = (config && config.auth && config.auth.bcryptRounds) ? config.auth.bcryptRounds : 10;
    const passwordHash = await bcrypt.hash(password, rounds);

    await User.create({ username, passwordHash, role: 'admin' });
    logger.info({ username }, 'Seeded admin user');
  } catch (err) {
    logger.error({ err }, 'Failed to seed admin user');
  }
}

module.exports = { seedAdmin };

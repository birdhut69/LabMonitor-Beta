#!/usr/bin/env node
require('dotenv').config();
const mongoose = require('mongoose');
const path = require('path');
const logger = require('../utils/logger');

const MONGO_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/labmonitor';
const LOG_TTL_DAYS = parseInt(process.env.LOG_TTL_DAYS || '30', 10);
const SCREENSHOT_TTL_DAYS = parseInt(process.env.SCREENSHOT_TTL_DAYS || '90', 10);

async function main() {
  try {
  // Mongoose 7+ ignores useNewUrlParser/useUnifiedTopology; keep connection simple
  await mongoose.connect(MONGO_URI);
    logger.info({ mongoUri: MONGO_URI }, 'Connected to MongoDB for TTL index creation');

    const db = mongoose.connection.db;

    // Logs collection: expire after LOG_TTL_DAYS
    try {
      const logColl = db.collection('logs');
      await logColl.createIndex({ timestamp: 1 }, { expireAfterSeconds: LOG_TTL_DAYS * 24 * 60 * 60 });
      logger.info({ ttlDays: LOG_TTL_DAYS }, 'Created/updated TTL index on logs.timestamp');
    } catch (e) {
      logger.error({ err: e }, 'Failed to create TTL index on logs');
    }

    // Screenshots metadata: expire based on uploadedAt
    try {
      const ssColl = db.collection('screenshots');
      await ssColl.createIndex({ uploadedAt: 1 }, { expireAfterSeconds: SCREENSHOT_TTL_DAYS * 24 * 60 * 60 });
      logger.info({ ttlDays: SCREENSHOT_TTL_DAYS }, 'Created/updated TTL index on screenshots.uploadedAt');
    } catch (e) {
      logger.error({ err: e }, 'Failed to create TTL index on screenshots');
    }

    process.exit(0);
  } catch (err) {
    console.error('TTL index creation failed:', err);
    process.exit(2);
  }
}

main();

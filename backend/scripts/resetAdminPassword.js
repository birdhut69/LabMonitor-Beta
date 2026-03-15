#!/usr/bin/env node
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
require('dotenv').config();

async function run() {
  try {
    const argUser = process.argv[2];
    const argPass = process.argv[3];
    const username = (process.env.USERNAME || argUser || process.env.SEED_ADMIN_USERNAME || 'it_admin').toLowerCase();
    const password = process.env.PASSWORD || argPass || process.env.SEED_ADMIN_PASSWORD;

    if (!password) {
      console.error('Usage: USERNAME=<username> PASSWORD=<newpass> node scripts/resetAdminPassword.js');
      process.exit(1);
    }

    const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/labmonitor';
    await mongoose.connect(mongoUri, { useNewUrlParser: true, useUnifiedTopology: true });

    const user = await User.findOne({ username: username.toLowerCase() });
    if (!user) {
      console.error(`User not found: ${username}`);
      process.exit(2);
    }

    const rounds = 12;
    user.passwordHash = await bcrypt.hash(password, rounds);
    user.failedLoginAttempts = 0;
    user.lockedUntil = null;

    await user.save();
    console.log(`✅ Password updated for user: ${username}`);
  } catch (err) {
    console.error('❌ Failed to update password:', err);
    process.exit(3);
  } finally {
    try { await mongoose.disconnect(); } catch (e) {}
  }
}

run();

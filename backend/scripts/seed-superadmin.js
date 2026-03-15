#!/usr/bin/env node
/**
 * Seed the default Super Admin user.
 *
 * Usage:
 *   node scripts/seed-superadmin.js
 *
 * If the user already exists, the password is updated.
 * Requires MONGODB_URI in .env or defaults to localhost.
 */

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const path = require('path');

// Load env
try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (_) {}

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/labmonitor';
const USERNAME = process.env.SUPERADMIN_USERNAME || 'super_admin';
// SECURITY: Require password from environment variable, generate random if not set
let PASSWORD = process.env.SUPERADMIN_PASSWORD;
if (!PASSWORD) {
  const crypto = require('crypto');
  PASSWORD = crypto.randomBytes(16).toString('hex');
  console.log('⚠️  No SUPERADMIN_PASSWORD env var set. Generated random password.');
}
const ROLE = 'superadmin';

(async () => {
  try {
    await mongoose.connect(MONGODB_URI);
    console.log('Connected to MongoDB');

    const User = require('../models/User');

    let user = await User.findOne({ username: USERNAME });
    const passwordHash = await bcrypt.hash(PASSWORD, 12);

    if (user) {
      user.passwordHash = passwordHash;
      user.role = ROLE;
      user.status = 'active';
      await user.save();
      console.log(`✅ Super Admin user '${USERNAME}' updated (password reset, role=superadmin)`);
    } else {
      await User.create({
        username: USERNAME,
        passwordHash,
        role: ROLE,
        status: 'active',
      });
      console.log(`✅ Super Admin user '${USERNAME}' created`);
    }

    console.log(`   Username : ${USERNAME}`);
    console.log(`   Password : ${PASSWORD}`);
    console.log(`   Role     : ${ROLE}`);
  } catch (err) {
    console.error('Error seeding Super Admin:', err.message);
    process.exit(1);
  } finally {
    await mongoose.disconnect();
    process.exit(0);
  }
})();

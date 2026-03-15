/**
 * Create a superadmin user
 * 
 * Usage:
 *   SUPERADMIN_USERNAME=admin SUPERADMIN_PASSWORD=<strong-password> node scripts/createSuperAdmin.js
 * 
 * Or set the values in your .env file as SUPERADMIN_USERNAME / SUPERADMIN_PASSWORD.
 * If SUPERADMIN_PASSWORD is not set, a secure random password is generated and printed once.
 */
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const User = require('../models/User');
require('dotenv').config();

async function createSuperAdmin() {
  try {
    const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/labmonitor';
    await mongoose.connect(uri);

    const username = (process.env.SUPERADMIN_USERNAME || 'super_admin').toLowerCase().trim();
    // Never fall back to a known password — generate a secure random one if not provided
    const password = process.env.SUPERADMIN_PASSWORD || crypto.randomBytes(16).toString('base64url');

    // Check if this user already exists
    const existing = await User.findOne({ username });
    if (existing) {
      // Update password and ensure role is superadmin
      existing.passwordHash = await bcrypt.hash(password, 12);
      existing.role = 'superadmin';
      existing.status = 'active';
      existing.failedLoginAttempts = 0;
      existing.lockedUntil = null;
      await existing.save();
      console.log(`✅ Superadmin user "${username}" updated (password reset, role=superadmin)`);
    } else {
      const passwordHash = await bcrypt.hash(password, 12);
      const user = new User({
        username,
        passwordHash,
        role: 'superadmin',
        status: 'active'
      });
      await user.save();
      console.log(`✅ Superadmin user created!`);
    }

    console.log(`📋 Login credentials:`);
    console.log(`   Username: ${username}`);
    if (!process.env.SUPERADMIN_PASSWORD) {
      console.log(`   Password: ${password}  ⚠️  Save this — it will NOT be shown again`);
    } else {
      console.log(`   Password: (set via SUPERADMIN_PASSWORD env var)`);
    }
    console.log(`   Role: superadmin`);

  } catch (error) {
    console.error('❌ Error:', error.message);
  } finally {
    await mongoose.disconnect();
  }
}

createSuperAdmin();

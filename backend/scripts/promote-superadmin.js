#!/usr/bin/env node
/**
 * Promote a user to superadmin.
 * Usage: node scripts/promote-superadmin.js [username]
 *   - If username is given, promotes that user to superadmin.
 *   - If no username, promotes the first admin user found.
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const config = require('../config');

async function main() {
  const targetUsername = process.argv[2];
  
  await mongoose.connect(config.db.uri || process.env.MONGODB_URI || 'mongodb://localhost:27017/labmonitor');
  console.log('Connected to MongoDB');

  const User = require('../models/User');

  // Check if superadmin already exists
  const existing = await User.findOne({ role: 'superadmin' });
  if (existing) {
    console.log(`Superadmin already exists: ${existing.username}`);
    if (!targetUsername) {
      await mongoose.disconnect();
      process.exit(0);
    }
  }

  let user;
  if (targetUsername) {
    user = await User.findOne({ username: targetUsername.toLowerCase() });
    if (!user) {
      console.error(`User '${targetUsername}' not found`);
      await mongoose.disconnect();
      process.exit(1);
    }
  } else {
    user = await User.findOne({ role: 'admin' }).sort({ createdAt: 1 });
    if (!user) {
      console.error('No admin user found. Specify a username: node scripts/promote-superadmin.js <username>');
      await mongoose.disconnect();
      process.exit(1);
    }
  }

  const previousRole = user.role;
  user.role = 'superadmin';
  await user.save();
  console.log(`✅ Promoted '${user.username}' from ${previousRole} → superadmin`);

  await mongoose.disconnect();
  process.exit(0);
}

main().catch(err => {
  console.error('Error:', err.message);
  process.exit(1);
});

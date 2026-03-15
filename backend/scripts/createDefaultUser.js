const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
require('dotenv').config();

async function createDefaultUser() {
  try {
    // Connect to MongoDB
    // Connect using default options. Newer mongoose versions ignore legacy flags.
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/labmonitor');

    // SECURITY: Use environment variable for password, generate random if not set
    let password = process.env.SEED_ADMIN_PASSWORD;
    if (!password) {
      const crypto = require('crypto');
      password = crypto.randomBytes(16).toString('hex');
      console.log('⚠️  No SEED_ADMIN_PASSWORD env var set. Generated random password.');
    }

    // Check if admin user already exists
    const existingAdmin = await User.findOne({ username: 'admin' });
    if (existingAdmin) {
      // Reset password to ensure it matches what the installer shows the user
      existingAdmin.passwordHash = await bcrypt.hash(password, 12);
      existingAdmin.failedLoginAttempts = 0;
      existingAdmin.lockedUntil = null;
      existingAdmin.status = 'active';
      await existingAdmin.save();
      console.log('✅ Admin user already exists -- password has been reset');
      console.log('📋 Login credentials:');
      console.log('   Username: admin');
      console.log(`   Password: ${password}`);
      process.exit(0);
    }

    // Create default admin user
    const passwordHash = await bcrypt.hash(password, 12); // Higher salt rounds for security
    const adminUser = new User({
      username: 'admin',
      passwordHash: passwordHash,
      role: 'admin'
    });

    await adminUser.save();
    console.log('✅ Default admin user created successfully!');
    console.log('📋 Login credentials:');
    console.log('   Username: admin');
    console.log(`   Password: ${password}`);
    console.log('   Role: admin');
    console.log('');
    console.log('⚠️  IMPORTANT: Change the password after first login!');
    console.log('   Set SEED_ADMIN_PASSWORD env var to use a specific password.');

  } catch (error) {
    console.error('❌ Error creating default user:', error);
  } finally {
    await mongoose.disconnect();
  }
}

createDefaultUser(); 
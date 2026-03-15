/**
 * Test Database Helper
 * Provides utilities for database setup and teardown in tests
 */

const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

let mongod = null;

/**
 * Connect to in-memory MongoDB instance
 */
async function connect() {
  if (mongoose.connection.readyState !== 0) {
    await disconnect();
  }
  // Try to create the in-memory MongoDB instance with retries
  const maxAttempts = 5;
  let attempt = 0;
  let lastErr = null;

  while (attempt < maxAttempts) {
    try {
      mongod = await MongoMemoryServer.create();
      const uri = mongod.getUri();

      // Increase server selection timeout for slow environments
      await mongoose.connect(uri, {
        serverSelectionTimeoutMS: 30000,
        socketTimeoutMS: 45000
      });

      return uri;
    } catch (err) {
      lastErr = err;
      attempt += 1;
      // small backoff before retrying
      const backoffMs = 3000 * attempt;
       
      console.warn(`MongoMemoryServer start attempt ${attempt} failed: ${err.message}. Retrying in ${backoffMs}ms...`);
      await new Promise((res) => setTimeout(res, backoffMs));
    }
  }

  // If we reach here, rethrow the last error
  throw lastErr;
}

/**
 * Disconnect and stop MongoDB instance
 */
async function disconnect() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.dropDatabase();
    await mongoose.connection.close();
  }
  
  if (mongod) {
    await mongod.stop();
    mongod = null;
  }
}

/**
 * Clear all collections in the database
 */
async function clearDatabase() {
  if (mongoose.connection.readyState === 0) {
    throw new Error('Database not connected');
  }
  
  const collections = mongoose.connection.collections;
  
  for (const key in collections) {
    const collection = collections[key];
    await collection.deleteMany({});
  }
}

/**
 * Seed database with test data
 */
async function seedDatabase(data = {}) {
  const User = require('../../models/User');
  const Device = require('../../models/Device');
  const Organization = require('../../models/Organization');
  
  const seededData = {
    users: [],
    devices: [],
    organizations: []
  };
  
  // Create test organization
  if (data.organizations) {
    for (const orgData of data.organizations) {
      const org = await Organization.create(orgData);
      seededData.organizations.push(org);
    }
  }
  
  // Create test users
  if (data.users) {
    for (const userData of data.users) {
      const user = await User.create(userData);
      seededData.users.push(user);
    }
  }
  
  // Create test devices
  if (data.devices) {
    for (const deviceData of data.devices) {
      const device = await Device.create(deviceData);
      seededData.devices.push(device);
    }
  }
  
  return seededData;
}

/**
 * Create a test user with default values
 */
async function createTestUser(overrides = {}) {
  const User = require('../../models/User');
  const bcrypt = require('bcryptjs');
  
  const defaultUser = {
    username: global.testUtils.randomUsername(),
    email: global.testUtils.randomEmail(),
    password: await bcrypt.hash('Test1234!', 10),
    role: 'assistant',
    isActive: true,
    ...overrides
  };
  
  return await User.create(defaultUser);
}

/**
 * Create a test device with default values
 */
async function createTestDevice(overrides = {}) {
  const Device = require('../../models/Device');
  
  const defaultDevice = {
    deviceId: global.testUtils.randomDeviceId(),
    hostname: `test-host-${Date.now()}`,
    ipAddress: `192.168.1.${Math.floor(Math.random() * 254) + 1}`,
    macAddress: Array.from({length: 6}, () => Math.floor(Math.random() * 256).toString(16).padStart(2, '0')).join(':'),
    platform: 'windows',
    osVersion: 'Windows 10',
    status: 'online',
    lastSeen: new Date(),
    ...overrides
  };
  
  return await Device.create(defaultDevice);
}

/**
 * Create a test organization with default values
 */
async function createTestOrganization(overrides = {}) {
  const Organization = require('../../models/Organization');
  
  const defaultOrg = {
    name: `Test Org ${Date.now()}`,
    domain: `test-${Date.now()}.example.com`,
    subscriptionTier: 'professional',
    isActive: true,
    ...overrides
  };
  
  return await Organization.create(defaultOrg);
}

module.exports = {
  connect,
  disconnect,
  clearDatabase,
  seedDatabase,
  createTestUser,
  createTestDevice,
  createTestOrganization
};

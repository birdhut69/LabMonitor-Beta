/**
 * Database Index Creation Script
 * Run this script to create optimized indexes for better query performance
 * 
 * Usage: node scripts/createIndexes.js
 */

const mongoose = require('mongoose');
require('dotenv').config();

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/labmonitor';

async function createIndexes() {
  console.log('🔧 Creating database indexes for optimal performance...\n');

  try {
    await mongoose.connect(MONGODB_URI);
    console.log('✅ Connected to MongoDB\n');

    const db = mongoose.connection.db;

    // ============================================================
    // DEVICES COLLECTION INDEXES
    // ============================================================
    console.log('📁 Creating indexes for devices collection...');
    
    const devicesCollection = db.collection('devices');
    
    // Index for online status filtering (most common query)
    await devicesCollection.createIndex(
      { isOnline: 1 },
      { name: 'idx_devices_online', background: true }
    );
    console.log('   ✓ isOnline index created');

    // Index for lab filtering
    await devicesCollection.createIndex(
      { lab: 1 },
      { name: 'idx_devices_lab', background: true }
    );
    console.log('   ✓ lab index created');

    // Index for group filtering
    await devicesCollection.createIndex(
      { group: 1 },
      { name: 'idx_devices_group', background: true }
    );
    console.log('   ✓ group index created');

    // Compound index for common dashboard queries
    await devicesCollection.createIndex(
      { isOnline: 1, lab: 1, lastSeen: -1 },
      { name: 'idx_devices_dashboard', background: true }
    );
    console.log('   ✓ compound dashboard index created');

    // Index for lastSeen sorting and cleanup
    await devicesCollection.createIndex(
      { lastSeen: -1 },
      { name: 'idx_devices_lastseen', background: true }
    );
    console.log('   ✓ lastSeen index created');

    // Unique index for device name
    await devicesCollection.createIndex(
      { name: 1 },
      { name: 'idx_devices_name', unique: true, background: true }
    );
    console.log('   ✓ name unique index created');

    // Index for IP address lookups
    await devicesCollection.createIndex(
      { ip: 1 },
      { name: 'idx_devices_ip', background: true }
    );
    console.log('   ✓ ip index created');

    // Index for exam mode queries
    await devicesCollection.createIndex(
      { examMode: 1 },
      { name: 'idx_devices_exammode', background: true }
    );
    console.log('   ✓ examMode index created');

    // ============================================================
    // COMMANDS COLLECTION INDEXES
    // ============================================================
    console.log('\n📁 Creating indexes for commands collection...');
    
    const commandsCollection = db.collection('commands');

    // Compound index for device command polling
    await commandsCollection.createIndex(
      { deviceId: 1, status: 1, createdAt: -1 },
      { name: 'idx_commands_device_status', background: true }
    );
    console.log('   ✓ device + status compound index created');

    // Index for status filtering
    await commandsCollection.createIndex(
      { status: 1 },
      { name: 'idx_commands_status', background: true }
    );
    console.log('   ✓ status index created');

    // TTL index to auto-delete old completed commands after 24 hours
    await commandsCollection.createIndex(
      { completedAt: 1 },
      { 
        name: 'idx_commands_ttl', 
        expireAfterSeconds: 86400, // 24 hours
        partialFilterExpression: { status: 'completed' },
        background: true 
      }
    );
    console.log('   ✓ TTL index created (auto-delete completed after 24h)');

    // ============================================================
    // LOGS COLLECTION INDEXES
    // ============================================================
    console.log('\n📁 Creating indexes for logs collection...');
    
    const logsCollection = db.collection('logs');

    // Index for timestamp sorting
    await logsCollection.createIndex(
      { timestamp: -1 },
      { name: 'idx_logs_timestamp', background: true }
    );
    console.log('   ✓ timestamp index created');

    // Compound index for device log queries
    await logsCollection.createIndex(
      { deviceId: 1, timestamp: -1 },
      { name: 'idx_logs_device_time', background: true }
    );
    console.log('   ✓ device + timestamp compound index created');

    // Index for log type filtering
    await logsCollection.createIndex(
      { type: 1, timestamp: -1 },
      { name: 'idx_logs_type_time', background: true }
    );
    console.log('   ✓ type + timestamp compound index created');

    // TTL index to auto-delete old logs after 30 days
    await logsCollection.createIndex(
      { timestamp: 1 },
      { 
        name: 'idx_logs_ttl', 
        expireAfterSeconds: 2592000, // 30 days
        background: true 
      }
    );
    console.log('   ✓ TTL index created (auto-delete after 30 days)');

    // ============================================================
    // SCREENSHOTS COLLECTION INDEXES
    // ============================================================
    console.log('\n📁 Creating indexes for screenshots collection...');
    
    const screenshotsCollection = db.collection('screenshots');

    // Compound index for device screenshot queries
    await screenshotsCollection.createIndex(
      { deviceId: 1, timestamp: -1 },
      { name: 'idx_screenshots_device_time', background: true }
    );
    console.log('   ✓ device + timestamp compound index created');

    // TTL index to auto-delete old screenshots after 1 hour
    await screenshotsCollection.createIndex(
      { timestamp: 1 },
      { 
        name: 'idx_screenshots_ttl', 
        expireAfterSeconds: 3600, // 1 hour
        background: true 
      }
    );
    console.log('   ✓ TTL index created (auto-delete after 1 hour)');

    // ============================================================
    // SECURITY EVENTS COLLECTION INDEXES
    // ============================================================
    console.log('\n📁 Creating indexes for securityevents collection...');
    
    const securityEventsCollection = db.collection('securityevents');

    // Index for timestamp sorting
    await securityEventsCollection.createIndex(
      { timestamp: -1 },
      { name: 'idx_security_timestamp', background: true }
    );
    console.log('   ✓ timestamp index created');

    // Index for event type filtering
    await securityEventsCollection.createIndex(
      { event: 1, timestamp: -1 },
      { name: 'idx_security_event_time', background: true }
    );
    console.log('   ✓ event + timestamp compound index created');

    // TTL index to auto-delete old events after 90 days
    await securityEventsCollection.createIndex(
      { timestamp: 1 },
      { 
        name: 'idx_security_ttl', 
        expireAfterSeconds: 7776000, // 90 days
        background: true 
      }
    );
    console.log('   ✓ TTL index created (auto-delete after 90 days)');

    // ============================================================
    // AUDIT LOGS COLLECTION INDEXES
    // ============================================================
    console.log('\n📁 Creating indexes for auditlogs collection...');
    
    const auditLogsCollection = db.collection('auditlogs');

    // Index for user ID filtering
    await auditLogsCollection.createIndex(
      { userId: 1, createdAt: -1 },
      { name: 'idx_audit_user_time', background: true }
    );
    console.log('   ✓ userId + createdAt compound index created');

    // Index for action filtering
    await auditLogsCollection.createIndex(
      { action: 1, createdAt: -1 },
      { name: 'idx_audit_action_time', background: true }
    );
    console.log('   ✓ action + createdAt compound index created');

    // ============================================================
    // SESSIONS COLLECTION INDEXES
    // ============================================================
    console.log('\n📁 Creating indexes for sessions collection...');
    
    const sessionsCollection = db.collection('sessions');

    // Index for user session lookups
    await sessionsCollection.createIndex(
      { userId: 1 },
      { name: 'idx_sessions_user', background: true }
    );
    console.log('   ✓ userId index created');

    // TTL index for session expiry
    await sessionsCollection.createIndex(
      { expiresAt: 1 },
      { 
        name: 'idx_sessions_ttl', 
        expireAfterSeconds: 0,
        background: true 
      }
    );
    console.log('   ✓ TTL index created for session expiry');

    // ============================================================
    // SUMMARY
    // ============================================================
    console.log('\n' + '='.repeat(60));
    console.log('✅ All indexes created successfully!\n');
    console.log('📊 Index Summary:');
    console.log('   - devices: 8 indexes');
    console.log('   - commands: 3 indexes (with TTL)');
    console.log('   - logs: 4 indexes (with TTL)');
    console.log('   - screenshots: 2 indexes (with TTL)');
    console.log('   - securityevents: 3 indexes (with TTL)');
    console.log('   - auditlogs: 2 indexes');
    console.log('   - sessions: 2 indexes (with TTL)');
    console.log('\n💡 TTL indexes will automatically clean up old data.');
    console.log('='.repeat(60));

  } catch (error) {
    console.error('❌ Error creating indexes:', error);
    process.exit(1);
  } finally {
    await mongoose.disconnect();
    console.log('\n👋 Disconnected from MongoDB');
  }
}

// Run the script
createIndexes();

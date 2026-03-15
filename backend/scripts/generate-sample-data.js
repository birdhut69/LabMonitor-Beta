/**
 * Generate Sample Usage Data for Reports Testing
 * Run this script to populate the database with sample analytics data
 */

const mongoose = require('mongoose');
const UsageMetric = require('../models/UsageMetric');
const User = require('../models/User');

// Connect to MongoDB
mongoose.connect('mongodb://localhost:27017/labmonitor', {
  useNewUrlParser: true,
  useUnifiedTopology: true
}).then(() => {
  console.log('✅ Connected to MongoDB');
  generateSampleData();
}).catch(err => {
  console.error('❌ MongoDB connection error:', err);
  process.exit(1);
});

async function generateSampleData() {
  try {
    console.log('🔄 Generating sample usage data...\n');

    // Get or create sample users
    let users = await User.find().limit(5);
    
    if (users.length === 0) {
      console.log('⚠️  No users found. Creating sample users...');
      const sampleUsers = [
        { username: 'admin', email: 'admin@example.com', password: 'hashed_password', role: 'admin' },
        { username: 'teacher1', email: 'teacher1@example.com', password: 'hashed_password', role: 'user' },
        { username: 'teacher2', email: 'teacher2@example.com', password: 'hashed_password', role: 'user' },
        { username: 'lab_admin', email: 'lab@example.com', password: 'hashed_password', role: 'user' },
        { username: 'monitor', email: 'monitor@example.com', password: 'hashed_password', role: 'user' }
      ];
      
      for (const userData of sampleUsers) {
        const user = await User.findOne({ username: userData.username });
        if (!user) {
          await User.create(userData);
        }
      }
      
      users = await User.find().limit(5);
    }

    console.log(`✅ Found ${users.length} users\n`);

    // Event types with categories
    const eventTypes = [
      { type: 'login', category: 'authentication' },
      { type: 'logout', category: 'authentication' },
      { type: 'device_view', category: 'device' },
      { type: 'device_action', category: 'device' },
      { type: 'broadcast_start', category: 'broadcast' },
      { type: 'broadcast_stop', category: 'broadcast' },
      { type: 'screen_view_start', category: 'screen_view' },
      { type: 'screen_view_stop', category: 'screen_view' },
      { type: 'exam_mode_start', category: 'exam' },
      { type: 'exam_mode_stop', category: 'exam' },
      { type: 'command_send', category: 'command' },
      { type: 'screenshot_capture', category: 'device' },
      { type: 'settings_update', category: 'settings' },
      { type: 'user_created', category: 'admin' },
      { type: 'error', category: 'error' }
    ];

    const resourceTypes = ['device', 'broadcast', 'lab', 'user', 'command', 'screenshot'];
    const ipAddresses = ['127.0.0.1', '192.168.1.100', '192.168.1.101', '10.0.0.50'];
    const userAgents = [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36'
    ];

    // Generate data for last 30 days
    const now = new Date();
    const metricsToCreate = [];
    const totalRecords = 500;

    console.log(`📊 Creating ${totalRecords} usage metrics...\n`);

    for (let i = 0; i < totalRecords; i++) {
      const user = users[Math.floor(Math.random() * users.length)];
      const event = eventTypes[Math.floor(Math.random() * eventTypes.length)];
      const resourceType = resourceTypes[Math.floor(Math.random() * resourceTypes.length)];
      
      // Random timestamp in last 30 days
      const daysAgo = Math.floor(Math.random() * 30);
      const timestamp = new Date(now.getTime() - (daysAgo * 24 * 60 * 60 * 1000));
      
      // Random success rate (90% success, 10% failure for errors)
      const success = event.type === 'error' ? false : Math.random() > 0.1;

      const metric = {
        userId: user._id,
        username: user.username,
        eventType: event.type,
        eventCategory: event.category,
        resourceType: resourceType,
        resourceId: `resource_${Math.floor(Math.random() * 100)}`,
        sessionId: `session_${user._id}_${Math.floor(timestamp.getTime() / 3600000)}`,
        metadata: {
          action: event.type,
          duration: Math.floor(Math.random() * 5000),
          status: success ? 'completed' : 'failed'
        },
        success: success,
        ipAddress: ipAddresses[Math.floor(Math.random() * ipAddresses.length)],
        userAgent: userAgents[Math.floor(Math.random() * userAgents.length)],
        timestamp: timestamp
      };

      metricsToCreate.push(metric);
    }

    // Bulk insert
    await UsageMetric.insertMany(metricsToCreate);

    console.log(`✅ Successfully created ${totalRecords} usage metrics!\n`);

    // Display summary
    const summary = await UsageMetric.aggregate([
      {
        $group: {
          _id: '$eventType',
          count: { $sum: 1 }
        }
      },
      { $sort: { count: -1 } }
    ]);

    console.log('📈 Summary by Event Type:');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    summary.forEach(item => {
      console.log(`${item._id.padEnd(25)} ${item.count} events`);
    });
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

    console.log('🎉 Sample data generation complete!');
    console.log('📊 You can now view reports at: http://localhost:5173/dashboard/reports\n');

    process.exit(0);
  } catch (error) {
    console.error('❌ Error generating sample data:', error);
    process.exit(1);
  }
}

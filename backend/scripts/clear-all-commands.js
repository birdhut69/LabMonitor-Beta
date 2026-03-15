#!/usr/bin/env node
/**
 * Clear all pending commands from database
 * Run this if agent is auto-starting broadcasts from old commands
 */

const mongoose = require('mongoose');
const Command = require('./models/Command');

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/labmonitor';

async function clearAllCommands() {
  try {
    console.log('🔌 Connecting to MongoDB...');
    await mongoose.connect(MONGODB_URI);
    console.log('✅ Connected to MongoDB');

    // Delete all pending commands
    const result = await Command.deleteMany({ status: 'pending' });
    console.log(`✅ Deleted ${result.deletedCount} pending commands`);

    // Also clear completed commands older than 1 hour
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const oldResult = await Command.deleteMany({
      status: 'completed',
      completedAt: { $lt: oneHourAgo }
    });
    console.log(`✅ Deleted ${oldResult.deletedCount} old completed commands`);

    console.log('🎉 All commands cleared!');
    process.exit(0);
  } catch (error) {
    console.error('❌ Error:', error);
    process.exit(1);
  }
}

clearAllCommands();

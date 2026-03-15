const mongoose = require('mongoose');

// MongoDB connection
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/labmonitor';

async function clearBroadcasts() {
  try {
    await mongoose.connect(MONGODB_URI);
    console.log('✅ Connected to MongoDB');

    // Drop the broadcasts collection entirely
    await mongoose.connection.db.dropCollection('broadcasts').catch(() => {
      console.log('ℹ️  Broadcasts collection does not exist or already dropped');
    });
    
    console.log('✅ Broadcasts collection cleared');
    
    // Also clear any locked devices
    const Device = mongoose.connection.collection('devices');
    const result = await Device.updateMany(
      { isLocked: true },
      { 
        $set: { 
          isLocked: false, 
          lockedBy: null, 
          lockReason: null, 
          lockStartTime: null 
        } 
      }
    );
    
    console.log(`✅ Unlocked ${result.modifiedCount} devices`);
    
    console.log('\n🎉 Cleanup complete! Now restart the backend.');
    
    process.exit(0);
  } catch (error) {
    console.error('❌ Error:', error);
    process.exit(1);
  }
}

clearBroadcasts();

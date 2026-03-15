/**
 * Example Migration: Add indexes for audit logs
 * Created: 2025-01-01
 * 
 * This is a template migration showing best practices
 */

module.exports = {
  /**
   * Run the migration (apply changes)
   */
  async up(db, client) {
    // Start a session for transaction support (optional)
    const session = client.startSession();
    
    try {
      await session.withTransaction(async () => {
        // Create indexes for AuditLog collection
        await db.collection('auditlogs').createIndexes([
          { key: { event: 1, timestamp: -1 }, name: 'event_timestamp_idx' },
          { key: { 'actor.id': 1, timestamp: -1 }, name: 'actor_timestamp_idx' },
          { key: { 'target.id': 1, timestamp: -1 }, name: 'target_timestamp_idx' },
          { key: { 'metadata.organizationId': 1, timestamp: -1 }, name: 'org_timestamp_idx' }
        ]);
        
        console.log('✅ Created audit log indexes');
      });
    } finally {
      await session.endSession();
    }
  },
  
  /**
   * Rollback the migration (undo changes)
   */
  async down(db, client) {
    const session = client.startSession();
    
    try {
      await session.withTransaction(async () => {
        // Drop the indexes
        await db.collection('auditlogs').dropIndexes([
          'event_timestamp_idx',
          'actor_timestamp_idx',
          'target_timestamp_idx',
          'org_timestamp_idx'
        ]);
        
        console.log('✅ Dropped audit log indexes');
      });
    } finally {
      await session.endSession();
    }
  }
};

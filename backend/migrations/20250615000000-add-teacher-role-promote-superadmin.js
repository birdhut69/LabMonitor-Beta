/**
 * Migration: Add 'teacher' role support and promote first admin → superadmin
 * 
 * This migration:
 * 1. Promotes the first 'admin' user to 'superadmin' role
 * 2. Ensures the role field supports the new 4-role hierarchy
 * 
 * Role hierarchy: superadmin > admin > teacher > assistant
 */

module.exports = {
  async up(db) {
    // Check if any superadmin already exists
    const existingSuperadmin = await db.collection('users').findOne({ role: 'superadmin' });
    if (existingSuperadmin) {
      console.log(`[migrate] Superadmin already exists: ${existingSuperadmin.username} — skipping promotion.`);
      return;
    }

    // Promote the first admin user to superadmin
    const firstAdmin = await db.collection('users').findOne(
      { role: 'admin' },
      { sort: { createdAt: 1 } }
    );

    if (firstAdmin) {
      await db.collection('users').updateOne(
        { _id: firstAdmin._id },
        { $set: { role: 'superadmin', updatedAt: new Date() } }
      );
      console.log(`[migrate] Promoted user '${firstAdmin.username}' from admin → superadmin`);
    } else {
      console.log('[migrate] No admin user found to promote. Create a superadmin manually.');
    }
  },

  async down(db) {
    // Revert: demote all superadmins back to admin
    const result = await db.collection('users').updateMany(
      { role: 'superadmin' },
      { $set: { role: 'admin', updatedAt: new Date() } }
    );
    console.log(`[migrate] Reverted ${result.modifiedCount} superadmin(s) back to admin`);
  }
};

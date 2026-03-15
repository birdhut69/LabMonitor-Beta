/**
 * Migrate-mongo configuration
 * Database migration management
 */

const config = require('./config');

module.exports = {
  mongodb: {
    // Use the same connection string as the application
    url: config.database.uri,
    
    // Database name (extracted from URI or default)
    databaseName: config.database.uri.split('/').pop().split('?')[0] || 'labmonitor',
    
    options: {
      useNewUrlParser: true,
      useUnifiedTopology: true,
      serverSelectionTimeoutMS: 5000
    }
  },
  
  // The migrations dir, can be an relative or absolute path
  migrationsDir: 'migrations',
  
  // The mongodb collection where the applied changes are stored
  changelogCollectionName: 'migrations_changelog',
  
  // The file extension to create migrations and search for in migration dir
  migrationFileExtension: '.js',
  
  // Enable the algorithm to create a checksum of the file contents
  useFileHash: false,
  
  // Module loader for migrations
  moduleSystem: 'commonjs'
};

/**
 * Data Retention Worker
 * Background service for enforcing data retention policies
 * Handles automated cleanup and optional archival to cloud storage
 */

const DataRetentionPolicy = require('../models/DataRetentionPolicy');
const Screenshot = require('../models/Screenshot');
const Log = require('../models/Log');
const Command = require('../models/Command');
const AttendanceRecord = require('../models/AttendanceRecord');
const PeripheralAuditLog = require('../models/PeripheralAuditLog');
const SystemHealth = require('../models/SystemHealth');
const FileDistribution = require('../models/FileDistribution');
const logger = require('../utils/logger');
const fs = require('fs').promises;
const path = require('path');

class DataRetentionWorker {
  constructor() {
    this.schedulerInterval = null;
    this.isProcessing = false;

    // Model mapping for data types
    this.modelMapping = {
      screenshots: {
        model: Screenshot,
        dateField: 'createdAt',
        canArchive: false
      },
      commandLogs: {
        model: Command,
        dateField: 'createdAt',
        canArchive: true
      },
      auditLogs: {
        model: Log,
        dateField: 'createdAt',
        canArchive: true,
        filter: { type: { $in: ['audit', 'security', 'login'] } }
      },
      systemLogs: {
        model: Log,
        dateField: 'createdAt',
        canArchive: true,
        filter: { type: { $nin: ['audit', 'security', 'login'] } }
      },
      attendanceRecords: {
        model: AttendanceRecord,
        dateField: 'sessionDate',
        canArchive: true
      },
      peripheralLogs: {
        model: PeripheralAuditLog,
        dateField: 'timestamp',
        canArchive: true
      },
      healthSnapshots: {
        model: SystemHealth,
        dateField: 'reportedAt',
        canArchive: false
      },
      fileDistributions: {
        model: FileDistribution,
        dateField: 'completedAt',
        canArchive: false,
        preDeleteHook: this.cleanupDistributionFiles.bind(this)
      }
    };
  }

  /**
   * Start the retention worker
   */
  start() {
    if (this.schedulerInterval) return;

    logger.info('Starting DataRetentionWorker');

    // Run hourly check for due policies
    this.schedulerInterval = setInterval(() => {
      this.processRetentionPolicies().catch(err => {
        logger.error('DataRetentionWorker error:', err);
      });
    }, 60 * 60 * 1000); // Every hour

    // Check immediately on start (with delay to let other services initialize)
    setTimeout(() => {
      this.processRetentionPolicies().catch(err => {
        logger.error('Initial retention check failed:', err);
      });
    }, 30000); // 30 second delay on startup
  }

  /**
   * Stop the worker
   */
  stop() {
    if (this.schedulerInterval) {
      clearInterval(this.schedulerInterval);
      this.schedulerInterval = null;
      logger.info('DataRetentionWorker stopped');
    }
  }

  /**
   * Process all active retention policies
   */
  async processRetentionPolicies() {
    if (this.isProcessing) {
      logger.debug('Retention processing already in progress, skipping');
      return;
    }

    this.isProcessing = true;
    const startTime = Date.now();

    try {
      // Find all active policies due for execution
      const policies = await DataRetentionPolicy.find({
        isActive: true,
        $or: [
          { nextScheduledRun: { $lte: new Date() } },
          { nextScheduledRun: null }
        ]
      });

      logger.info(`Processing ${policies.length} retention policies`);

      for (const policy of policies) {
        await this.executePolicy(policy);
      }

      logger.info(`Retention processing completed in ${Date.now() - startTime}ms`);

    } catch (error) {
      logger.error('Error processing retention policies:', error);
    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * Execute a single retention policy
   */
  async executePolicy(policy) {
    const executionId = `exec_${Date.now()}`;
    const results = {};
    let totalDeleted = 0;
    let totalArchived = 0;
    let hasErrors = false;

    logger.info(`Executing retention policy: ${policy.name} (${policy._id})`);

    try {
      // Process each enabled data type
      for (const [dataType, rule] of Object.entries(policy.rules)) {
        if (!rule.enabled) continue;

        const result = await this.processDataType(
          policy.organizationId,
          dataType,
          rule,
          policy.archiveSettings
        );

        results[dataType] = result;
        totalDeleted += result.deleted || 0;
        totalArchived += result.archived || 0;

        if (result.error) {
          hasErrors = true;
        }
      }

      // Update policy execution history
      policy.lastExecution = {
        executedAt: new Date(),
        success: !hasErrors,
        itemsDeleted: totalDeleted,
        itemsArchived: totalArchived,
        executionTimeMs: Date.now() - parseInt(executionId.split('_')[1]),
        details: results
      };

      // Calculate next run
      policy.nextScheduledRun = this.calculateNextRun(policy.schedule);

      await policy.save();

      // Log execution
      await Log.create({
        type: 'data_retention',
        level: hasErrors ? 'warning' : 'info',
        message: `Data retention executed: ${policy.name}`,
        details: {
          policyId: policy._id,
          executionId,
          totalDeleted,
          totalArchived,
          results
        },
        organizationId: policy.organizationId
      });

    } catch (error) {
      logger.error(`Policy execution failed: ${policy._id}`, error);

      policy.lastExecution = {
        executedAt: new Date(),
        success: false,
        error: error.message
      };
      await policy.save();
    }
  }

  /**
   * Process data retention for a specific data type
   */
  async processDataType(organizationId, dataType, rule, archiveSettings) {
    const mapping = this.modelMapping[dataType];
    if (!mapping) {
      return { error: `Unknown data type: ${dataType}` };
    }

    const { model, dateField, canArchive, filter, preDeleteHook } = mapping;
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - rule.retentionDays);

    const query = {
      organizationId,
      [dateField]: { $lt: cutoffDate },
      ...(filter || {})
    };

    let archived = 0;
    let deleted = 0;

    try {
      // Archive before deletion if enabled
      if (rule.archiveBeforeDelete && canArchive && archiveSettings?.enabled) {
        archived = await this.archiveData(model, query, archiveSettings, dataType);
      }

      // Run pre-delete hook if exists
      if (preDeleteHook) {
        await preDeleteHook(query);
      }

      // Delete data
      const deleteResult = await model.deleteMany(query);
      deleted = deleteResult.deletedCount;

      logger.info(`Retention ${dataType}: deleted ${deleted}, archived ${archived}`);

      return { deleted, archived, cutoffDate };

    } catch (error) {
      logger.error(`Retention error for ${dataType}:`, error);
      return { error: error.message, cutoffDate };
    }
  }

  /**
   * Archive data to cloud storage
   */
  async archiveData(model, query, archiveSettings, dataType) {
    const docs = await model.find(query).lean();
    if (docs.length === 0) return 0;

    const archiveData = JSON.stringify(docs);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const archiveKey = `${archiveSettings.pathPrefix}/${dataType}/${timestamp}.json`;

    try {
      switch (archiveSettings.provider) {
        case 's3':
          await this.archiveToS3(archiveData, archiveKey, archiveSettings.credentials);
          break;
        case 'azure':
          await this.archiveToAzure(archiveData, archiveKey, archiveSettings.credentials);
          break;
        case 'gcs':
          await this.archiveToGCS(archiveData, archiveKey, archiveSettings.credentials);
          break;
        default:
          // Local file archival fallback
          await this.archiveToLocal(archiveData, archiveKey);
      }

      logger.info(`Archived ${docs.length} ${dataType} records to ${archiveSettings.provider}:${archiveKey}`);
      return docs.length;

    } catch (error) {
      logger.error(`Archive failed for ${dataType}:`, error);
      throw error;
    }
  }

  /**
   * Archive to AWS S3
   */
  async archiveToS3(data, key, credentials) {
    // Lazy load AWS SDK
    const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');

    const client = new S3Client({
      region: credentials.region,
      credentials: {
        accessKeyId: credentials.accessKeyId,
        secretAccessKey: credentials.secretAccessKey
      }
    });

    await client.send(new PutObjectCommand({
      Bucket: credentials.bucket,
      Key: key,
      Body: data,
      ContentType: 'application/json'
    }));
  }

  /**
   * Archive to Azure Blob Storage
   */
  async archiveToAzure(data, key, credentials) {
    const { BlobServiceClient } = require('@azure/storage-blob');

    const client = BlobServiceClient.fromConnectionString(credentials.connectionString);
    const containerClient = client.getContainerClient(credentials.containerName);
    const blobClient = containerClient.getBlockBlobClient(key);

    await blobClient.upload(data, data.length, {
      blobHTTPHeaders: { blobContentType: 'application/json' }
    });
  }

  /**
   * Archive to Google Cloud Storage
   */
  async archiveToGCS(data, key, credentials) {
    const { Storage } = require('@google-cloud/storage');

    const storage = new Storage({
      projectId: credentials.projectId,
      keyFilename: credentials.keyFilePath
    });

    const bucket = storage.bucket(credentials.bucket);
    const file = bucket.file(key);

    await file.save(data, {
      contentType: 'application/json'
    });
  }

  /**
   * Archive to local filesystem (fallback)
   */
  async archiveToLocal(data, key) {
    const archiveDir = process.env.LOCAL_ARCHIVE_DIR || './archives';
    const filePath = path.join(archiveDir, key);
    const dir = path.dirname(filePath);

    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(filePath, data);
  }

  /**
   * Cleanup distribution files before deletion
   */
  async cleanupDistributionFiles(query) {
    const dists = await FileDistribution.find(query).select('file.storedPath').lean();

    for (const dist of dists) {
      if (dist.file?.storedPath) {
        try {
          await fs.unlink(dist.file.storedPath);
        } catch (error) {
          if (error.code !== 'ENOENT') {
            logger.error(`Failed to delete distribution file: ${dist.file.storedPath}`, error);
          }
        }
      }
    }
  }

  /**
   * Calculate next scheduled run time
   */
  calculateNextRun(schedule) {
    if (!schedule?.enabled) return null;

    const now = new Date();
    const [hours, minutes] = schedule.time.split(':').map(Number);

    // Start from tomorrow
    const nextRun = new Date(now);
    nextRun.setDate(nextRun.getDate() + 1);
    nextRun.setHours(hours, minutes, 0, 0);

    // Find next matching day
    for (let i = 0; i < 7; i++) {
      const dayOfWeek = (nextRun.getDay() + i) % 7;
      if (schedule.dayOfWeek.includes(dayOfWeek)) {
        nextRun.setDate(nextRun.getDate() + i);
        return nextRun;
      }
    }

    // Default to next day at scheduled time
    return nextRun;
  }

  /**
   * Manually trigger retention for an organization
   */
  async triggerManualExecution(organizationId, userId) {
    const policy = await DataRetentionPolicy.findOne({ organizationId, isActive: true });
    if (!policy) {
      throw new Error('No active retention policy found');
    }

    await Log.create({
      type: 'data_retention',
      message: 'Manual retention execution triggered',
      details: { triggeredBy: userId, policyId: policy._id },
      organizationId
    });

    // Execute in background
    setImmediate(() => {
      this.executePolicy(policy).catch(err => {
        logger.error('Manual retention execution failed:', err);
      });
    });

    return { message: 'Retention execution started', policyId: policy._id };
  }

  /**
   * Get retention statistics for an organization
   */
  async getRetentionStats(organizationId) {
    const stats = {};

    for (const [dataType, mapping] of Object.entries(this.modelMapping)) {
      const { model, dateField, filter } = mapping;
      const query = { organizationId, ...(filter || {}) };

      const count = await model.countDocuments(query);

      // Get oldest record
      const oldest = await model.findOne(query)
        .sort({ [dateField]: 1 })
        .select(dateField)
        .lean();

      // Get newest record
      const newest = await model.findOne(query)
        .sort({ [dateField]: -1 })
        .select(dateField)
        .lean();

      stats[dataType] = {
        totalRecords: count,
        oldestRecord: oldest?.[dateField] || null,
        newestRecord: newest?.[dateField] || null
      };
    }

    return stats;
  }

  /**
   * Preview what would be deleted by a policy
   */
  async previewDeletion(policyId) {
    const policy = await DataRetentionPolicy.findById(policyId);
    if (!policy) {
      throw new Error('Policy not found');
    }

    const preview = {};

    for (const [dataType, rule] of Object.entries(policy.rules)) {
      if (!rule.enabled) {
        preview[dataType] = { enabled: false, count: 0 };
        continue;
      }

      const mapping = this.modelMapping[dataType];
      if (!mapping) continue;

      const { model, dateField, filter } = mapping;
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - rule.retentionDays);

      const count = await model.countDocuments({
        organizationId: policy.organizationId,
        [dateField]: { $lt: cutoffDate },
        ...(filter || {})
      });

      preview[dataType] = {
        enabled: true,
        retentionDays: rule.retentionDays,
        cutoffDate,
        recordsToDelete: count,
        archiveBeforeDelete: rule.archiveBeforeDelete
      };
    }

    return preview;
  }
}

module.exports = new DataRetentionWorker();

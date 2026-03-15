const express = require('express');
const router = express.Router();
const storage = require('../utils/storage');
const logger = require('../utils/logger');
const { protect, requireMinRole } = require('../middleware/auth');

// All routes require authentication
router.use(protect);

// POST /api/storage/presign
// Generate presigned URL for uploading screenshots
// body: { deviceId, filename, expiresInSeconds? }
router.post('/presign', async (req, res) => {
  try {
    const { deviceId, filename, expiresInSeconds } = req.body || {};
    
    if (!deviceId || !filename) {
      return res.status(400).json({ 
        error: 'deviceId and filename required',
        details: 'Both deviceId and filename must be provided'
      });
    }
    
    if (!storage.isS3Enabled()) {
      return res.status(400).json({ 
        error: 'S3 not enabled on server',
        details: 'Set ENABLE_S3=true in environment variables to use S3 storage'
      });
    }
    
    const expires = typeof expiresInSeconds === 'number' ? expiresInSeconds : undefined;
    const presign = await storage.getPresignedUpload(deviceId, filename, expires);
    
    logger.info({ deviceId, filename, expires: presign.expiresIn }, 'Generated presigned upload URL');
    
    return res.json({
      success: true,
      ...presign
    });
  } catch (err) {
    logger.error({ error: err.message, stack: err.stack }, 'Presign upload error');
    return res.status(500).json({ 
      error: 'presign_failed'
    });
  }
});

// POST /api/storage/presign-get
// Generate presigned URL for downloading/viewing objects
// body: { objectKey, expiresInSeconds? }
router.post('/presign-get', async (req, res) => {
  try {
    const { objectKey, expiresInSeconds } = req.body || {};
    
    if (!objectKey) {
      return res.status(400).json({ 
        error: 'objectKey required',
        details: 'objectKey must be provided'
      });
    }
    
    if (!storage.isS3Enabled()) {
      return res.status(400).json({ 
        error: 'S3 not enabled on server',
        details: 'Set ENABLE_S3=true in environment variables'
      });
    }
    
    const expires = typeof expiresInSeconds === 'number' ? expiresInSeconds : undefined;
    const presign = await storage.getPresignedGet(objectKey, expires);
    
    logger.info({ objectKey, expires: presign.expiresIn }, 'Generated presigned get URL');
    
    return res.json({
      success: true,
      ...presign
    });
  } catch (err) {
    logger.error({ error: err.message, stack: err.stack }, 'Presign get error');
    return res.status(500).json({ 
      error: 'presign_get_failed'
    });
  }
});

// GET /api/storage/screenshots/:deviceId
// List screenshots for a device
router.get('/screenshots/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const maxKeys = parseInt(req.query.limit) || 50;
    
    if (!storage.isS3Enabled()) {
      return res.status(400).json({ 
        error: 'S3 not enabled on server'
      });
    }
    
    const screenshots = await storage.listScreenshots(deviceId, maxKeys);
    
    return res.json({
      success: true,
      deviceId,
      count: screenshots.length,
      screenshots
    });
  } catch (err) {
    logger.error({ error: err.message, deviceId: req.params.deviceId }, 'List screenshots error');
    return res.status(500).json({ 
      error: 'list_failed'
    });
  }
});

// DELETE /api/storage/object (admin+ only)
// Delete an object from S3
// body: { objectKey }
router.delete('/object', requireMinRole('admin'), async (req, res) => {
  try {
    const { objectKey } = req.body || {};
    
    if (!objectKey) {
      return res.status(400).json({ 
        error: 'objectKey required'
      });
    }
    
    if (!storage.isS3Enabled()) {
      return res.status(400).json({ 
        error: 'S3 not enabled on server'
      });
    }
    
    await storage.deleteObject(objectKey);
    
    logger.info({ objectKey }, 'Deleted object from S3');
    
    return res.json({
      success: true,
      message: 'Object deleted successfully'
    });
  } catch (err) {
    logger.error({ error: err.message, stack: err.stack }, 'Delete object error');
    return res.status(500).json({ 
      error: 'delete_failed'
    });
  }
});

// GET /api/storage/status
// Check S3 storage status
router.get('/status', (req, res) => {
  const enabled = storage.isS3Enabled();
  return res.json({
    success: true,
    s3Enabled: enabled,
    bucket: enabled ? process.env.S3_BUCKET : null,
    region: enabled ? (process.env.S3_REGION || process.env.AWS_REGION) : null
  });
});

module.exports = router;

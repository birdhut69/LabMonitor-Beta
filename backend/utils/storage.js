/**
 * Storage utility for S3/MinIO presigned URLs and object operations.
 * Uses AWS SDK v3 if ENABLE_S3=true. All functions are safe no-ops when
 * S3 is not enabled (they will throw a clear error instead).
 */
const DEFAULT_EXPIRES = 900; // 15 minutes

function isS3Enabled() {
  return (process.env.ENABLE_S3 || 'false').toLowerCase() === 'true';
}

function ensureS3() {
  if (!isS3Enabled()) throw new Error('S3 is not enabled (set ENABLE_S3=true)');
}

let s3Client = null;
async function getS3Client() {
  if (s3Client) return s3Client;
  ensureS3();
  // Lazy require to avoid pulling SDK when not needed
  const { S3Client, DeleteObjectCommand, ListObjectsV2Command } = require('@aws-sdk/client-s3');
  const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

  const region = process.env.S3_REGION || process.env.AWS_REGION || 'us-east-1';
  const endpoint = process.env.S3_ENDPOINT || undefined;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY;

  const opts = {
    region,
    credentials: accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined
  };
  if (endpoint) {
    opts.endpoint = endpoint;
    // For MinIO compatibility
    opts.forcePathStyle = true;
  }

  s3Client = { client: new S3Client(opts), DeleteObjectCommand, ListObjectsV2Command, getSignedUrl };
  return s3Client;
}

function makeKey(deviceId, filename) {
  const ts = Date.now();
  // sanitize filename
  const safe = filename ? filename.replace(/[^a-zA-Z0-9._-]/g, '_') : `${ts}.jpg`;
  return `screenshots/${deviceId}/screenshot_${deviceId}_${ts}_${safe}`;
}

async function getPresignedUpload(deviceId, filename, expires = DEFAULT_EXPIRES) {
  ensureS3();
  const S = await getS3Client();
  const { client, getSignedUrl } = S;
  const key = makeKey(deviceId, filename);
  const { PutObjectCommand } = require('@aws-sdk/client-s3');
  const cmd = new PutObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key });
  const url = await getSignedUrl(client, cmd, { expiresIn: expires });
  return { key, url, expiresIn: expires };
}

// Direct upload from buffer (used when agent posts base64 over WS)
async function putBuffer(deviceId, filename, buffer, contentType = 'image/jpeg') {
  ensureS3();
  const S = await getS3Client();
  const { client } = S;
  const key = makeKey(deviceId, filename);
  const { PutObjectCommand } = require('@aws-sdk/client-s3');
  const cmd = new PutObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key, Body: buffer, ContentType: contentType });
  await client.send(cmd);
  return key;
}

async function getPresignedGet(objectKey, expires = DEFAULT_EXPIRES) {
  ensureS3();
  const S = await getS3Client();
  const { client, getSignedUrl } = S;
  const { GetObjectCommand } = require('@aws-sdk/client-s3');
  const cmd = new GetObjectCommand({ Bucket: process.env.S3_BUCKET, Key: objectKey });
  const url = await getSignedUrl(client, cmd, { expiresIn: expires });
  return { url, expiresIn: expires };
}

async function deleteObject(objectKey) {
  ensureS3();
  const S = await getS3Client();
  const { client, DeleteObjectCommand } = S;
  const cmd = new DeleteObjectCommand({ Bucket: process.env.S3_BUCKET, Key: objectKey });
  return client.send(cmd);
}

async function listScreenshots(deviceId, maxKeys = 50) {
  ensureS3();
  const S = await getS3Client();
  const { client, ListObjectsV2Command } = S;
  const prefix = `screenshots/${deviceId}/`;
  const cmd = new ListObjectsV2Command({ Bucket: process.env.S3_BUCKET, Prefix: prefix, MaxKeys: maxKeys });
  const res = await client.send(cmd);
  const items = (res.Contents || []).map(o => ({ key: o.Key, size: o.Size, lastModified: o.LastModified }));
  return items;
}

module.exports = {
  isS3Enabled,
  getPresignedUpload,
  getPresignedGet,
  putBuffer,
  deleteObject,
  listScreenshots
};

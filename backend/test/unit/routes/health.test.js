/**
 * Tests for routes/health.js
 * Covers /health, /health/ready, /health/live endpoints
 * and the _getServerIps() helper used for cross-subnet discovery.
 */

const request = require('supertest');
const express = require('express');

// --- mocks (must be before require) ---

jest.mock('mongoose', () => ({
  connection: { readyState: 1 }
}));

jest.mock('../../../utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn()
}));

jest.mock('../../../utils/redisPubSub', () => ({
  isConnected: jest.fn(() => false)
}));

jest.mock('../../../utils/connectionManager', () => ({
  getMetrics: jest.fn(() => ({
    totalConnections: 0, peakConnections: 0, activeRooms: 0,
    connectionAttempts: 0, connectionRejections: 0, droppedFrames: 0,
    slowClients: 0, messagesRelayed: 0, bytesRelayed: 0,
    connectionsByRoom: {}
  }))
}));

jest.mock('../../../utils/frameOptimizer', () => ({
  getMetrics: jest.fn(() => ({
    framesProcessed: 0, framesSkipped: 0,
    compressionEnabled: false, compressionRatio: 1,
    avgProcessingTime: 0, bytesOriginal: 0, bytesCompressed: 0,
    rooms: {}
  }))
}));

jest.mock('../../../middleware/auth', () => ({
  requireAuth: (req, res, next) => {
    req.user = { _id: 'test-admin', role: 'admin' };
    next();
  },
  requireAdmin: (req, res, next) => next()
}));

const healthRouter = require('../../../routes/health');
const redisPubSub = require('../../../utils/redisPubSub');
const mongoose = require('mongoose');

function createApp() {
  const app = express();
  app.use('/', healthRouter);
  return app;
}

describe('Health Routes', () => {
  let app;
  beforeEach(() => {
    app = createApp();
    jest.clearAllMocks();
  });

  // =======================
  // GET /health
  // =======================
  describe('GET /health', () => {
    it('returns 200 with status ok', async () => {
      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ok');
      expect(res.body.service).toBe('lockstep-api');
    });

    it('includes timestamp and uptime', async () => {
      const res = await request(app).get('/health');
      expect(res.body.timestamp).toBeDefined();
      expect(typeof res.body.uptime).toBe('number');
    });

    it('includes serverIps array for cross-subnet discovery', async () => {
      const res = await request(app).get('/health');
      expect(Array.isArray(res.body.serverIps)).toBe(true);
      // On any machine with at least one interface, we should get IPs
      // (In CI the loopback may be all that is available but _getServerIps filters internal)
      expect(res.body.serverIps).toBeDefined();
    });

    it('serverIps contains only IPv4 non-internal addresses', async () => {
      const res = await request(app).get('/health');
      for (const ip of res.body.serverIps) {
        expect(typeof ip).toBe('string');
        // Should match IPv4 pattern
        expect(ip).toMatch(/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/);
        // Should not be loopback
        expect(ip).not.toBe('127.0.0.1');
      }
    });
  });

  // =======================
  // GET /health/ready
  // =======================
  describe('GET /health/ready', () => {
    it('returns 200 when MongoDB is connected', async () => {
      mongoose.connection.readyState = 1;
      const res = await request(app).get('/health/ready');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ready');
      expect(res.body.checks.mongodb).toBe('healthy');
    });

    it('returns 503 when MongoDB is disconnected', async () => {
      mongoose.connection.readyState = 0;
      const res = await request(app).get('/health/ready');
      expect(res.status).toBe(503);
      expect(res.body.status).toBe('not_ready');
      expect(res.body.checks.mongodb).toBe('unhealthy');
    });

    it('reports Redis status', async () => {
      redisPubSub.isConnected.mockReturnValue(true);
      mongoose.connection.readyState = 1;
      const res = await request(app).get('/health/ready');
      expect(res.body.checks.redis).toBe('healthy');
    });

    it('reports Redis unavailable when not connected', async () => {
      redisPubSub.isConnected.mockReturnValue(false);
      mongoose.connection.readyState = 1;
      const res = await request(app).get('/health/ready');
      expect(res.body.checks.redis).toBe('unavailable');
    });

    it('includes memory usage info', async () => {
      mongoose.connection.readyState = 1;
      const res = await request(app).get('/health/ready');
      expect(res.body.checks.memory).toBeDefined();
      expect(res.body.checks.memory.used).toBeDefined();
      expect(res.body.checks.memory.total).toBeDefined();
      expect(typeof res.body.checks.memory.percentage).toBe('number');
    });

    it('includes uptime and service info', async () => {
      mongoose.connection.readyState = 1;
      const res = await request(app).get('/health/ready');
      expect(typeof res.body.uptime).toBe('number');
      expect(res.body.service).toBe('lockstep-api');
    });
  });

  // =======================
  // GET /health/live
  // =======================
  describe('GET /health/live', () => {
    it('returns 200 with status alive', async () => {
      const res = await request(app).get('/health/live');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('alive');
    });

    it('includes timestamp and uptime', async () => {
      const res = await request(app).get('/health/live');
      expect(res.body.timestamp).toBeDefined();
      expect(typeof res.body.uptime).toBe('number');
    });
  });
});

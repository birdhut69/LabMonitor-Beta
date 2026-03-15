/**
 * Tests for utils/safeError.js
 */
const { scrubErrorResponses } = require('../../utils/safeError');

describe('scrubErrorResponses middleware', () => {
  let req, res, next;

  beforeEach(() => {
    req = { id: 'req-123' };
    next = jest.fn();
    res = {
      statusCode: 200,
      json: jest.fn(),
    };
    // Bind mock so the middleware can reassign
    res.json.bind = function () { return res.json; };
  });

  it('is a no-op in non-production environments', () => {
    const origEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    scrubErrorResponses(req, res, next);
    process.env.NODE_ENV = origEnv;

    expect(next).toHaveBeenCalled();
    // res.json should NOT be wrapped (it stays the same mock)
  });

  describe('in production', () => {
    let origEnv;

    beforeEach(() => {
      origEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
    });

    afterEach(() => {
      process.env.NODE_ENV = origEnv;
    });

    it('strips sensitive fields from 5xx responses', () => {
      let capturedBody;
      const originalJson = jest.fn((body) => { capturedBody = body; });
      res.json = originalJson;
      res.json.bind = function () { return originalJson; };

      scrubErrorResponses(req, res, next);
      expect(next).toHaveBeenCalled();

      // Simulate a 500 error response
      res.statusCode = 500;
      res.json({
        error: 'Something went wrong',
        stack: 'Error: at file.js:10',
        details: { dbQuery: 'select *' },
        message: 'Internal error details',
      });

      expect(capturedBody).not.toHaveProperty('stack');
      expect(capturedBody).not.toHaveProperty('details');
      expect(capturedBody).not.toHaveProperty('message');
      expect(capturedBody.success).toBe(false);
      expect(capturedBody.requestId).toBe('req-123');
      expect(capturedBody.error).toBe('Something went wrong');
    });

    it('preserves 4xx responses unchanged', () => {
      let capturedBody;
      const originalJson = jest.fn((body) => { capturedBody = body; });
      res.json = originalJson;
      res.json.bind = function () { return originalJson; };

      scrubErrorResponses(req, res, next);
      res.statusCode = 400;
      res.json({ error: 'Bad request', details: 'some detail' });

      expect(capturedBody).toEqual({ error: 'Bad request', details: 'some detail' });
    });

    it('adds generic error message when missing on 5xx', () => {
      let capturedBody;
      const originalJson = jest.fn((body) => { capturedBody = body; });
      res.json = originalJson;
      res.json.bind = function () { return originalJson; };

      scrubErrorResponses(req, res, next);
      res.statusCode = 503;
      res.json({ stack: 'blah' });

      expect(capturedBody.error).toBe('Internal server error');
      expect(capturedBody.success).toBe(false);
    });
  });
});

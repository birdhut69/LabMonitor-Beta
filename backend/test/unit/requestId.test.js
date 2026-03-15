/**
 * Unit tests for requestId middleware
 * Tests: requestId assignment, header propagation, correlationId
 */

const { requestId, correlationId } = require('../../middleware/requestId');

describe('requestId middleware', () => {
  let req, res, next;

  beforeEach(() => {
    req = global.testUtils.mockReq();
    req.get = jest.fn().mockReturnValue(undefined);
    res = global.testUtils.mockRes();
    res.setHeader = jest.fn();
    next = global.testUtils.mockNext();
  });

  it('should generate a UUID when no X-Request-ID header is present', () => {
    requestId(req, res, next);

    expect(req.id).toBeDefined();
    expect(req.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('should use X-Request-ID header when provided', () => {
    req.get = jest.fn((name) => {
      if (name === 'X-Request-ID') return 'upstream-req-id-123';
      return undefined;
    });

    requestId(req, res, next);

    expect(req.id).toBe('upstream-req-id-123');
  });

  it('should fall back to X-Correlation-ID header', () => {
    req.get = jest.fn((name) => {
      if (name === 'X-Correlation-ID') return 'corr-id-456';
      return undefined;
    });

    requestId(req, res, next);

    expect(req.id).toBe('corr-id-456');
  });

  it('should set X-Request-ID response header', () => {
    requestId(req, res, next);

    expect(res.setHeader).toHaveBeenCalledWith('X-Request-ID', req.id);
  });

  it('should always call next()', () => {
    requestId(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });
});

describe('correlationId middleware', () => {
  let req, res, next;

  beforeEach(() => {
    req = global.testUtils.mockReq();
    req.id = 'existing-request-id';
    req.get = jest.fn().mockReturnValue(undefined);
    res = global.testUtils.mockRes();
    res.setHeader = jest.fn();
    next = global.testUtils.mockNext();
  });

  it('should use X-Correlation-ID header when provided', () => {
    req.get = jest.fn((name) => {
      if (name === 'X-Correlation-ID') return 'upstream-corr-id';
      return undefined;
    });

    correlationId(req, res, next);

    expect(req.correlationId).toBe('upstream-corr-id');
    expect(res.setHeader).toHaveBeenCalledWith('X-Correlation-ID', 'upstream-corr-id');
  });

  it('should fall back to req.id when no X-Correlation-ID header', () => {
    correlationId(req, res, next);

    expect(req.correlationId).toBe('existing-request-id');
    expect(res.setHeader).toHaveBeenCalledWith('X-Correlation-ID', 'existing-request-id');
  });

  it('should always call next()', () => {
    correlationId(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});

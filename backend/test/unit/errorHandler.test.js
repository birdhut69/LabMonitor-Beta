/**
 * Unit tests for centralized error handler middleware
 * Tests: AppError, errorHandler, notFoundHandler, asyncHandler
 */

const {
  AppError,
  errorHandler,
  notFoundHandler,
  asyncHandler,
} = require('../../middleware/errorHandler');

describe('AppError', () => {
  it('should create an error with default values', () => {
    const err = new AppError('Something broke');
    expect(err.message).toBe('Something broke');
    expect(err.statusCode).toBe(500);
    expect(err.isOperational).toBe(true);
    expect(err.timestamp).toBeDefined();
    expect(err).toBeInstanceOf(Error);
  });

  it('should accept custom status code and isOperational', () => {
    const err = new AppError('Not found', 404, false);
    expect(err.statusCode).toBe(404);
    expect(err.isOperational).toBe(false);
  });
});

describe('errorHandler', () => {
  let req, res, next;

  beforeEach(() => {
    req = global.testUtils.mockReq();
    req.id = 'test-request-id';
    req.method = 'GET';
    req.url = '/test';
    req.ip = '127.0.0.1';
    res = global.testUtils.mockRes();
    next = global.testUtils.mockNext();
    process.env.NODE_ENV = 'test';
  });

  it('should return standardized error response format', () => {
    const err = new AppError('Bad input', 400);

    errorHandler(err, req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    const response = res.json.mock.calls[0][0];
    expect(response.success).toBe(false);
    expect(response.error).toEqual({
      code: 'REQUEST_ERROR',
      message: 'Bad input',
    });
    expect(response.requestId).toBe('test-request-id');
  });

  it('should use INTERNAL_ERROR code for 5xx errors', () => {
    const err = new AppError('Server crash', 500);

    errorHandler(err, req, res, next);

    expect(res.status).toHaveBeenCalledWith(500);
    const response = res.json.mock.calls[0][0];
    expect(response.error.code).toBe('INTERNAL_ERROR');
  });

  it('should handle Mongoose CastError as 404', () => {
    const err = new Error('Cast to ObjectId failed');
    err.name = 'CastError';

    errorHandler(err, req, res, next);

    expect(res.status).toHaveBeenCalledWith(404);
    const response = res.json.mock.calls[0][0];
    expect(response.error.message).toBe('Resource not found');
  });

  it('should handle Mongoose duplicate key (11000)', () => {
    const err = new Error('Duplicate');
    err.code = 11000;
    err.keyPattern = { email: 1 };

    errorHandler(err, req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    const response = res.json.mock.calls[0][0];
    expect(response.error.message).toBe('email already exists');
  });

  it('should handle Mongoose ValidationError', () => {
    const err = new Error('Validation failed');
    err.name = 'ValidationError';
    err.errors = {
      name: { message: 'Name is required' },
      email: { message: 'Invalid email' },
    };

    errorHandler(err, req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    const response = res.json.mock.calls[0][0];
    expect(response.error.message).toContain('Name is required');
    expect(response.error.message).toContain('Invalid email');
  });

  it('should handle JsonWebTokenError', () => {
    const err = new Error('jwt malformed');
    err.name = 'JsonWebTokenError';

    errorHandler(err, req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    const response = res.json.mock.calls[0][0];
    expect(response.error.message).toBe('Invalid token');
  });

  it('should handle TokenExpiredError', () => {
    const err = new Error('jwt expired');
    err.name = 'TokenExpiredError';

    errorHandler(err, req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json.mock.calls[0][0].error.message).toBe('Token expired');
  });

  it('should handle MulterError LIMIT_FILE_SIZE', () => {
    const err = new Error('File too big');
    err.name = 'MulterError';
    err.code = 'LIMIT_FILE_SIZE';

    errorHandler(err, req, res, next);

    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json.mock.calls[0][0].error.message).toBe('File too large');
  });

  it('should auto-generate requestId when req.id is absent', () => {
    delete req.id;
    const err = new AppError('Oops', 400);

    errorHandler(err, req, res, next);

    const response = res.json.mock.calls[0][0];
    // requestId is always present (auto-generated if not on req)
    expect(response.requestId).toBeDefined();
    expect(typeof response.requestId).toBe('string');
    expect(response.requestId.length).toBeGreaterThan(0);
  });

  it('should scrub message for 5xx in production', () => {
    process.env.NODE_ENV = 'production';
    const err = new Error('database connection pool exhausted');

    errorHandler(err, req, res, next);

    expect(res.status).toHaveBeenCalledWith(500);
    const response = res.json.mock.calls[0][0];
    expect(response.error.message).toBe('Internal server error');
    // Restore
    process.env.NODE_ENV = 'test';
  });
});

describe('notFoundHandler', () => {
  it('should create a 404 AppError and call next', () => {
    const req = { originalUrl: '/api/nonexistent' };
    const res = {};
    const next = jest.fn();

    notFoundHandler(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    const err = next.mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(404);
    expect(err.message).toContain('/api/nonexistent');
  });
});

describe('asyncHandler', () => {
  it('should pass sync return through', async () => {
    const handler = asyncHandler((req, res) => {
      res.json({ ok: true });
    });
    const res = global.testUtils.mockRes();
    const next = global.testUtils.mockNext();

    await handler({}, res, next);

    expect(res.json).toHaveBeenCalledWith({ ok: true });
    expect(next).not.toHaveBeenCalled();
  });

  it('should catch rejected promises and call next(err)', async () => {
    const err = new Error('async boom');
    const handler = asyncHandler(async () => {
      throw err;
    });
    const next = jest.fn();

    await handler({}, {}, next);

    expect(next).toHaveBeenCalledWith(err);
  });
});

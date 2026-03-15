/**
 * Unit tests for apiResponse utility
 * Tests: successResponse, errorResponse, ErrorCodes, paginatedResponse
 */

const {
  successResponse,
  errorResponse,
  ErrorCodes,
  paginatedResponse,
} = require('../../utils/apiResponse');

describe('successResponse', () => {
  let res;

  beforeEach(() => {
    res = global.testUtils.mockRes();
    // Simulate Express attaching req to res
    res.req = { id: 'req-abc-123' };
  });

  it('should return 200 with success: true and data', () => {
    successResponse(res, { users: [] }, 'Users fetched');

    expect(res.status).toHaveBeenCalledWith(200);
    const body = res.json.mock.calls[0][0];
    expect(body.success).toBe(true);
    expect(body.data).toEqual({ users: [] });
    expect(body.message).toBe('Users fetched');
  });

  it('should attach requestId from res.req.id', () => {
    successResponse(res, {});

    const body = res.json.mock.calls[0][0];
    expect(body.requestId).toBe('req-abc-123');
  });

  it('should support custom status code', () => {
    successResponse(res, {}, 'Created', 201);

    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('should omit requestId when req.id is absent', () => {
    res.req = {};
    successResponse(res, {});

    const body = res.json.mock.calls[0][0];
    expect(body.requestId).toBeUndefined();
  });
});

describe('errorResponse', () => {
  let res;

  beforeEach(() => {
    res = global.testUtils.mockRes();
    res.req = { id: 'req-err-456' };
  });

  it('should return structured error object with code and message', () => {
    errorResponse(res, ErrorCodes.VALIDATION_ERROR, 'Name is required', 400);

    expect(res.status).toHaveBeenCalledWith(400);
    const body = res.json.mock.calls[0][0];
    expect(body.success).toBe(false);
    expect(body.error).toEqual({
      code: ErrorCodes.VALIDATION_ERROR,
      message: 'Name is required',
    });
    expect(body.requestId).toBe('req-err-456');
  });

  it('should include details in development mode', () => {
    const origEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';

    errorResponse(res, ErrorCodes.VALIDATION_ERROR, 'Bad input', 422, {
      fields: ['email'],
    });

    const body = res.json.mock.calls[0][0];
    expect(body.details).toEqual({ fields: ['email'] });
    process.env.NODE_ENV = origEnv;
  });

  it('should omit details in non-development mode', () => {
    errorResponse(res, ErrorCodes.VALIDATION_ERROR, 'Bad input', 422, {
      fields: ['email'],
    });

    const body = res.json.mock.calls[0][0];
    expect(body.details).toBeUndefined();
  });
});

describe('ErrorCodes', () => {
  it('should have VALIDATION_ERROR', () => {
    expect(ErrorCodes.VALIDATION_ERROR).toBeDefined();
  });

  it('should have NOT_FOUND', () => {
    expect(ErrorCodes.NOT_FOUND).toBeDefined();
  });

  it('should have UNAUTHORIZED', () => {
    expect(ErrorCodes.UNAUTHORIZED).toBeDefined();
  });

  it('should have INTERNAL_ERROR', () => {
    expect(ErrorCodes.INTERNAL_ERROR).toBeDefined();
  });
});

describe('paginatedResponse', () => {
  let res;

  beforeEach(() => {
    res = global.testUtils.mockRes();
    res.req = { id: 'req-page-789' };
  });

  it('should include pagination metadata', () => {
    paginatedResponse(res, [{ id: 1 }, { id: 2 }], {
      total: 50,
      page: 1,
      limit: 10,
    });

    const body = res.json.mock.calls[0][0];
    expect(body.success).toBe(true);
    expect(body.data.items).toHaveLength(2);
    expect(body.data.pagination).toEqual(
      expect.objectContaining({
        total: 50,
        page: 1,
        limit: 10,
      })
    );
  });
});

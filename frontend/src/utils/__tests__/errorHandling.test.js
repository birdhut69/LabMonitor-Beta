import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getErrorMessage, logError, handleFetchError } from '../errorHandling';

describe('getErrorMessage', () => {
  it('returns default message for falsy input', () => {
    expect(getErrorMessage(null)).toBe('An unknown error occurred');
    expect(getErrorMessage(undefined)).toBe('An unknown error occurred');
    expect(getErrorMessage('')).toBe('An unknown error occurred');
  });

  it('returns string errors as-is', () => {
    expect(getErrorMessage('Something went wrong')).toBe('Something went wrong');
  });

  it('extracts message from response.data.error', () => {
    const err = { response: { data: { error: 'Bad stuff' }, status: 400 } };
    expect(getErrorMessage(err)).toBe('Bad stuff');
  });

  it('extracts message from response.data.message', () => {
    const err = { response: { data: { message: 'Not allowed' }, status: 403 } };
    expect(getErrorMessage(err)).toBe('Not allowed');
  });

  it('returns friendly message for 401', () => {
    const err = { response: { data: {}, status: 401, statusText: 'Unauthorized' } };
    expect(getErrorMessage(err)).toBe('Unauthorized. Please log in again.');
  });

  it('returns friendly message for 403', () => {
    const err = { response: { data: {}, status: 403 } };
    expect(getErrorMessage(err)).toBe('Forbidden. You do not have permission.');
  });

  it('returns friendly message for 404', () => {
    const err = { response: { data: {}, status: 404 } };
    expect(getErrorMessage(err)).toBe('Resource not found.');
  });

  it('returns friendly message for 500', () => {
    const err = { response: { data: {}, status: 500 } };
    expect(getErrorMessage(err)).toBe('Server error. Please try again later.');
  });

  it('returns friendly message for 503', () => {
    const err = { response: { data: {}, status: 503 } };
    expect(getErrorMessage(err)).toBe('Service unavailable. Please try again later.');
  });

  it('falls back to statusText', () => {
    const err = { response: { data: {}, status: 418, statusText: "I'm a teapot" } };
    expect(getErrorMessage(err)).toBe("I'm a teapot");
  });

  it('returns network error message for request-only errors', () => {
    const err = { request: {} };
    expect(getErrorMessage(err)).toBe('Network error. Please check your connection.');
  });

  it('returns error.message from standard Error', () => {
    expect(getErrorMessage(new Error('Detailed fail'))).toBe('Detailed fail');
  });

  it('returns fallback for unknown object shape', () => {
    expect(getErrorMessage({ foo: 'bar' })).toBe('An unexpected error occurred');
  });
});

describe('logError', () => {
  let consoleSpy;

  beforeEach(() => {
    consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('logs error to console.error with context', () => {
    logError(new Error('Test'), 'MyComponent');
    expect(consoleSpy).toHaveBeenCalled();
    const loggedArgs = consoleSpy.mock.calls[0];
    expect(loggedArgs[0]).toMatch(/Error in MyComponent/);
  });

  it('calls external logErrorToService if available', () => {
    const mockService = vi.fn();
    window.logErrorToService = mockService;
    logError(new Error('external test'), 'SomeContext');
    expect(mockService).toHaveBeenCalledTimes(1);
    expect(mockService.mock.calls[0][0]).toHaveProperty('context', 'SomeContext');
    delete window.logErrorToService;
  });

  it('handles no external service gracefully', () => {
    delete window.logErrorToService;
    expect(() => logError('simple error', 'ctx')).not.toThrow();
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });
});

describe('handleFetchError', () => {
  it('returns response when ok', async () => {
    const res = { ok: true, status: 200, json: vi.fn() };
    const result = await handleFetchError(res);
    expect(result).toBe(res);
  });

  it('throws with JSON error message when response is not ok', async () => {
    const res = {
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      json: vi.fn().mockResolvedValue({ error: 'Validation failed' }),
    };
    await expect(handleFetchError(res, 'Test call')).rejects.toThrow('Validation failed');
  });

  it('throws with statusText when response body is not JSON', async () => {
    const res = {
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      json: vi.fn().mockRejectedValue(new SyntaxError('Unexpected token')),
    };
    await expect(handleFetchError(res)).rejects.toThrow('Internal Server Error');
  });

  it('sets status on thrown error', async () => {
    const res = {
      ok: false,
      status: 404,
      statusText: 'Not Found',
      json: vi.fn().mockResolvedValue({ message: 'No such item' }),
    };
    try {
      await handleFetchError(res, 'lookup');
    } catch (e) {
      expect(e.status).toBe(404);
      expect(e.message).toBe('No such item');
    }
  });
});

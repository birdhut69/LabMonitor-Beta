/**
 * Tests for frontend utility: errorHandling
 * Validates getErrorMessage extraction from different error types.
 */

import { describe, it, expect } from 'vitest';
import { getErrorMessage } from '../src/utils/errorHandling';

describe('errorHandling — getErrorMessage', () => {
  it('returns default for null/undefined', () => {
    expect(getErrorMessage(null)).toBe('An unknown error occurred');
    expect(getErrorMessage(undefined)).toBe('An unknown error occurred');
  });

  it('returns string errors as-is', () => {
    expect(getErrorMessage('Something broke')).toBe('Something broke');
  });

  it('extracts message from response.data.error string', () => {
    const err = { response: { data: { error: 'Token expired' }, status: 401, statusText: 'Unauthorized' } };
    expect(getErrorMessage(err)).toBe('Token expired');
  });

  it('extracts message from response.data.error.message', () => {
    const err = { response: { data: { error: { message: 'Deep error' } }, status: 500 } };
    expect(getErrorMessage(err)).toBe('Deep error');
  });

  it('extracts message from response.data.message', () => {
    const err = { response: { data: { message: 'Server says no' }, status: 400 } };
    expect(getErrorMessage(err)).toBe('Server says no');
  });

  it('returns friendly message for 401', () => {
    const err = { response: { data: {}, status: 401 } };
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

  it('returns network error message for request-only errors', () => {
    const err = { request: {} };
    expect(getErrorMessage(err)).toBe('Network error. Please check your connection.');
  });

  it('extracts message from Error objects', () => {
    expect(getErrorMessage(new Error('Custom error'))).toBe('Custom error');
  });

  it('falls back for unrecognized error shapes', () => {
    expect(getErrorMessage({ foo: 'bar' })).toBe('An unexpected error occurred');
  });
});

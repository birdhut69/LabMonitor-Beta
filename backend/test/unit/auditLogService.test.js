/**
 * Tests for services/auditLogService.js
 */
jest.mock('../../models/AuditLog', () => ({
  log: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
}));

const AuditLog = require('../../models/AuditLog');
const auditLogService = require('../../services/auditLogService');

describe('auditLogService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('normalizes user actor correctly', async () => {
    await auditLogService.log(
      { _id: 'user123', username: 'admin', role: 'admin', email: 'a@b.com', ip: '1.2.3.4' },
      'login',
      'session',
      { browser: 'Chrome' },
    );

    expect(AuditLog.log).toHaveBeenCalledTimes(1);
    const call = AuditLog.log.mock.calls[0][0];
    expect(call.event).toBe('login');
    expect(call.actor.type).toBe('user');
    expect(call.actor.id).toBe('user123');
    expect(call.actor.username).toBe('admin');
    expect(call.actor.email).toBe('a@b.com');
    expect(call.actor.role).toBe('admin');
    expect(call.actor.ipAddress).toBe('1.2.3.4');
    expect(call.metadata).toEqual({ browser: 'Chrome' });
  });

  it('normalizes device actor correctly', async () => {
    await auditLogService.log(
      { deviceId: 'dev-42', isDevice: true },
      'heartbeat',
      null,
    );

    const call = AuditLog.log.mock.calls[0][0];
    expect(call.actor.type).toBe('device');
    expect(call.actor.deviceId).toBe('dev-42');
  });

  it('normalizes system actor when no role or deviceId', async () => {
    await auditLogService.log(null, 'cleanup', 'screenshots');
    const call = AuditLog.log.mock.calls[0][0];
    expect(call.actor.type).toBe('system');
  });

  it('normalizes string target to { type, id }', async () => {
    await auditLogService.log({ role: 'admin' }, 'delete', 'device-99');
    const call = AuditLog.log.mock.calls[0][0];
    expect(call.target).toEqual({ type: 'resource', id: 'device-99' });
  });

  it('normalizes object target', async () => {
    await auditLogService.log(
      { role: 'admin' },
      'update',
      { type: 'device', id: 'd1', name: 'PC-1', details: 'rename' },
    );
    const call = AuditLog.log.mock.calls[0][0];
    expect(call.target.type).toBe('device');
    expect(call.target.id).toBe('d1');
    expect(call.target.name).toBe('PC-1');
  });

  it('handles null target', async () => {
    await auditLogService.log({ role: 'admin' }, 'action', null);
    const call = AuditLog.log.mock.calls[0][0];
    expect(call.target).toBeUndefined();
  });

  it('handles array roles', async () => {
    await auditLogService.log({ roles: ['admin', 'superadmin'] }, 'multi', null);
    const call = AuditLog.log.mock.calls[0][0];
    expect(call.actor.role).toBe('admin,superadmin');
  });

  it('swallows errors and logs them', async () => {
    AuditLog.log.mockRejectedValueOnce(new Error('DB down'));
    const logger = require('../../utils/logger');
    await auditLogService.log({ role: 'admin' }, 'fail', null);
    expect(logger.error).toHaveBeenCalled();
  });

  it('defaults actionType to "unknown"', async () => {
    await auditLogService.log(null, undefined, null);
    const call = AuditLog.log.mock.calls[0][0];
    expect(call.event).toBe('unknown');
  });
});

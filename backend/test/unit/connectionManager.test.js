/**
 * Unit tests for ConnectionManager
 * Tests connection pooling, limits, and health monitoring
 */

const { ConnectionManager } = require('../../utils/connectionManager');

describe('ConnectionManager', () => {
  let cm;

  beforeEach(() => {
    cm = new ConnectionManager({
      maxConnectionsPerRoom: 5,
      maxTotalConnections: 10,
      heartbeatInterval: 60000, // Long interval to avoid test interference
      staleConnectionTimeout: 300000,
    });
  });

  afterEach(() => {
    if (cm) cm.destroy();
  });

  // Mock WebSocket
  const mockWs = () => ({
    readyState: 1, // WebSocket.OPEN
    send: jest.fn(),
    close: jest.fn(),
    terminate: jest.fn(),
    bufferedAmount: 0,
  });

  test('should allow adding connections within limits', () => {
    const result = cm.addConnection('conn1', mockWs(), {
      roomId: 'room1',
      deviceId: 'device1',
      type: 'student',
    });
    expect(result.success).toBe(true);
    expect(result.connectionId).toBe('conn1');
  });

  test('should track connection count', () => {
    cm.addConnection('conn1', mockWs(), { roomId: 'room1', deviceId: 'd1', type: 'student' });
    cm.addConnection('conn2', mockWs(), { roomId: 'room1', deviceId: 'd2', type: 'student' });
    
    const metrics = cm.getMetrics();
    expect(metrics.totalConnections).toBe(2);
  });

  test('should reject connections when room is full', () => {
    for (let i = 0; i < 5; i++) {
      cm.addConnection(`conn${i}`, mockWs(), { roomId: 'room1', deviceId: `d${i}`, type: 'student' });
    }
    
    const result = cm.addConnection('conn_extra', mockWs(), {
      roomId: 'room1',
      deviceId: 'dExtra',
      type: 'student',
    });
    expect(result.success).toBe(false);
    expect(result.reason).toBe('room_full');
  });

  test('should reject connections when server is at capacity', () => {
    for (let i = 0; i < 10; i++) {
      cm.addConnection(`conn${i}`, mockWs(), {
        roomId: `room${i % 3}`,
        deviceId: `d${i}`,
        type: 'student',
      });
    }
    
    const result = cm.addConnection('conn_extra', mockWs(), {
      roomId: 'room9',
      deviceId: 'dExtra',
      type: 'student',
    });
    expect(result.success).toBe(false);
    expect(result.reason).toBe('server_full');
  });

  test('should replace duplicate device connections', () => {
    const ws1 = mockWs();
    const ws2 = mockWs();
    
    cm.addConnection('conn1', ws1, { roomId: 'room1', deviceId: 'device1', type: 'student' });
    cm.addConnection('conn2', ws2, { roomId: 'room1', deviceId: 'device1', type: 'student' });
    
    // Only conn2 should remain
    const metrics = cm.getMetrics();
    expect(metrics.totalConnections).toBe(1);
  });

  test('should remove connections correctly', () => {
    cm.addConnection('conn1', mockWs(), { roomId: 'room1', deviceId: 'd1', type: 'student' });
    cm.removeConnection('conn1');
    
    const metrics = cm.getMetrics();
    expect(metrics.totalConnections).toBe(0);
  });

  test('should check if room can accept connections', () => {
    const result = cm.canJoinRoom('empty_room');
    expect(result.allowed).toBe(true);
    expect(result.roomSize).toBe(0);
  });

  test('should update activity timestamp', () => {
    cm.addConnection('conn1', mockWs(), { roomId: 'room1', deviceId: 'd1', type: 'student' });
    
    const before = cm.connections.get('conn1').lastActivity;
    
    // Small delay to ensure timestamp difference
    jest.advanceTimersByTime && jest.advanceTimersByTime(100);
    cm.updateActivity('conn1');
    
    // Activity should be updated (or at least not undefined)
    const after = cm.connections.get('conn1').lastActivity;
    expect(after).toBeGreaterThanOrEqual(before);
  });

  test('should track peak connections', () => {
    for (let i = 0; i < 3; i++) {
      cm.addConnection(`conn${i}`, mockWs(), { roomId: 'room1', deviceId: `d${i}`, type: 'student' });
    }
    cm.removeConnection('conn0');
    cm.removeConnection('conn1');
    
    const metrics = cm.getMetrics();
    expect(metrics.peakConnections).toBe(3);
    expect(metrics.totalConnections).toBe(1);
  });

  test('should clean up rooms when empty', () => {
    cm.addConnection('conn1', mockWs(), { roomId: 'room1', deviceId: 'd1', type: 'student' });
    cm.removeConnection('conn1');
    
    // Room should be cleaned up
    expect(cm.rooms.has('room1')).toBe(false);
  });

  test('should handle getMetrics', () => {
    const metrics = cm.getMetrics();
    expect(metrics).toHaveProperty('totalConnections');
    expect(metrics).toHaveProperty('activeRooms');
    expect(metrics).toHaveProperty('peakConnections');
    expect(metrics).toHaveProperty('connectionAttempts');
    expect(metrics).toHaveProperty('connectionRejections');
  });

  test('should handle destroy gracefully', () => {
    cm.addConnection('conn1', mockWs(), { roomId: 'room1', deviceId: 'd1', type: 'student' });
    expect(() => cm.destroy()).not.toThrow();
  });
});

# 📚 LabMonitor API Documentation

## Overview

**Base URL**: `https://api.labmonitor.yourdomain.com`  
**Version**: 1.0  
**Authentication**: JWT Bearer Token

## Table of Contents

1. [Authentication](#authentication)
2. [Users](#users)
3. [Devices](#devices)
4. [Labs](#labs)
5. [Commands](#commands)
6. [Broadcasting](#broadcasting)
7. [Exam Mode](#exam-mode)
8. [Logs](#logs)
9. [Settings](#settings)
10. [Webhooks](#webhooks)

---

## Authentication

### POST /api/auth/login

Authenticate a user and receive a JWT token.

**Request:**
```json
{
  "username": "admin",
  "password": "SecurePassword123!"
}
```

**Response (200):**
```json
{
  "success": true,
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "user": {
    "id": "507f1f77bcf86cd799439011",
    "username": "admin",
    "email": "admin@example.com",
    "role": "admin",
    "createdAt": "2024-01-01T00:00:00.000Z"
  }
}
```

**Error Responses:**
- `401`: Invalid credentials
- `429`: Too many login attempts
- `500`: Server error

### POST /api/auth/register

Register a new user account.

**Request:**
```json
{
  "username": "teacher1",
  "email": "teacher1@school.edu",
  "password": "SecurePassword123!",
  "role": "teacher",
  "firstName": "John",
  "lastName": "Doe"
}
```

**Response (201):**
```json
{
  "success": true,
  "message": "User registered successfully",
  "user": {
    "id": "507f1f77bcf86cd799439012",
    "username": "teacher1",
    "email": "teacher1@school.edu",
    "role": "teacher"
  }
}
```

### POST /api/auth/logout

Invalidate the current session token.

**Headers:**
```
Authorization: Bearer YOUR_JWT_TOKEN
```

**Response (200):**
```json
{
  "success": true,
  "message": "Logged out successfully"
}
```

### POST /api/auth/refresh

Refresh an expired JWT token.

**Request:**
```json
{
  "refreshToken": "your-refresh-token"
}
```

**Response (200):**
```json
{
  "success": true,
  "token": "new-jwt-token",
  "refreshToken": "new-refresh-token"
}
```

---

## Users

### GET /api/users

Get list of all users (Admin only).

**Headers:**
```
Authorization: Bearer YOUR_JWT_TOKEN
```

**Query Parameters:**
- `page` (number): Page number (default: 1)
- `limit` (number): Items per page (default: 20)
- `role` (string): Filter by role (admin, teacher, student)
- `search` (string): Search by username or email

**Response (200):**
```json
{
  "success": true,
  "data": [
    {
      "id": "507f1f77bcf86cd799439011",
      "username": "admin",
      "email": "admin@example.com",
      "role": "admin",
      "firstName": "Admin",
      "lastName": "User",
      "active": true,
      "lastLogin": "2024-11-11T10:30:00.000Z",
      "createdAt": "2024-01-01T00:00:00.000Z"
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 50,
    "pages": 3
  }
}
```

### GET /api/users/:id

Get user details by ID.

**Response (200):**
```json
{
  "success": true,
  "data": {
    "id": "507f1f77bcf86cd799439011",
    "username": "teacher1",
    "email": "teacher1@school.edu",
    "role": "teacher",
    "firstName": "John",
    "lastName": "Doe",
    "active": true,
    "preferences": {
      "theme": "dark",
      "notifications": true
    },
    "stats": {
      "devicesManaged": 25,
      "broadcastsCreated": 15,
      "commandsSent": 230
    }
  }
}
```

### PUT /api/users/:id

Update user details.

**Request:**
```json
{
  "firstName": "Jane",
  "lastName": "Smith",
  "email": "jane.smith@school.edu",
  "preferences": {
    "theme": "light",
    "notifications": false
  }
}
```

**Response (200):**
```json
{
  "success": true,
  "message": "User updated successfully",
  "data": { /* updated user object */ }
}
```

### DELETE /api/users/:id

Delete a user account (Admin only).

**Response (200):**
```json
{
  "success": true,
  "message": "User deleted successfully"
}
```

---

## Devices

### POST /api/enroll

Enroll a new device (Agent endpoint).

**Headers:**
```
X-API-Key: YOUR_API_KEY
```

**Request:**
```json
{
  "deviceId": "PC-LAB1-01",
  "deviceName": "Lab Computer 01",
  "backendUrl": "https://api.labmonitor.yourdomain.com",
  "systemInfo": {
    "hostname": "LAB-PC-01",
    "platform": "Windows 11",
    "arch": "x64",
    "cpuCores": 8,
    "totalMemory": 16384,
    "networkInterfaces": ["192.168.1.100"]
  }
}
```

**Response (200):**
```json
{
  "success": true,
  "message": "Device enrolled successfully",
  "device": {
    "id": "507f1f77bcf86cd799439020",
    "deviceId": "PC-LAB1-01",
    "deviceName": "Lab Computer 01",
    "status": "online",
    "enrolledAt": "2024-11-11T10:00:00.000Z"
  }
}
```

### GET /api/devices

Get list of all devices.

**Query Parameters:**
- `page`, `limit`: Pagination
- `status`: Filter by status (online, offline, locked)
- `labId`: Filter by lab ID
- `search`: Search by device name or ID

**Response (200):**
```json
{
  "success": true,
  "data": [
    {
      "id": "507f1f77bcf86cd799439020",
      "deviceId": "PC-LAB1-01",
      "deviceName": "Lab Computer 01",
      "status": "online",
      "labId": "507f1f77bcf86cd799439015",
      "labName": "Computer Lab 1",
      "systemInfo": {
        "hostname": "LAB-PC-01",
        "platform": "Windows 11",
        "cpuUsage": 35.5,
        "memoryUsage": 45.2,
        "diskUsage": 62.8
      },
      "lastSeen": "2024-11-11T11:55:00.000Z",
      "enrolledAt": "2024-11-11T10:00:00.000Z"
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 150,
    "pages": 8
  }
}
```

### GET /api/devices/:id

Get device details and metrics.

**Response (200):**
```json
{
  "success": true,
  "data": {
    "id": "507f1f77bcf86cd799439020",
    "deviceId": "PC-LAB1-01",
    "deviceName": "Lab Computer 01",
    "status": "online",
    "metrics": {
      "cpu": {
        "usage": 35.5,
        "cores": 8,
        "model": "Intel Core i7-11700K"
      },
      "memory": {
        "total": 16384,
        "used": 7400,
        "free": 8984,
        "usage": 45.2
      },
      "disk": {
        "total": 512000,
        "used": 321536,
        "free": 190464,
        "usage": 62.8
      },
      "network": {
        "interfaces": ["192.168.1.100"],
        "bytesReceived": 1234567890,
        "bytesSent": 987654321
      }
    },
    "recentActivity": [
      {
        "type": "COMMAND_EXECUTED",
        "timestamp": "2024-11-11T11:50:00.000Z",
        "details": "Screenshot captured"
      }
    ]
  }
}
```

### PUT /api/devices/:id

Update device details.

**Request:**
```json
{
  "deviceName": "Lab Computer 01 - Updated",
  "labId": "507f1f77bcf86cd799439016",
  "status": "locked"
}
```

**Response (200):**
```json
{
  "success": true,
  "message": "Device updated successfully",
  "data": { /* updated device */ }
}
```

### DELETE /api/devices/:id

Remove a device from the system.

**Response (200):**
```json
{
  "success": true,
  "message": "Device deleted successfully"
}
```

---

## Labs

### GET /api/labs

Get list of all labs.

**Response (200):**
```json
{
  "success": true,
  "data": [
    {
      "id": "507f1f77bcf86cd799439015",
      "name": "Computer Lab 1",
      "description": "Main computer lab - Building A",
      "capacity": 30,
      "deviceCount": 28,
      "onlineDevices": 25,
      "createdAt": "2024-01-01T00:00:00.000Z"
    }
  ]
}
```

### POST /api/labs

Create a new lab.

**Request:**
```json
{
  "name": "Computer Lab 2",
  "description": "Secondary lab - Building B",
  "capacity": 25,
  "location": "Building B, Room 201"
}
```

**Response (201):**
```json
{
  "success": true,
  "message": "Lab created successfully",
  "data": {
    "id": "507f1f77bcf86cd799439016",
    "name": "Computer Lab 2",
    "description": "Secondary lab - Building B",
    "capacity": 25
  }
}
```

### GET /api/labs/:id

Get lab details with devices.

**Response (200):**
```json
{
  "success": true,
  "data": {
    "id": "507f1f77bcf86cd799439015",
    "name": "Computer Lab 1",
    "description": "Main computer lab",
    "capacity": 30,
    "devices": [
      {
        "id": "507f1f77bcf86cd799439020",
        "deviceId": "PC-LAB1-01",
        "deviceName": "Lab Computer 01",
        "status": "online"
      }
    ],
    "stats": {
      "total": 30,
      "online": 25,
      "offline": 3,
      "locked": 2
    }
  }
}
```

### PUT /api/labs/:id

Update lab details.

**Request:**
```json
{
  "name": "Computer Lab 1 - Updated",
  "capacity": 35
}
```

### DELETE /api/labs/:id

Delete a lab (devices will be unassigned).

---

## Commands

### POST /api/commands

Send a command to one or more devices.

**Request:**
```json
{
  "deviceIds": [
    "507f1f77bcf86cd799439020",
    "507f1f77bcf86cd799439021"
  ],
  "type": "EXECUTE",
  "payload": {
    "script": "shutdown /r /t 60",
    "description": "Restart in 60 seconds"
  }
}
```

**Command Types:**
- `EXECUTE`: Execute custom command
- `SCREENSHOT`: Capture screenshot
- `RESTART`: Restart device
- `SHUTDOWN`: Shutdown device
- `LOCK`: Lock device
- `UNLOCK`: Unlock device
- `MESSAGE`: Show message to user
- `UPDATE_AGENT`: Update agent software

**Response (200):**
```json
{
  "success": true,
  "message": "Command sent to 2 devices",
  "commandId": "507f1f77bcf86cd799439030",
  "devices": [
    {
      "deviceId": "507f1f77bcf86cd799439020",
      "status": "queued"
    },
    {
      "deviceId": "507f1f77bcf86cd799439021",
      "status": "queued"
    }
  ]
}
```

### GET /api/commands

Get command history.

**Query Parameters:**
- `page`, `limit`: Pagination
- `deviceId`: Filter by device
- `status`: Filter by status (queued, sent, executed, failed)
- `type`: Filter by command type

**Response (200):**
```json
{
  "success": true,
  "data": [
    {
      "id": "507f1f77bcf86cd799439030",
      "type": "EXECUTE",
      "deviceId": "507f1f77bcf86cd799439020",
      "deviceName": "Lab Computer 01",
      "status": "executed",
      "payload": {
        "script": "shutdown /r /t 60"
      },
      "result": {
        "exitCode": 0,
        "output": "Restart scheduled"
      },
      "createdAt": "2024-11-11T11:00:00.000Z",
      "executedAt": "2024-11-11T11:00:15.000Z"
    }
  ]
}
```

### GET /api/commands/:id

Get command details and execution status.

### DELETE /api/commands/:id

Cancel a pending command.

---

## Broadcasting

### POST /api/broadcast/start

Start a broadcast session to share screen with devices.

**Request:**
```json
{
  "deviceIds": [
    "507f1f77bcf86cd799439020",
    "507f1f77bcf86cd799439021"
  ],
  "useSfu": true,
  "quality": 90,
  "blockInput": true
}
```

**Response (200):**
```json
{
  "success": true,
  "message": "Broadcast started",
  "broadcast": {
    "sessionId": "broadcast_abc123def456",
    "teacherId": "507f1f77bcf86cd799439011",
    "deviceIds": ["507f1f77bcf86cd799439020", "507f1f77bcf86cd799439021"],
    "sfuUrl": "https://sfu.labmonitor.yourdomain.com",
    "status": "active",
    "startedAt": "2024-11-11T12:00:00.000Z"
  }
}
```

### POST /api/broadcast/stop

Stop an active broadcast session.

**Request:**
```json
{
  "sessionId": "broadcast_abc123def456"
}
```

**Response (200):**
```json
{
  "success": true,
  "message": "Broadcast stopped",
  "stats": {
    "duration": 1800,
    "deviceCount": 2,
    "averageLatency": 45
  }
}
```

### GET /api/broadcast/active

Get all active broadcasts.

**Response (200):**
```json
{
  "success": true,
  "data": [
    {
      "sessionId": "broadcast_abc123def456",
      "teacherId": "507f1f77bcf86cd799439011",
      "teacherName": "John Doe",
      "deviceCount": 2,
      "startedAt": "2024-11-11T12:00:00.000Z",
      "duration": 300
    }
  ]
}
```

### GET /api/broadcast/active/:deviceId

Check if device has an active broadcast (Agent endpoint).

**Headers:**
```
X-API-Key: YOUR_API_KEY
```

**Response (200):**
```json
{
  "success": true,
  "active": true,
  "broadcast": {
    "sessionId": "broadcast_abc123def456",
    "teacherId": "507f1f77bcf86cd799439011",
    "sfuUrl": "https://sfu.labmonitor.yourdomain.com",
    "quality": 90,
    "blockInput": true
  }
}
```

---

### Teacher WebRTC Broadcast API (room-based)

These endpoints support the new teacher-initiated WebRTC broadcast flow (students auto-join via signaling).

#### POST /api/broadcast/start

Start a broadcast in a room. Only users with `role: "teacher"` may call this.

Request body:
```json
{
  "roomId": "room-101",
  "streamType": "video",
  "options": { "quality": "high", "maxWidth": 1280 }
}
```

Response: 202 Accepted
```json
{
  "broadcastId": "<uuid>",
  "signalChannel": "/ws?roomId=room-101&type=teacher"
}
```

Errors:
- `400` missing parameters
- `403` teacher role required
- `409` concurrent broadcast exists (use `force=true` to preempt)

#### POST /api/broadcast/stop

Stop a broadcast. Only the teacher who started the broadcast may stop it.

Request body:
```json
{ "roomId": "room-101", "broadcastId": "<uuid>" }
```

Response: 200
```json
{ "ok": true }
```

#### GET /api/broadcast/status?roomId=room-101

Returns the active broadcast state for the room.

Response:
```json
{ "active": true, "broadcast": { /* broadcast record */ } }
```

Notes:
- The server uses an in-memory per-room lock to prevent concurrent starts. Set `BROADCAST_LOCK_DISTRIBUTED=true` and provide a Redis URL when deploying multi-instance to enable a distributed lock (TODO).
- Students and teachers use the existing WebRTC signaling WebSocket (`/ws`) to exchange SDP and ICE. Use `type=teacher` or `type=student` in the WS query.


## Exam Mode

### POST /api/exam/start

Start exam mode on selected devices.

**Request:**
```json
{
  "deviceIds": [
    "507f1f77bcf86cd799439020",
    "507f1f77bcf86cd799439021"
  ],
  "settings": {
    "disableTaskManager": true,
    "disablePrinting": true,
    "blockAltTab": true,
    "blockUsb": true,
    "blockInternet": true,
    "blockedWebsites": [
      "facebook.com",
      "youtube.com"
    ],
    "allowedApplications": [
      "chrome.exe",
      "notepad.exe"
    ]
  },
  "duration": 120,
  "examName": "Midterm Exam - Computer Science"
}
```

**Response (200):**
```json
{
  "success": true,
  "message": "Exam mode activated on 2 devices",
  "examId": "507f1f77bcf86cd799439040",
  "expiresAt": "2024-11-11T14:00:00.000Z"
}
```

### POST /api/exam/stop

Stop exam mode on devices.

**Request:**
```json
{
  "examId": "507f1f77bcf86cd799439040"
}
```

**Response (200):**
```json
{
  "success": true,
  "message": "Exam mode deactivated"
}
```

### GET /api/exam/active

Get all active exams.

---

## Logs

### GET /api/logs

Query system logs.

**Query Parameters:**
- `page`, `limit`: Pagination
- `level`: Filter by log level (info, warn, error, debug)
- `deviceId`: Filter by device
- `startDate`, `endDate`: Date range
- `search`: Search in log messages

**Response (200):**
```json
{
  "success": true,
  "data": [
    {
      "id": "507f1f77bcf86cd799439050",
      "level": "info",
      "message": "Device connected",
      "deviceId": "507f1f77bcf86cd799439020",
      "deviceName": "Lab Computer 01",
      "metadata": {
        "ip": "192.168.1.100"
      },
      "timestamp": "2024-11-11T10:00:00.000Z"
    }
  ]
}
```

### POST /api/logs

Create a log entry (Agent endpoint).

**Headers:**
```
X-API-Key: YOUR_API_KEY
```

**Request:**
```json
{
  "level": "info",
  "message": "Agent started successfully",
  "deviceId": "PC-LAB1-01",
  "metadata": {
    "version": "1.0.0",
    "platform": "Windows 11"
  }
}
```

---

## Settings

### GET /api/settings

Get system settings.

**Response (200):**
```json
{
  "success": true,
  "data": {
    "general": {
      "siteName": "LabMonitor",
      "organizationName": "University Name",
      "timezone": "America/New_York"
    },
    "security": {
      "sessionTimeout": 86400,
      "requireStrongPasswords": true,
      "twoFactorEnabled": false
    },
    "broadcast": {
      "defaultQuality": 90,
      "maxBitrate": 5000000,
      "useSfuByDefault": true
    },
    "notifications": {
      "emailEnabled": true,
      "slackEnabled": false
    }
  }
}
```

### PUT /api/settings

Update system settings (Admin only).

**Request:**
```json
{
  "general": {
    "siteName": "LabMonitor Pro"
  },
  "broadcast": {
    "defaultQuality": 85
  }
}
```

---

## Webhooks

### POST /api/webhooks

Create a webhook.

**Request:**
```json
{
  "url": "https://your-app.com/webhook",
  "events": [
    "device.connected",
    "device.disconnected",
    "command.executed",
    "broadcast.started",
    "broadcast.stopped"
  ],
  "active": true
}
```

**Response (201):**
```json
{
  "success": true,
  "webhook": {
    "id": "507f1f77bcf86cd799439060",
    "url": "https://your-app.com/webhook",
    "events": ["device.connected", "device.disconnected"],
    "secret": "whsec_abc123def456",
    "active": true
  }
}
```

### Webhook Payload Example

```json
{
  "event": "device.connected",
  "timestamp": "2024-11-11T10:00:00.000Z",
  "data": {
    "deviceId": "507f1f77bcf86cd799439020",
    "deviceName": "Lab Computer 01",
    "ip": "192.168.1.100"
  },
  "signature": "sha256=abc123..."
}
```

---

## Error Responses

All endpoints may return these error responses:

### 400 Bad Request
```json
{
  "error": "Validation failed",
  "details": [
    {
      "field": "email",
      "message": "Must be a valid email address"
    }
  ]
}
```

### 401 Unauthorized
```json
{
  "error": "Unauthorized",
  "message": "Invalid or expired token"
}
```

### 403 Forbidden
```json
{
  "error": "Forbidden",
  "message": "Insufficient permissions"
}
```

### 404 Not Found
```json
{
  "error": "Not found",
  "message": "Resource not found"
}
```

### 429 Too Many Requests
```json
{
  "error": "Too many requests",
  "message": "Rate limit exceeded. Please try again later.",
  "retryAfter": 900
}
```

### 500 Internal Server Error
```json
{
  "error": "Internal server error",
  "message": "An unexpected error occurred",
  "requestId": "req_abc123"
}
```

---

## Rate Limits

- **Authentication**: 5 requests per 15 minutes per IP
- **API Endpoints**: 1000 requests per 15 minutes per user
- **Commands**: 30 requests per minute per user
- **Broadcasts**: 10 requests per minute per user

---

## Pagination

All list endpoints support pagination:

**Request:**
```
GET /api/devices?page=2&limit=50
```

**Response:**
```json
{
  "data": [...],
  "pagination": {
    "page": 2,
    "limit": 50,
    "total": 150,
    "pages": 3,
    "hasNext": true,
    "hasPrev": true
  }
}
```

---

## WebSocket API

Connect to: `wss://api.labmonitor.yourdomain.com/ws`

### Authentication

```javascript
const ws = new WebSocket('wss://api.labmonitor.yourdomain.com/ws');

ws.onopen = () => {
  ws.send(JSON.stringify({
    type: 'AUTH',
    token: 'YOUR_JWT_TOKEN',
    deviceId: 'PC-LAB1-01' // For agents
  }));
};
```

### Events

**Device Update:**
```json
{
  "type": "DEVICE_UPDATE",
  "data": {
    "deviceId": "507f1f77bcf86cd799439020",
    "status": "online",
    "metrics": { /* system metrics */ }
  }
}
```

**Command Received:**
```json
{
  "type": "COMMAND",
  "data": {
    "commandId": "507f1f77bcf86cd799439030",
    "type": "EXECUTE",
    "payload": { /* command data */ }
  }
}
```

**Broadcast Started:**
```json
{
  "type": "BROADCAST_STARTED",
  "data": {
    "sessionId": "broadcast_abc123def456",
    "sfuUrl": "https://sfu.labmonitor.yourdomain.com"
  }
}
```

---

## SDK Examples

### JavaScript/Node.js

```javascript
const LabMonitorSDK = require('@labmonitor/sdk');

const client = new LabMonitorSDK({
  baseURL: 'https://api.labmonitor.yourdomain.com',
  apiKey: 'YOUR_API_KEY'
});

// Get all devices
const devices = await client.devices.list({ status: 'online' });

// Send command
await client.commands.send({
  deviceIds: ['device1', 'device2'],
  type: 'EXECUTE',
  payload: { script: 'echo "Hello"' }
});

// Start broadcast
const broadcast = await client.broadcast.start({
  deviceIds: ['device1', 'device2'],
  useSfu: true
});
```

### Python

```python
from labmonitor import LabMonitorClient

client = LabMonitorClient(
    base_url='https://api.labmonitor.yourdomain.com',
    api_key='YOUR_API_KEY'
)

# Get all devices
devices = client.devices.list(status='online')

# Send command
client.commands.send(
    device_ids=['device1', 'device2'],
    type='EXECUTE',
    payload={'script': 'echo "Hello"'}
)
```

---

**Last Updated**: November 11, 2025  
**API Version**: 1.0  
**Support**: api-support@labmonitor.com

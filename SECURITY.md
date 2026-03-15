# LabMonitor Security Documentation

This document outlines the security architecture, threat model, and secure configuration guidelines for LabMonitor deployments.

## Table of Contents

- [Security Architecture](#security-architecture)
- [Authentication & Authorization](#authentication--authorization)
- [Secret Management](#secret-management)
- [Network Security](#network-security)
- [Data Protection](#data-protection)
- [Agent Security](#agent-security)
- [Known Limitations](#known-limitations)
- [Security Checklist](#security-checklist)

---

## Security Architecture

LabMonitor uses a defense-in-depth approach with multiple security layers:

```
┌─────────────────────────────────────────────────────────────────┐
│                        Internet/LAN                             │
├─────────────────────────────────────────────────────────────────┤
│  ┌─────────────┐    ┌─────────────┐    ┌─────────────────────┐  │
│  │   Nginx     │    │   Rate      │    │   Helmet.js         │  │
│  │   (TLS)     │───▶│   Limiter   │───▶│   Security Headers  │  │
│  └─────────────┘    └─────────────┘    └─────────────────────┘  │
│                              │                                   │
│                              ▼                                   │
│  ┌─────────────────────────────────────────────────────────────┐│
│  │                    Express Backend                          ││
│  │  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐ ││
│  │  │ JWT Auth    │  │ RBAC       │  │ Input Validation    │ ││
│  │  │ + Refresh   │  │ Middleware │  │ express-validator   │ ││
│  │  └─────────────┘  └─────────────┘  └─────────────────────┘ ││
│  └─────────────────────────────────────────────────────────────┘│
│                              │                                   │
│              ┌───────────────┼───────────────┐                   │
│              ▼               ▼               ▼                   │
│     ┌─────────────┐  ┌─────────────┐  ┌─────────────┐           │
│     │  MongoDB    │  │   Redis     │  │   Agent     │           │
│     │  (Auth)     │  │   (Pub/Sub) │  │   WebSocket │           │
│     └─────────────┘  └─────────────┘  └─────────────┘           │
└─────────────────────────────────────────────────────────────────┘
```

---

## Authentication & Authorization

### JWT Token Flow

- **Access Tokens**: Short-lived (15 minutes default), stored in memory
- **Refresh Tokens**: Long-lived (7 days), stored in database with rotation
- **Token Rotation**: Each refresh issues new tokens and invalidates the old refresh token

### Password Policy

Minimum requirements:
- 12 characters minimum
- At least one special character
- bcrypt hashing with 12 rounds (configurable via `BCRYPT_ROUNDS`)

### Multi-Factor Authentication (MFA)

- TOTP-based (Google Authenticator compatible)
- Recovery codes generated at enrollment
- Enforced per-user, can be mandated by admin policy

### Role-Based Access Control (RBAC)

| Role | Capabilities |
|------|-------------|
| `superadmin` | Full system access, user management, audit logs |
| `admin` | Device management, broadcasts, session control |
| `assistant` | View-only device status, limited command execution |

### WebSocket Authentication

Agent connections use token-based authentication:
1. Agent obtains token via REST API (`POST /api/agents/authenticate`)
2. Token passed in WebSocket handshake header or query param
3. Server validates token on upgrade with `validateWsToken()`

---

## Secret Management

### Required Secrets (Production)

| Variable | Purpose | Requirements |
|----------|---------|--------------|
| `JWT_SECRET` | Token signing | Min 32 characters, cryptographically random |
| `JWT_REFRESH_SECRET` | Refresh token signing | Min 32 characters, different from JWT_SECRET |
| `AGENT_KEY` | Agent authentication | Shared secret for agent auth |
| `MONGODB_URI` | Database connection | Include auth credentials |

### Secret Generation

```bash
# Generate a secure JWT secret
node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
```

### Environment Files

- **Never commit `.env` files** to version control
- Use `.env.example` as a template (included in repo)
- Production: Use platform-specific secret managers (AWS Secrets Manager, HashiCorp Vault, etc.)
- Development: Generate fresh secrets for each developer

### Secrets in Code

The codebase has been audited to ensure:
- No hardcoded secrets in source files
- Environment variables used for all sensitive configuration
- Test files use isolated mock values

---

## Network Security

### TLS Configuration

**Production Requirements:**
- TLS 1.2+ for all external connections
- Valid certificates (Let's Encrypt recommended)
- HSTS enabled via Helmet.js

**Agent TLS:**
- `allowInsecureTLS` defaults to `false` (secure by default)
- Only enable for development with self-signed certificates
- Never enable in production environments

### WebSocket Security

- All WebSocket connections require authentication
- Connection limits enforced:
  - 5 connections per device
  - 500 total connections per server instance
- Heartbeat ping/pong (30s) to detect stale connections

### Rate Limiting

Default limits (configurable):
- REST API: 200 requests/minute per IP
- Login: 5 attempts/15 minutes per IP
- WebSocket: 100 commands/minute per device

### Security Headers

Applied via Helmet.js:
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Content-Security-Policy` (strict mode)
- `Strict-Transport-Security` (when HTTPS enabled)

---

## Data Protection

### Input Validation

- All user input validated via `express-validator`
- MongoDB injection protection via `express-mongo-sanitize`
- HTTP parameter pollution protection via `hpp`
- File uploads restricted to safe extensions (no .exe, .bat, .cmd, .ps1, etc.)

### Data at Rest

- Passwords: bcrypt hashed (12 rounds)
- Screenshots: Auto-deleted after retention period (default: 24 hours)
- Sensitive fields stripped from API responses via model transforms

### User Model Security

The User model automatically strips sensitive fields:
```javascript
// passwordHash and __v never exposed in API responses
userSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.passwordHash;
    delete ret.__v;
    return ret;
  }
});
```

---

## Agent Security

### Secure Defaults

- **TLS Validation**: Enabled by default (`allowInsecureTLS: false`)
- **Certificate Pinning**: Supported via electron-builder configuration
- **Auto-Update Signing**: All updates cryptographically signed

### File Distribution Guardrails

- Blocked extensions: `.exe`, `.bat`, `.cmd`, `.ps1`, `.sh`, `.msi`, `.dll`, `.vbs`, `.js`, `.jar`, `.scr`, `.pif`, `.com`
- Downloaded files require explicit user action to execute
- Server-pushed file execution is disabled by default

### Command Signing

Commands from the server can be signed to prevent MITM attacks:
```javascript
// Server signs commands with shared secret
const signature = signCommand(command, AGENT_KEY);

// Agent verifies before execution
if (!verifySignatureForPayload(command, signature, AGENT_KEY)) {
  rejectCommand();
}
```

### Content Security Policy (CSP)

The agent's renderer process has a restrictive CSP:
- No external script execution
- `connect-src` limited to configured backend URLs

---

## Known Limitations

### Documented Security Considerations

1. **WebSocket Token in URL**: Agent connections pass tokens in query string for compatibility. Mitigated by short token lifetime and TLS encryption.

2. **DevDependency Vulnerabilities**: `webpack-obfuscator` has transitive vulnerabilities in `serialize-javascript`. These are development-only and do not affect production deployments.

3. **Broadcast Network Exposure**: Teacher broadcasts traverse the network. Use VPN or isolated LAB network for sensitive content.

4. **Screenshot Data**: Captured screenshots are temporarily stored. Enable encryption at rest for MongoDB in high-security environments.

---

## Security Checklist

### Pre-Deployment

- [ ] Generate unique JWT_SECRET and JWT_REFRESH_SECRET (64+ chars)
- [ ] Configure MONGODB_URI with authentication
- [ ] Enable TLS termination (Nginx or load balancer)
- [ ] Set `NODE_ENV=production`
- [ ] Review and set appropriate rate limits
- [ ] Configure screenshot retention policy

### Production Hardening

- [ ] Disable debug endpoints (`/api/health/metrics` requires admin auth)
- [ ] Enable HSTS in Nginx configuration
- [ ] Set up log rotation and monitoring
- [ ] Configure firewall rules for MongoDB/Redis ports
- [ ] Implement network segmentation for lab devices
- [ ] Enable MFA for admin accounts

### Agent Deployment

- [ ] Verify `allowInsecureTLS=false` in production
- [ ] Configure proper backend URLs (HTTPS)
- [ ] Test auto-update signing verification
- [ ] Document recovery procedures for lost agents

### Ongoing Operations

- [ ] Monitor `npm audit` in CI pipeline
- [ ] Review and rotate secrets quarterly
- [ ] Audit user access rights monthly
- [ ] Keep dependencies updated
- [ ] Review access logs for anomalies

---

## Reporting Security Issues

If you discover a security vulnerability, please report it responsibly:

1. **Do not** open a public GitHub issue
2. Email: lockstep.lab@gmail.com
3. Include: Description, reproduction steps, potential impact
4. We aim to respond within 48 hours

---

## Version History

| Date | Version | Changes |
|------|---------|---------|
| 2025-02-28 | 1.0.0 | Initial security documentation |

# LabMonitor Production Ready Checklist

A comprehensive checklist for deploying LabMonitor to production environments.

---

## Pre-Flight Checks

### Environment Configuration

- [ ] **Node.js Version**: 18.x LTS or newer installed
- [ ] **MongoDB**: 6.0+ running with authentication enabled
- [ ] **Redis**: (Optional) 7.0+ for multi-instance deployments
- [ ] **Nginx/Load Balancer**: Configured for TLS termination

### Secret Generation

```bash
# Generate all required secrets
export JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(64).toString('hex'))")
export JWT_REFRESH_SECRET=$(node -e "console.log(require('crypto').randomBytes(64).toString('hex'))")
export AGENT_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
```

- [ ] JWT_SECRET generated (min 32 chars)
- [ ] JWT_REFRESH_SECRET generated (different from JWT_SECRET)
- [ ] AGENT_KEY generated for agent authentication
- [ ] Secrets stored in secure vault (not `.env` files on server)

### Environment Variables

Copy from `.env.example` and configure:

```bash
# Required
NODE_ENV=production
MONGODB_URI=mongodb://user:pass@host:27017/labmonitor?authSource=admin
JWT_SECRET=<generated>
JWT_REFRESH_SECRET=<generated>
AGENT_KEY=<generated>

# Recommended
PORT=4000
BCRYPT_ROUNDS=12
SCREENSHOT_RETENTION_MS=86400000  # 24 hours
MAX_CONNECTIONS_PER_DEVICE=5
MAX_TOTAL_CONNECTIONS=500

# Optional (for scaling)
REDIS_URL=redis://host:6379
PM2_INSTANCES=max
BROADCAST_LOCK_DISTRIBUTED=true
```

- [ ] All required variables set
- [ ] No hardcoded development values remain
- [ ] Database credentials use dedicated production user

---

## Backend Deployment

### Build Verification

```bash
cd backend
npm ci --production
npm run test  # Verify tests pass
npm audit --omit=dev  # Verify 0 high/critical vulnerabilities
```

- [ ] `npm ci --production` succeeds
- [ ] All tests pass (32+ suites, 280+ tests)
- [ ] `npm audit --omit=dev` shows 0 high/critical vulnerabilities

### Database Setup

```bash
# Run migrations
npm run migrate:up

# Seed default admin (change password immediately!)
npm run seed
```

- [ ] Migrations applied successfully (`npm run migrate:status`)
- [ ] Default admin user created
- [ ] Default admin password changed in production
- [ ] Database indexes verified

### Process Manager

```bash
# Start with PM2 in cluster mode
npm run pm2:start

# Verify processes
pm2 list
pm2 logs
```

- [ ] PM2 installed globally (`npm install -g pm2`)
- [ ] `ecosystem.config.js` reviewed and adjusted
- [ ] Cluster mode enabled for multi-core utilization
- [ ] PM2 startup configured (`pm2 startup`)
- [ ] PM2 save executed (`pm2 save`)

### Health Checks

```bash
# Test endpoints
curl http://localhost:4000/api/health/live
curl http://localhost:4000/api/health/ready
```

- [ ] `/api/health/live` returns 200
- [ ] `/api/health/ready` returns 200 with `"databaseConnected": true`
- [ ] `/api/health/metrics` requires admin authentication

---

## Frontend Deployment

### Build

```bash
cd frontend
npm ci
npm run lint  # 0 errors allowed, <100 warnings
npm run test  # 124+ tests passing
npm run build
```

- [ ] `npm run lint` passes with 0 errors
- [ ] All tests pass
- [ ] `npm run build` succeeds
- [ ] `dist/` folder generated

### Static File Serving

Option A: Nginx serves static files directly
```nginx
location / {
    root /path/to/frontend/dist;
    try_files $uri $uri/ /index.html;
}
```

Option B: Backend serves frontend
```bash
# Backend can serve frontend in production
SERVE_FRONTEND=true
FRONTEND_PATH=/path/to/frontend/dist
```

- [ ] Static files served with correct MIME types
- [ ] SPA routing works (fallback to index.html)
- [ ] Assets cached with appropriate headers

---

## Agent Deployment

### Build

```bash
cd labmonitor-agent-app
npm ci
npm test  # 77+ tests passing
npm run build  # or platform-specific
```

- [ ] All tests pass
- [ ] `npm audit --omit=dev` shows 0 high/critical vulnerabilities
- [ ] Signed build generated for target platform

### Configuration

```bash
# Configure agent
npm run configure
```

Agent configuration file (settings stored in electron-store):
- [ ] Backend URL set to production HTTPS endpoint
- [ ] TLS validation enabled (`allowInsecureTLS: false`)
- [ ] Agent key matches server AGENT_KEY
- [ ] Auto-update URL configured (if using)

### Distribution

- [ ] Installer tested on target OS
- [ ] Silent installation works for mass deployment
- [ ] Service installation verified (starts on boot)
- [ ] Uninstaller tested

---

## Nginx Configuration

### TLS Setup

```nginx
server {
    listen 443 ssl http2;
    server_name labmonitor.example.com;

    ssl_certificate /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256;
    ssl_prefer_server_ciphers off;

    # HSTS
    add_header Strict-Transport-Security "max-age=63072000" always;

    # API proxy
    location /api {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # WebSocket proxy
    location /ws {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 86400s;
    }

    # Frontend
    location / {
        root /path/to/frontend/dist;
        try_files $uri $uri/ /index.html;
    }
}

server {
    listen 80;
    server_name labmonitor.example.com;
    return 301 https://$host$request_uri;
}
```

- [ ] TLS 1.2+ only
- [ ] Valid certificate (not self-signed)
- [ ] HTTP redirects to HTTPS
- [ ] HSTS header enabled
- [ ] WebSocket upgrade configured
- [ ] Timeout increased for WebSocket connections

---

## Monitoring & Observability

### Logging

- [ ] Log rotation configured (logrotate or PM2)
- [ ] Log level set appropriately (`LOG_LEVEL=info` or `warn`)
- [ ] Sensitive data not logged (passwords, tokens)

### Health Monitoring

- [ ] External health check configured (uptime monitor)
- [ ] Database connectivity monitored
- [ ] Redis connectivity monitored (if used)
- [ ] Disk space monitoring for screenshots

### Error Tracking (Optional)

```bash
# Sentry integration
SENTRY_DSN=https://key@sentry.io/project
```

- [ ] Sentry DSN configured (if using)
- [ ] Source maps uploaded for stack traces
- [ ] Alert thresholds configured

---

## Security Hardening

### Network

- [ ] MongoDB port (27017) not exposed to internet
- [ ] Redis port (6379) not exposed to internet
- [ ] Only ports 80/443 exposed publicly
- [ ] Firewall configured

### Application

- [ ] Rate limiting enabled
- [ ] CORS configured for production domain only
- [ ] Admin MFA enabled for all admin accounts
- [ ] Default admin password changed

### Agent

- [ ] TLS validation enforced
- [ ] Agent key rotated if compromised
- [ ] Auto-update signing verified

---

## Backup & Recovery

### Database Backups

```bash
# MongoDB backup
mongodump --uri="$MONGODB_URI" --out=/backups/$(date +%Y%m%d)

# Restore
mongorestore --uri="$MONGODB_URI" /backups/20250228
```

- [ ] Automated backup schedule configured
- [ ] Backup retention policy defined (30 days recommended)
- [ ] Backup restoration tested
- [ ] Off-site backup storage configured

### Configuration Backups

- [ ] `.env` files backed up securely
- [ ] Nginx configuration backed up
- [ ] PM2 ecosystem config backed up

---

## Go-Live Checklist

### Final Verification

- [ ] All checklist items above completed
- [ ] Smoke test: login, view devices, send command
- [ ] Load test: verify 100+ device capacity
- [ ] Security scan passed (OWASP ZAP or similar)

### Documentation

- [ ] Deployment runbook documented
- [ ] Contact information updated
- [ ] Incident response plan in place

### Rollback Plan

- [ ] Previous version preserved
- [ ] Database rollback procedure documented
- [ ] Quick rollback command ready:
  ```bash
  pm2 deploy production revert
  ```

---

## Post-Deployment

### First 24 Hours

- [ ] Monitor error rates
- [ ] Check resource utilization (CPU, memory)
- [ ] Verify all agents reconnected
- [ ] Test critical workflows

### First Week

- [ ] Review access logs for anomalies
- [ ] Verify backup jobs executed successfully
- [ ] Collect user feedback
- [ ] Performance baseline established

---

## Maintenance Schedule

| Task | Frequency |
|------|-----------|
| Security updates review | Weekly |
| Dependency updates | Monthly |
| Secret rotation | Quarterly |
| Full backup restoration test | Quarterly |
| Security audit | Annually |

---

## Quick Reference

### Common Commands

```bash
# Backend
cd backend
npm run pm2:start        # Start production
npm run pm2:reload       # Zero-downtime restart
npm run pm2:stop         # Stop
npm run pm2:logs         # View logs

# Database
npm run migrate:up       # Apply migrations
npm run migrate:status   # Check migration state

# Health
curl localhost:4000/api/health/ready
```

### Emergency Contacts

| Role | Contact |
|------|---------|
| System Admin | [Update with actual contact] |
| Database Admin | [Update with actual contact] |
| Security Team | [Update with actual contact] |

---

*Last Updated: 2025-02-28*

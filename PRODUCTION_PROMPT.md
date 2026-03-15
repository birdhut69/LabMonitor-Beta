# Icywall LockStep (LabMonitor) — Complete Production Prompt for Claude Opus 4.6

## Project Context

**Icywall LockStep** is a cross-platform lab management system for monitoring and controlling 100+ devices in educational/enterprise labs. Repo: `https://github.com/birdhut69/LabMonitor-Beta` (branch: `main`).

**Architecture:**
- **Backend** (`backend/`): Node.js/Express API + WebSocket + Mediasoup SFU (port 4000, SFU port 4002)
- **Frontend** (`frontend/`): React 19 + Vite + Material-UI dashboard (port 5173)
- **Admin App** (`admin-master-app/`): Electron 35.2.1 desktop app — orchestrates backend, MongoDB, SFU
- **Agent App** (`labmonitor-agent-app/`): Electron 35.2.1 agent running on student/lab machines

**Current State:** 90-95% production-ready. A comprehensive audit identified 12 critical fixes — all 12 have been implemented and verified. This prompt covers the **5 remaining gaps** to reach 100%.

---

## What's Already Working (DO NOT MODIFY)

These are verified working — do not touch them:
- ✅ REST API (43 routes), WebSocket gateway, JWT auth + refresh tokens, MFA (TOTP)
- ✅ MongoDB with 80+ compound indexes, TTL auto-cleanup, migrations (migrate-mongo)
- ✅ Redis pub/sub for multi-instance scaling, graceful fallback when unavailable
- ✅ Mediasoup SFU for WebRTC broadcasts with /health endpoint
- ✅ UDP LAN auto-discovery (backend beacon + agent listener on port 41234)
- ✅ ASAR tamper protection (SHA256 at build → verified at runtime)
- ✅ Auto-update with SHA256 verification (agent app)
- ✅ scrypt password hashing with random salts
- ✅ Crash log scrubbing (JWT/password/MongoDB URI redaction)
- ✅ Health endpoint with live Mongo/Redis/SFU/system checks
- ✅ Electron 35.2.1 pinned (both apps), npmRebuild: true
- ✅ Accessibility (aria-labels on all interactive elements)
- ✅ Admin auto-update IPC wired (autoUpdater + preload allowlist)
- ✅ Settings page with health/config warnings
- ✅ Rate limiting (Redis-backed, per-device), CORS whitelist, input validation
- ✅ Error boundaries (React), CI/CD (8 GitHub workflows), Docker (4 compose configs)
- ✅ Nginx SSL/TLS (TLS 1.2+), backup scripts (mongodump + verify + retention)
- ✅ PM2 cluster mode, Winston structured logging, Sentry optional integration
- ✅ Screen viewing via WebSocket (with HTTP polling fallback for legacy agents)
- ✅ 50+ backend tests, 17 frontend tests

---

## FIX 1 — Admin App Auto-Update Publish Config (CRITICAL)

**Problem:** `admin-master-app/package.json` build section has no `publish` key. electron-updater can't check for updates — `autoUpdater.checkForUpdates()` in main.js has no target.

**File:** `admin-master-app/package.json`

The `build` object currently ends with:
```json
"portable": {
  "artifactName": "Icywall-LockStep-Portable-${version}.exe"
}
```

**Fix:** Add `publish` key after `portable` (still inside the `build` object):

```json
"portable": {
  "artifactName": "Icywall-LockStep-Portable-${version}.exe"
},
"publish": {
  "provider": "github",
  "owner": "birdhut69",
  "repo": "LabMonitor-Beta",
  "private": false
}
```

**Reference:** The agent app (`labmonitor-agent-app/package.json` line 264) already has this pattern working.

---

## FIX 2 — Email Retry Queue (IMPORTANT)

**Problem:** `backend/services/emailService.js` (526 lines) has a `send()` method that fires-and-forgets. If SMTP fails, the email is lost. No retry, no queue.

**Current code** (emailService.js `send()` method):
```javascript
async send({ to, subject, html, text }) {
  // ... validation ...
  try {
    await this.transporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    logger.error({ error, to, subject }, 'Failed to send email');
    return { success: false, error: error.message };
  }
}
```

**Fix:** Integrate with the existing Bull queue service (`backend/services/queueService.js`) to add email retry:

1. In `backend/services/emailService.js`, add a `sendWithRetry()` method that uses Bull:

```javascript
const { getQueue } = require('./queueService');

// Add this method to the EmailService class:
async sendWithRetry({ to, subject, html, text, maxRetries = 3 }) {
  // If Redis/Bull is available, queue the email for reliable delivery
  try {
    const emailQueue = getQueue('email-delivery');
    await emailQueue.add(
      { to, subject, html, text },
      {
        attempts: maxRetries,
        backoff: { type: 'exponential', delay: 30000 }, // 30s, 60s, 120s
        removeOnComplete: 100,
        removeOnFail: 500,
      }
    );
    logger.info({ to, subject }, 'Email queued for delivery');
    return { success: true, queued: true };
  } catch (queueError) {
    // Bull/Redis not available — fall back to direct send
    logger.warn('Email queue unavailable, sending directly');
    return this.send({ to, subject, html, text });
  }
}
```

2. Add the queue processor (add this to the **bottom** of `emailService.js`, before `module.exports`):

```javascript
// Process queued emails (runs when Redis is available)
function initEmailQueueProcessor() {
  try {
    const emailQueue = getQueue('email-delivery');
    emailQueue.process(async (job) => {
      const { to, subject, html, text } = job.data;
      const result = await emailService.send({ to, subject, html, text });
      if (!result.success) throw new Error(result.error || 'Email send failed');
      return result;
    });
    emailQueue.on('failed', (job, err) => {
      logger.error({ jobId: job.id, to: job.data.to, error: err.message, attempt: job.attemptsMade }, 'Email delivery failed');
    });
    logger.info('Email queue processor initialized');
  } catch (e) {
    logger.warn('Email queue processor not started (Redis unavailable)');
  }
}
```

3. Call `initEmailQueueProcessor()` in the `initialize()` method after transporter is set up.

4. Update callers: In routes/controllers that send emails (search for `.send({` in emailService usage), replace `emailService.send()` with `emailService.sendWithRetry()` for non-critical emails (notifications, reports). Keep direct `send()` for password resets and MFA codes where immediate delivery matters.

---

## FIX 3 — Web Terminal Frontend Wiring (IMPORTANT)

**Problem:** The backend has a full terminal route (`backend/routes/terminal.js`) with WebSocket PTY sessions, and the agent has a PTY handler (`labmonitor-agent-app/src/modules/ptyTerminalHandler.js`). The frontend has a `WebTerminal.jsx` component in `frontend/src/components/enterprise/`. But the terminal feature needs to be properly wired into the main navigation.

**Check these files and ensure:**

1. **`frontend/src/components/enterprise/WebTerminal.jsx`** — Verify it:
   - Connects to the correct WebSocket URL for terminal sessions
   - Handles authentication (sends JWT token)
   - Has proper error handling for connection failures
   - Resizes terminal on window resize (FitAddon)

2. **`frontend/src/pages/DashboardShell.jsx`** — Verify the terminal is accessible:
   - There should be a menu item or button to open the Web Terminal for a selected device
   - If missing, add a terminal icon button in the device action bar that opens WebTerminal in a modal or drawer
   
3. **`backend/routes/terminal.js`** — Verify it's registered in `backend/index.js`:
   - Search for `terminal` in index.js route registration
   - If not registered, add: `app.use('/api/terminal', authenticate, require('./routes/terminal'));`

4. **`backend/index.js`** — Verify the terminal WebSocket upgrade is handled in `wsUpgradeRouter.js` or directly

**Do not rebuild the terminal from scratch.** Just ensure the existing pieces are connected end-to-end.

---

## FIX 4 — Sentry Config Centralization (MINOR)

**Problem:** Sentry is integrated in `backend/index.js` directly via `process.env.SENTRY_DSN`, but it's not in the centralized config (`backend/config/index.js`). This is inconsistent with the project pattern where all env vars go through config.

**File:** `backend/config/index.js`

**Fix:** Add SENTRY_DSN to the config module. Search for where other optional env vars are defined and add:

```javascript
sentry: {
  dsn: process.env.SENTRY_DSN || null,
},
```

Then in `backend/index.js`, replace `process.env.SENTRY_DSN` with `config.sentry.dsn` (import config if not already imported at that point).

---

## FIX 5 — Code Signing Documentation & CI Enforcement (MINOR)

**Problem:** Neither app enforces code signing in production builds. The agent app has `verifyUpdateCodeSignature: false` with a TODO comment. CI workflows reference `CSC_LINK` but don't require it.

**This is NOT a code fix** — it's a documentation + CI update:

1. **Create `docs/CODE_SIGNING.md`** with instructions for:
   - Obtaining a Windows Authenticode certificate (DigiCert, Sectigo, etc.)
   - Obtaining an Apple Developer ID certificate for macOS
   - Setting `CSC_LINK` and `CSC_KEY_PASSWORD` as GitHub Secrets
   - Setting `APPLE_ID`, `APPLE_ID_PASSWORD`, `APPLE_TEAM_ID` for notarization
   - How to enable: set `verifyUpdateCodeSignature: true` in both package.json files

2. **Update `.github/workflows/ci.yml`** — add a comment block at the top:
```yaml
# CODE SIGNING: To enable signed builds, set these repository secrets:
#   CSC_LINK: Base64-encoded .p12 certificate
#   CSC_KEY_PASSWORD: Certificate password
#   APPLE_ID: Apple Developer account email (macOS notarization)
#   APPLE_ID_PASSWORD: App-specific password
#   APPLE_TEAM_ID: Apple Developer Team ID
```

---

## Verification Checklist

After implementing all fixes, verify:

1. **Admin publish config:**
   ```bash
   cd admin-master-app && npx electron-builder --dir 2>&1 | grep -i "publish\|error"
   ```

2. **Email queue:**
   ```bash
   cd backend && grep -n "sendWithRetry\|email-delivery" services/emailService.js
   ```

3. **Terminal wiring:**
   ```bash
   cd backend && grep -n "terminal" index.js
   cd frontend && grep -rn "WebTerminal\|terminal" src/pages/ src/App.jsx --include="*.jsx"
   ```

4. **Sentry config:**
   ```bash
   cd backend && grep -n "sentry\|SENTRY" config/index.js
   ```

5. **Run tests:**
   ```bash
   cd backend && npm test
   cd frontend && npm run build
   ```

---

## Summary

| Fix | Severity | Files | Effort |
|-----|----------|-------|--------|
| 1. Admin publish config | CRITICAL | 1 file, 6 lines | 2 min |
| 2. Email retry queue | IMPORTANT | 1 file, ~40 lines | 15 min |
| 3. Terminal frontend wiring | IMPORTANT | 2-3 files, verification | 20 min |
| 4. Sentry config centralization | MINOR | 2 files, 5 lines | 5 min |
| 5. Code signing docs | MINOR | 2 files, documentation | 10 min |

**After these 5 fixes, the system is 100% production-ready for real lab deployment.**

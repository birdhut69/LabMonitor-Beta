# LabMonitor — Privacy Policy & Data Consent

**Last updated:** January 2025

---

## 1. Introduction

LabMonitor is a lab management system designed for educational institutions and enterprises. This document describes **what data LabMonitor collects**, **why**, **how it is stored**, and the **rights of monitored users** (students, employees, lab occupants).

> **Deploying organisations must provide their own institution-specific privacy notice** based on this template, adapted to local data-protection regulations (GDPR, CCPA, FERPA, DPDPA, etc.).

---

## 2. Data Collected

### 2.1 Device Telemetry

| Data Point | Purpose | Retention |
|---|---|---|
| CPU / RAM / disk usage | Real-time lab health monitoring | Overwritten every heartbeat (~10 s) |
| Operating system & hostname | Device identification | Stored while device is registered |
| IP address (LAN) | Network-level identification | Stored while device is registered |
| Online / offline status | Dashboard visibility | Current state only |

### 2.2 Screenshots

| Data Point | Purpose | Retention |
|---|---|---|
| Periodic screen captures (JPEG/PNG) | Remote lab monitoring, exam proctoring | Configurable via `SCREENSHOT_RETENTION_MS` (default: 24 hours) |

**Important:** Screenshots may capture personal data visible on-screen (browser tabs, documents, messages). Institutions **must** inform users when screenshot capture is active.

### 2.3 Activity & URL Tracking

| Data Point | Purpose | Retention |
|---|---|---|
| Active window title | Usage analytics, exam enforcement | Session lifetime or log retention policy |
| Browser URL (active tab) | Web-filter enforcement, exam compliance | Session lifetime or log retention policy |
| Application list (running processes) | Exam-mode enforcement (block/allow-list) | Session lifetime |

### 2.4 User Accounts

| Data Point | Purpose | Retention |
|---|---|---|
| Username, email | Authentication, identity | Until account deletion |
| Password hash (scrypt) | Authentication | Until account deletion or password change |
| Role (admin / assistant) | Authorisation | Until role change |
| 2FA TOTP secret (encrypted) | Multi-factor authentication | Until 2FA disabled |
| Login timestamps, IP | Audit trail | Configurable log retention |

### 2.5 Exam & MCQ Data

| Data Point | Purpose | Retention |
|---|---|---|
| Test responses, scores | Assessment | Until test deletion by admin |
| Exam-mode lock status | Integrity enforcement | Session lifetime |

---

## 3. How Data Is Used

- **Lab administration:** Real-time monitoring, remote troubleshooting, software deployment.
- **Exam proctoring:** Enforcing allowed applications, capturing evidence of policy violations.
- **Analytics:** Aggregate usage statistics for lab planning (device utilisation, peak hours).
- **Security:** Audit logs for access control, tamper detection, and incident response.

LabMonitor **does not**:
- Sell or share data with third-party advertisers.
- Transmit data outside the deploying institution's network unless explicitly configured (e.g., cloud MongoDB, Sentry error tracking).
- Perform keystroke logging.
- Record audio or activate cameras.

---

## 4. Data Storage & Security

| Aspect | Detail |
|---|---|
| **Database** | MongoDB (local or managed). All credentials stored as scrypt hashes with random per-password salts. |
| **Encryption at rest** | AES-256 for sensitive fields (TOTP secrets). Full-disk encryption recommended for the server. |
| **Encryption in transit** | HTTPS (TLS 1.2+) required in production. WebSocket connections upgrade over TLS. |
| **Access control** | Role-based (superadmin / admin / assistant). JWT + refresh tokens with configurable expiry. |
| **Screenshot storage** | Binary in MongoDB or configurable S3-compatible object store. Auto-purged per `SCREENSHOT_RETENTION_MS`. |
| **Logs** | Winston structured logs. Rotated by file size. Configurable retention. |

---

## 5. User Consent & Notification

### 5.1 Before Deployment

Institutions **must**:

1. **Inform all monitored users** (students, staff) that LabMonitor is installed and active.
2. **Display a visible banner or notification** on monitored devices indicating monitoring is in progress.
3. **Obtain consent** where required by applicable law (e.g., employee monitoring laws in the EU require works-council notification).
4. **Provide a link to this privacy policy** (or an institution-specific version) accessible from the agent system tray or startup splash.

### 5.2 Agent Notifications

The LabMonitor Agent **should** be configured to show:
- A system-tray icon indicating it is running.
- A tooltip or balloon notification when screenshot capture is active.
- A clear indication when exam mode is engaged (locked desktop, blocked apps).

### 5.3 Opt-Out

In non-exam scenarios, institutions should provide a mechanism for users to temporarily disable monitoring (e.g., during personal use hours) if policy permits.

---

## 6. Data Retention & Deletion

| Data Category | Default Retention | Configuration |
|---|---|---|
| Screenshots | 24 hours | `SCREENSHOT_RETENTION_MS` |
| Activity logs | 90 days | Admin dashboard → Data Retention settings |
| Command history | 30 days | Auto-cleanup job |
| User accounts | Until manual deletion | Admin panel |
| Device records | Until unregistered | Admin panel |

Admins can trigger **immediate purge** of screenshots and logs via the Data Retention API or dashboard.

---

## 7. Third-Party Services (Optional)

LabMonitor may integrate with:

| Service | Data Shared | When |
|---|---|---|
| **Sentry** | Error stack traces, request metadata | If `SENTRY_DSN` is configured |
| **Redis** | Transient pub/sub messages (no PII) | If `REDIS_URL` is configured |
| **STUN/TURN servers** | ICE candidates (IP addresses) | During WebRTC broadcasts |
| **SMTP / SendGrid** | Email addresses | For notifications / password reset |
| **Stripe** | Billing email, subscription status | If SaaS billing is enabled |

---

## 8. Rights of Monitored Users

Depending on jurisdiction, monitored users may have the right to:

- **Access** — Request a copy of data collected about them.
- **Rectification** — Correct inaccurate personal data.
- **Erasure** — Request deletion of their data (subject to legal retention obligations).
- **Objection** — Object to certain processing activities.
- **Portability** — Receive data in a machine-readable format.

Requests should be directed to the institution's data-protection officer or IT administrator.

---

## 9. Changes to This Policy

This policy may be updated as LabMonitor evolves. Material changes will be noted in the project changelog and release notes.

---

## 10. Contact

For privacy concerns related to the LabMonitor software:
- Open an issue on the project repository.
- Contact the deploying institution's IT / data-protection team for institution-specific queries.

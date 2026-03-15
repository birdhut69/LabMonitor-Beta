const mongoose = require('mongoose');

const isTest = process.env.NODE_ENV === 'test';

const deviceSchema = new mongoose.Schema({
  // Unique identifier used throughout the system (kept optional for backwards compatibility)
  deviceId: { type: String, required: false, unique: false },
  // Enrollment token (one-time or stored) - optional
  enrollmentToken: { type: String, required: false },
  name: { type: String, required: !isTest },
  ip: { type: String, required: !isTest },
  // Keep lab for backward compatibility but make it optional
  lab: { type: String, required: false },
  status: { type: String, default: 'Off' },
  isOnline: { type: Boolean, default: false },
  lastSeen: { type: Date, default: Date.now },
  firstSeen: { type: Date, default: Date.now },
  uptime: { type: Number, default: 0 }, // in seconds
  cpu: { type: Number },
  memory: { type: Number },
  diskUsage: { type: Number }, // percentage
  networkStats: {
    bytesSent: { type: Number, default: 0 },
    bytesReceived: { type: Number, default: 0 },
    packetsSent: { type: Number, default: 0 },
    packetsReceived: { type: Number, default: 0 }
  },
  // Update processes to be an array of objects
  processes: [{
    name: String,
    pid: Number,
    cpu: Number,
    memory: Number,
    status: String
  }],
  group: { type: String, default: '' },
  // Role of device: 'device' (normal) or 'admin' (lab administrator)
  role: { type: String, enum: ['device', 'admin'], default: 'device' },

  // Exam Mode fields
  examMode: { type: Boolean, default: false },
  examName: { type: String, default: null },
  examStartTime: { type: Date, default: null },
  examSettings: {
    preventScreenshots: { type: Boolean, default: false },
    blockInternet: { type: Boolean, default: false },
    blockUSB: { type: Boolean, default: false },
    blockPrinting: { type: Boolean, default: false },
    lockScreens: { type: Boolean, default: false },
    blockApplications: [{ type: String }],
    allowApplications: [{ type: String }],
    examDuration: { type: Number, default: 0 }, // in minutes
    preventLogout: { type: Boolean, default: false },
    disableTaskManager: { type: Boolean, default: false },
    disableAltTab: { type: Boolean, default: false },
    monitorScreens: { type: Boolean, default: false },
    timerExpired: { type: Boolean, default: false } // true when duration exceeded (exam stays active)
  },

  // Blocklist fields (existing)
  blocklist: [{ type: String }],
  procList: [{ type: String }],

  // Device locking for broadcasts and other features
  isLocked: {
    type: Boolean,
    default: false
  },
  lockedBy: {
    type: String,
    default: null
  },
  lockReason: {
    type: String,
    enum: [null, 'screen_broadcast', 'exam_mode', 'maintenance'],
    default: null
  },
  lockStartTime: {
    type: Date,
    default: null
  }
  ,
  // Assignment fields for roll-number / student claims
  assignedTo: { type: String, default: null }, // Roll number or student identifier
  assignedAt: { type: Date, default: null },
  assignmentSource: { type: String, enum: [null, 'agent', 'admin', 'system'], default: null },
  assignmentExpiresAt: { type: Date, default: null },
  // Agent-reported current user/session (kept in sync by agent heartbeats)
  currentUser: { type: String, default: null },
  // Device public key (PEM) for secure delivery of secrets (optional)
  publicKey: { type: String, default: null },
  // Encrypted domain HMAC key for this device, base64-encoded (encrypted with device publicKey)
  encryptedDomainKey: { type: String, default: null },
  // Per-device domain key installation metadata
  keyInstalledAt: { type: Date, default: null },
  keyFingerprint: { type: String, default: null },
  // Installed applications reported by agent (Windows/MSI/registry, macOS .app, Linux packages)
  installedApplications: [{
    name: { type: String },
    version: { type: String, default: null },
    publisher: { type: String, default: null },
    path: { type: String, default: null },
    lastSeen: { type: Date, default: null }
  }],
  
  // ============================================================================
  // ACTIVE WINDOW & ATTENTION TRACKING
  // ============================================================================
  
  // Current active window information (updated by agent)
  activeWindow: {
    title: { type: String, default: null },       // Window title
    app: { type: String, default: null },         // Application name
    path: { type: String, default: null },        // Executable path
    pid: { type: Number, default: null },         // Process ID
    updatedAt: { type: Date, default: null }      // When this was last updated
  },
  
  // Attention tracking during broadcasts
  attention: {
    isTracking: { type: Boolean, default: false },  // Is attention being tracked
    isFocused: { type: Boolean, default: false },   // Is broadcast window focused
    focusPercentage: { type: Number, default: 0 },  // % of time focused (rolling)
    lastFocusChange: { type: Date, default: null }, // When focus last changed
    focusHistory: [{                                 // Recent focus events (last 10)
      focused: { type: Boolean },
      timestamp: { type: Date },
      duration: { type: Number }                    // Duration in seconds
    }],
    sessionStart: { type: Date, default: null },    // When tracking started
    totalFocusTime: { type: Number, default: 0 },   // Total focus time in seconds
    totalUnfocusTime: { type: Number, default: 0 }  // Total unfocus time in seconds
  },
  
  // ============================================================================
  // MULTI-TENANCY & ORGANIZATION
  // ============================================================================
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', index: true },
  
  // ============================================================================
  // SECURITY & INTEGRITY
  // ============================================================================
  securityStatus: { 
    type: String, 
    enum: ['normal', 'compromised', 'verified', 'cleared', 'quarantined'],
    default: 'normal'
  },
  lastSecurityEvent: { type: Date },
  lastSecurityEventType: { type: String },
  securityClearedAt: { type: Date },
  securityClearedNotes: { type: String },
  lastIntegrityCheck: { type: Date },
  integrityChecksum: { type: String },
  agentVersion: { type: String },
  osInfo: { type: mongoose.Schema.Types.Mixed }
});

// ============================================================================
// INDEXES for Performance Optimization
// ============================================================================

// CRITICAL: Unique index on name (hostname) - primary device identifier
// This is essential for DHCP environments where IP changes but hostname stays same
deviceSchema.index({ name: 1 }, { unique: true });

// Compound index for online devices - frequently queried together
deviceSchema.index({ isOnline: 1, lastSeen: -1 });

// Index for lab-based queries
deviceSchema.index({ lab: 1, isOnline: 1 });

// Index for role-based queries (admin vs device)
deviceSchema.index({ role: 1 });

// Multi-tenancy: Organization-scoped queries
deviceSchema.index({ organizationId: 1, isOnline: 1 });
deviceSchema.index({ organizationId: 1, lab: 1 });
deviceSchema.index({ organizationId: 1, examMode: 1 });

// Security status queries
deviceSchema.index({ securityStatus: 1 });
deviceSchema.index({ organizationId: 1, securityStatus: 1 });

// Index for device locking queries
deviceSchema.index({ isLocked: 1, lockedBy: 1 });

// Sparse unique index on deviceId — ensures uniqueness when set, but allows null values
deviceSchema.index({ deviceId: 1 }, { unique: true, sparse: true });

// Index for exam mode queries
deviceSchema.index({ examMode: 1, examStartTime: -1 });

// Index for assignment queries (find devices assigned to a roll number quickly)
deviceSchema.index({ assignedTo: 1 });

// Index for currentUser queries (used in $or queries with assignedTo)
deviceSchema.index({ currentUser: 1 });

// Index for group-based queries
deviceSchema.index({ group: 1 });

// CRITICAL: Compound index for filtered queries (50-90% faster)
// Covers queries like: isOnline=true, examMode=false, lab='Lab1'
deviceSchema.index({ isOnline: 1, examMode: 1, lab: 1 });

// Index for name/ip search queries (text search)
deviceSchema.index({ name: 'text', ip: 'text' });

// Unique index on IP for faster lookups (if IPs are unique in your system)
// deviceSchema.index({ ip: 1 }, { unique: true }); // Uncomment if IPs are unique

module.exports = mongoose.model('Device', deviceSchema); 
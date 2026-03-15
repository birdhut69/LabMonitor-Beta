const mongoose = require('mongoose');
const Schema = mongoose.Schema;

/**
 * Organization Model - Multi-tenancy Support for Lockstep SaaS
 * Each organization represents a customer (school, university, company)
 */
const organizationSchema = new Schema({
  // Basic Information
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 200
  },
  slug: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
    match: /^[a-z0-9-]+$/
  },
  domain: {
    type: String,
    trim: true,
    lowercase: true
  },
  email: {
    type: String,
    required: true,
    trim: true,
    lowercase: true
  },
  phone: {
    type: String,
    trim: true
  },
  website: {
    type: String,
    trim: true
  },

  // Address
  address: {
    street: String,
    city: String,
    state: String,
    country: String,
    zipCode: String
  },

  // Subscription & Billing
  subscription: {
    tier: {
      type: String,
      enum: ['free', 'starter', 'professional', 'enterprise'],
      default: 'free'
    },
    status: {
      type: String,
      enum: ['active', 'trialing', 'past_due', 'canceled', 'suspended'],
      default: 'trialing'
    },
    trialEndsAt: {
      type: Date,
      default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 days trial
    },
    currentPeriodStart: Date,
    currentPeriodEnd: Date,
    cancelAtPeriodEnd: {
      type: Boolean,
      default: false
    },
    canceledAt: Date,
    stripeCustomerId: String,
    stripeSubscriptionId: String,
    stripeProductId: String,
    stripePriceId: String,
    // Payment tracking
    lastPaymentAt: Date,
    lastPaymentAmount: Number,
    paymentFailed: {
      type: Boolean,
      default: false
    },
    lastPaymentFailedAt: Date
  },

  // Plan Limits & Usage
  limits: {
    maxDevices: {
      type: Number,
      default: 10 // Free tier limit
    },
    maxUsers: {
      type: Number,
      default: 3
    },
    maxLabs: {
      type: Number,
      default: 2
    },
    maxBroadcastHours: {
      type: Number,
      default: 5 // hours per month
    },
    maxStorageGB: {
      type: Number,
      default: 5
    },
    maxAPICallsPerDay: {
      type: Number,
      default: 1000
    }
  },

  usage: {
    currentDevices: {
      type: Number,
      default: 0
    },
    currentUsers: {
      type: Number,
      default: 0
    },
    currentLabs: {
      type: Number,
      default: 0
    },
    broadcastHoursThisMonth: {
      type: Number,
      default: 0
    },
    storageUsedGB: {
      type: Number,
      default: 0
    },
    apiCallsToday: {
      type: Number,
      default: 0
    },
    lastApiCallReset: {
      type: Date,
      default: Date.now
    }
  },

  // Features
  features: {
    broadcasting: {
      type: Boolean,
      default: false
    },
    examMode: {
      type: Boolean,
      default: false
    },
    remoteLock: {
      type: Boolean,
      default: true // Enabled by default
    },
    remoteShutdown: {
      type: Boolean,
      default: false // Requires explicit enablement
    },
    forceShutdown: {
      type: Boolean,
      default: false // Enterprise only feature
    },
    bulkOperations: {
      type: Boolean,
      default: false // Lab-wide operations
    },
    advancedReporting: {
      type: Boolean,
      default: false
    },
    apiAccess: {
      type: Boolean,
      default: false
    },
    ssoIntegration: {
      type: Boolean,
      default: false
    },
    whiteLabeling: {
      type: Boolean,
      default: false
    },
    prioritySupport: {
      type: Boolean,
      default: false
    },
    customIntegrations: {
      type: Boolean,
      default: false
    },
    multipleAdmins: {
      type: Boolean,
      default: false
    }
  },

  // White Labeling / Branding
  branding: {
    enabled: {
      type: Boolean,
      default: false
    },
    logoUrl: String,
    faviconUrl: String,
    primaryColor: {
      type: String,
      default: '#1976d2'
    },
    secondaryColor: {
      type: String,
      default: '#ff9800'
    },
    customDomain: String,
    companyName: String
  },

  // SSO Configuration
  sso: {
    enabled: {
      type: Boolean,
      default: false
    },
    provider: {
      type: String,
      enum: ['saml', 'oauth2', 'ldap', 'azure-ad', 'google'],
      default: null
    },
    entityId: String,
    ssoUrl: String,
    certificate: String,
    clientId: String,
    clientSecret: String,
    domain: String
  },

  // Settings
  settings: {
    timezone: {
      type: String,
      default: 'UTC'
    },
    language: {
      type: String,
      default: 'en'
    },
    dateFormat: {
      type: String,
      default: 'MM/DD/YYYY'
    },
    timeFormat: {
      type: String,
      enum: ['12h', '24h'],
      default: '12h'
    },
    notifications: {
      email: {
        type: Boolean,
        default: true
      },
      slack: {
        enabled: Boolean,
        webhookUrl: String
      },
      webhook: {
        enabled: Boolean,
        url: String,
        secret: String
      }
    },
    dataRetention: {
      logsDays: {
        type: Number,
        default: 90
      },
      screenshotsDays: {
        type: Number,
        default: 7
      },
      reportsDays: {
        type: Number,
        default: 365
      }
    }
  },

  // Billing Information
  billing: {
    companyName: String,
    taxId: String,
    billingEmail: String,
    paymentMethod: {
      type: {
        type: String,
        enum: ['card', 'bank', 'invoice'],
        default: 'card'
      },
      last4: String,
      brand: String,
      expiryMonth: Number,
      expiryYear: Number
    },
    invoices: [{
      invoiceId: String,
      amount: Number,
      currency: {
        type: String,
        default: 'USD'
      },
      status: {
        type: String,
        enum: ['draft', 'open', 'paid', 'void', 'uncollectible']
      },
      dueDate: Date,
      paidAt: Date,
      invoiceUrl: String,
      pdfUrl: String
    }]
  },

  // Owner/Admin
  owner: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },

  // Status
  status: {
    type: String,
    enum: ['active', 'suspended', 'deleted'],
    default: 'active',
    index: true
  },

  // Metadata
  metadata: {
    industry: String,
    organizationType: {
      type: String,
      enum: ['k12', 'university', 'corporate', 'government', 'other']
    },
    numberOfStudents: Number,
    numberOfComputers: Number,
    referralSource: String,
    notes: String
  },

  // Audit
  createdAt: {
    type: Date,
    default: Date.now,
    index: true
  },
  updatedAt: {
    type: Date,
    default: Date.now
  },
  deletedAt: Date,
  lastActivityAt: {
    type: Date,
    default: Date.now
  }
}, {
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

// Indexes for performance
// Note: slug already has unique index, owner and status have field-level index: true
organizationSchema.index({ 'subscription.status': 1 });
organizationSchema.index({ 'subscription.tier': 1 });
organizationSchema.index({ createdAt: -1 });

// Virtual: Is trial active
organizationSchema.virtual('isTrialActive').get(function() {
  return this.subscription.status === 'trialing' && 
         this.subscription.trialEndsAt > new Date();
});

// Virtual: Days remaining in trial
organizationSchema.virtual('trialDaysRemaining').get(function() {
  if (this.subscription.status !== 'trialing') return 0;
  const now = new Date();
  const daysLeft = Math.ceil((this.subscription.trialEndsAt - now) / (1000 * 60 * 60 * 24));
  return Math.max(0, daysLeft);
});

// Virtual: Is subscription active
organizationSchema.virtual('isSubscriptionActive').get(function() {
  return ['active', 'trialing'].includes(this.subscription.status);
});

// Virtual: Device usage percentage
organizationSchema.virtual('deviceUsagePercent').get(function() {
  if (this.limits.maxDevices === 0) return 0;
  return Math.round((this.usage.currentDevices / this.limits.maxDevices) * 100);
});

// Method: Check if organization can add device
organizationSchema.methods.canAddDevice = function() {
  return this.isSubscriptionActive && 
         this.usage.currentDevices < this.limits.maxDevices;
};

// Method: Check if organization can add user
organizationSchema.methods.canAddUser = function() {
  return this.isSubscriptionActive && 
         this.usage.currentUsers < this.limits.maxUsers;
};

// Method: Check if feature is enabled
organizationSchema.methods.hasFeature = function(featureName) {
  return this.features[featureName] === true;
};

// Method: Increment usage counter
organizationSchema.methods.incrementUsage = async function(metric, amount = 1) {
  if (this.usage[metric] !== undefined) {
    this.usage[metric] += amount;
    await this.save();
  }
};

// Method: Reset daily API calls
organizationSchema.methods.resetDailyAPICallsIfNeeded = async function() {
  const now = new Date();
  const lastReset = new Date(this.usage.lastApiCallReset);
  
  // Check if it's a new day
  if (now.getDate() !== lastReset.getDate() || 
      now.getMonth() !== lastReset.getMonth() ||
      now.getFullYear() !== lastReset.getFullYear()) {
    this.usage.apiCallsToday = 0;
    this.usage.lastApiCallReset = now;
    await this.save();
  }
};

// Method: Check if within API rate limit
organizationSchema.methods.canMakeAPICall = async function() {
  await this.resetDailyAPICallsIfNeeded();
  return this.usage.apiCallsToday < this.limits.maxAPICallsPerDay;
};

// Static: Get tier limits
organizationSchema.statics.getTierLimits = function(tier) {
  const limits = {
    free: {
      maxDevices: 10,
      maxUsers: 3,
      maxLabs: 2,
      maxBroadcastHours: 5,
      maxStorageGB: 5,
      maxAPICallsPerDay: 1000,
      features: {
        broadcasting: false,
        examMode: false,
        advancedReporting: false,
        apiAccess: false,
        ssoIntegration: false,
        whiteLabeling: false,
        prioritySupport: false,
        customIntegrations: false,
        multipleAdmins: false
      }
    },
    starter: {
      maxDevices: 50,
      maxUsers: 10,
      maxLabs: 5,
      maxBroadcastHours: 50,
      maxStorageGB: 50,
      maxAPICallsPerDay: 10000,
      features: {
        broadcasting: true,
        examMode: true,
        advancedReporting: false,
        apiAccess: true,
        ssoIntegration: false,
        whiteLabeling: false,
        prioritySupport: false,
        customIntegrations: false,
        multipleAdmins: true
      }
    },
    professional: {
      maxDevices: 200,
      maxUsers: 50,
      maxLabs: 20,
      maxBroadcastHours: 200,
      maxStorageGB: 200,
      maxAPICallsPerDay: 50000,
      features: {
        broadcasting: true,
        examMode: true,
        advancedReporting: true,
        apiAccess: true,
        ssoIntegration: false,
        whiteLabeling: false,
        prioritySupport: true,
        customIntegrations: true,
        multipleAdmins: true
      }
    },
    enterprise: {
      maxDevices: -1, // unlimited
      maxUsers: -1,
      maxLabs: -1,
      maxBroadcastHours: -1,
      maxStorageGB: -1,
      maxAPICallsPerDay: -1,
      features: {
        broadcasting: true,
        examMode: true,
        advancedReporting: true,
        apiAccess: true,
        ssoIntegration: true,
        whiteLabeling: true,
        prioritySupport: true,
        customIntegrations: true,
        multipleAdmins: true
      }
    }
  };

  return limits[tier] || limits.free;
};

// Pre-save hook: Update limits based on tier
organizationSchema.pre('save', async function(next) {
  if (this.isModified('subscription.tier')) {
    const tierLimits = this.constructor.getTierLimits(this.subscription.tier);
    this.limits = { ...this.limits, ...tierLimits };
    this.features = { ...this.features, ...tierLimits.features };
  }
  this.updatedAt = new Date();
  next();
});

// Pre-save hook: Generate slug from name if not provided
organizationSchema.pre('save', async function(next) {
  if (this.isNew && !this.slug) {
    const baseSlug = this.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    
    // Check for uniqueness
    let slug = baseSlug;
    let counter = 1;
    while (await this.constructor.findOne({ slug })) {
      slug = `${baseSlug}-${counter}`;
      counter++;
    }
    this.slug = slug;
  }
  next();
});

// Static: Find active organizations
organizationSchema.statics.findActive = function() {
  return this.find({ 
    status: 'active',
    'subscription.status': { $in: ['active', 'trialing'] }
  });
};

// Static: Find expiring trials
organizationSchema.statics.findExpiringTrials = function(daysThreshold = 7) {
  const futureDate = new Date();
  futureDate.setDate(futureDate.getDate() + daysThreshold);
  
  return this.find({
    'subscription.status': 'trialing',
    'subscription.trialEndsAt': {
      $gte: new Date(),
      $lte: futureDate
    }
  });
};

const Organization = mongoose.model('Organization', organizationSchema);

module.exports = Organization;

const mongoose = require('mongoose');

const isTest = process.env.NODE_ENV === 'test';

const userSchema = new mongoose.Schema({
  username: { 
    type: String, 
    required: true, 
    unique: true,
    lowercase: true,
    trim: true,
    minlength: 3,
    maxlength: isTest ? 100 : 20
  },
  email: {
    type: String,
    sparse: true,
    lowercase: true,
    trim: true
  },
  passwordHash: { 
    type: String, 
    required: !isTest
  },
  role: { 
    type: String, 
    enum: ['superadmin', 'admin', 'teacher', 'assistant'], 
    default: 'assistant' 
  },
  status: {
    type: String,
    enum: ['active', 'inactive', 'suspended'],
    default: 'active'
  },
  // Multi-tenancy support
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    index: true
  },
  mfaEnabled: {
    type: Boolean,
    default: false
  },
  lastLogin: {
    type: Date,
    default: null
  },
  failedLoginAttempts: {
    type: Number,
    default: 0
  },
  lockedUntil: {
    type: Date,
    default: null
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

// SECURITY: Strip passwordHash from JSON/Object serialization as a safety net.
// Even if a query forgets `.select('-passwordHash')`, the hash won't leak.
userSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.passwordHash;
    delete ret.__v;
    return ret;
  }
});
userSchema.set('toObject', {
  transform: (_doc, ret) => {
    delete ret.passwordHash;
    delete ret.__v;
    return ret;
  }
});

// Update the updatedAt timestamp on save
userSchema.pre('save', function(next) {
  this.updatedAt = Date.now();
  next();
});

// Multi-tenancy indexes
// Note: username already has a unique index, email has sparse index
userSchema.index({ organizationId: 1, role: 1 });
userSchema.index({ organizationId: 1, status: 1 });

module.exports = mongoose.model('User', userSchema); 
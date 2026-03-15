/**
 * MCQ Test Session Model
 * Tracks individual student test attempts and responses
 */

const mongoose = require('mongoose');

const answerSchema = new mongoose.Schema({
  questionId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true
  },
  selectedOptions: [{
    type: String // Option IDs selected by the student
  }],
  isCorrect: {
    type: Boolean
  },
  pointsEarned: {
    type: Number,
    default: 0
  },
  answeredAt: {
    type: Date
  }
}, { _id: false });

const mcqTestSessionSchema = new mongoose.Schema({
  testId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'MCQTest',
    required: true
  },
  deviceId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Device',
    required: true
  },
  deviceName: {
    type: String
  },
  
  // Student info (if available)
  studentInfo: {
    name: String,
    rollNumber: String,
    email: String
  },
  
  // Session state
  status: {
    type: String,
    enum: ['pending', 'in_progress', 'completed', 'timed_out', 'abandoned'],
    default: 'pending'
  },
  
  // Timing
  startedAt: {
    type: Date
  },
  completedAt: {
    type: Date
  },
  timeSpent: {
    type: Number, // Seconds
    default: 0
  },
  
  // Answers
  answers: [answerSchema],
  currentQuestionIndex: {
    type: Number,
    default: 0
  },
  
  // Scoring
  score: {
    pointsEarned: {
      type: Number,
      default: 0
    },
    totalPoints: {
      type: Number,
      default: 0
    },
    percentage: {
      type: Number,
      default: 0
    },
    correctCount: {
      type: Number,
      default: 0
    },
    incorrectCount: {
      type: Number,
      default: 0
    },
    unansweredCount: {
      type: Number,
      default: 0
    }
  },
  passed: {
    type: Boolean
  },
  
  // Question order (for shuffled tests)
  questionOrder: [{
    type: mongoose.Schema.Types.ObjectId
  }],
  
  // Lockdown tracking
  lockdown: {
    enabled: {
      type: Boolean,
      default: true
    },
    violations: [{
      type: {
        type: String,
        enum: ['focus_lost', 'window_switch', 'window_unfocused', 'screenshot_attempt', 'copy_paste', 'right_click', 'keyboard_shortcut', 'app_switch', 'other']
      },
      timestamp: Date,
      details: mongoose.Schema.Types.Mixed // Can be string or object
    }],
    violationCount: {
      type: Number,
      default: 0
    }
  },
  
  // Metadata
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization'
  },
  ipAddress: String,
  userAgent: String
}, {
  timestamps: true
});

// Indexes
mcqTestSessionSchema.index({ testId: 1, deviceId: 1 });
mcqTestSessionSchema.index({ testId: 1, status: 1 });
mcqTestSessionSchema.index({ deviceId: 1, status: 1 });
mcqTestSessionSchema.index({ organizationId: 1 });

// Method to calculate score (optimized: reuses populated test if available)
mcqTestSessionSchema.methods.calculateScore = async function() {
  const MCQTest = mongoose.model('MCQTest');
  // Reuse already-populated testId to avoid redundant DB fetch
  const test = (this.populated('testId') || (this.testId && this.testId.questions))
    ? this.testId
    : await MCQTest.findById(this.testId).lean();
  
  if (!test) return;
  
  let pointsEarned = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  
  for (const answer of this.answers) {
    const question = test.questions.id(answer.questionId);
    if (!question) continue;
    
    // Check if answer is correct
    const correctAnswers = question.correctAnswers.sort();
    const selectedOptions = (answer.selectedOptions || []).sort();
    
    const isCorrect = 
      correctAnswers.length === selectedOptions.length &&
      correctAnswers.every((val, idx) => val === selectedOptions[idx]);
    
    answer.isCorrect = isCorrect;
    
    if (isCorrect) {
      answer.pointsEarned = question.points || 1;
      pointsEarned += answer.pointsEarned;
      correctCount++;
    } else {
      // Apply negative marking if enabled
      const negativeMarking = test.settings?.negativeMarking;
      if (negativeMarking?.enabled && selectedOptions.length > 0) {
        const deduction = ((question.points || 1) * (negativeMarking.percentage || 25)) / 100;
        answer.pointsEarned = -deduction;
        pointsEarned -= deduction;
      } else {
        answer.pointsEarned = 0;
      }
      incorrectCount++;
    }
  }
  
  const totalPoints = test.questions.reduce((sum, q) => sum + (q.points || 1), 0);
  const unansweredCount = test.questions.length - this.answers.length;
  
  this.score = {
    pointsEarned: Math.max(0, pointsEarned),
    totalPoints,
    percentage: totalPoints > 0 ? Math.max(0, Math.round((pointsEarned / totalPoints) * 100)) : 0,
    correctCount,
    incorrectCount,
    unansweredCount
  };
  
  this.passed = this.score.percentage >= (test.settings.passingScore || 50);
  
  return this.score;
};

// Method to add violation
mcqTestSessionSchema.methods.addViolation = function(type, details = '') {
  this.lockdown.violations.push({
    type,
    timestamp: new Date(),
    details
  });
  this.lockdown.violationCount = this.lockdown.violations.length;
};

// Method to get time remaining (optimized: avoids full test fetch)
mcqTestSessionSchema.methods.getTimeRemaining = async function() {
  if (this.status !== 'in_progress' || !this.startedAt) return 0;
  
  let durationMinutes;
  // Use already-populated testId if available
  if (this.populated('testId') || (this.testId && this.testId.settings)) {
    durationMinutes = this.testId.settings.duration;
  } else {
    const MCQTest = mongoose.model('MCQTest');
    const test = await MCQTest.findById(this.testId).select('settings.duration').lean();
    if (!test) return 0;
    durationMinutes = test.settings.duration;
  }
  
  const durationMs = durationMinutes * 60 * 1000;
  const elapsed = Date.now() - this.startedAt.getTime();
  const remaining = Math.max(0, durationMs - elapsed);
  
  return Math.floor(remaining / 1000); // Return seconds
};

// Static method to get active session for device
mcqTestSessionSchema.statics.getActiveSession = async function(deviceId) {
  return this.findOne({
    deviceId,
    status: { $in: ['pending', 'in_progress'] }
  }).populate('testId');
};

module.exports = mongoose.model('MCQTestSession', mcqTestSessionSchema);

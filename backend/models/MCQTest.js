/**
 * MCQ Test Model
 * Stores MCQ test definitions with questions, options, and answers
 */

const mongoose = require('mongoose');

const questionSchema = new mongoose.Schema({
  questionText: {
    type: String,
    required: true,
    trim: true
  },
  questionType: {
    type: String,
    enum: ['single', 'multiple'], // single choice or multiple choice
    default: 'single'
  },
  options: [{
    id: {
      type: String,
      required: true
    },
    text: {
      type: String,
      required: true,
      trim: true
    }
  }],
  correctAnswers: [{
    type: String, // Option IDs that are correct
    required: true
  }],
  points: {
    type: Number,
    default: 1,
    min: 0
  },
  explanation: {
    type: String,
    trim: true
  },
  imageUrl: {
    type: String,
    trim: true
  }
}, { _id: true });

const mcqTestSchema = new mongoose.Schema({
  title: {
    type: String,
    required: true,
    trim: true
  },
  description: {
    type: String,
    trim: true
  },
  subject: {
    type: String,
    trim: true
  },
  questions: [questionSchema],
  
  // Test settings
  settings: {
    duration: {
      type: Number, // Duration in minutes
      required: true,
      min: 1,
      default: 30
    },
    shuffleQuestions: {
      type: Boolean,
      default: false
    },
    shuffleOptions: {
      type: Boolean,
      default: false
    },
    showResults: {
      type: Boolean,
      default: true // Show results immediately after submission
    },
    showCorrectAnswers: {
      type: Boolean,
      default: false // Show correct answers after submission
    },
    allowReview: {
      type: Boolean,
      default: true // Allow reviewing questions before submission
    },
    passingScore: {
      type: Number,
      default: 50, // Percentage
      min: 0,
      max: 100
    },
    maxAttempts: {
      type: Number,
      default: 1,
      min: 1
    },
    lockdownMode: {
      type: Boolean,
      default: true // Enable lockdown mode by default
    },
    negativeMarking: {
      enabled: {
        type: Boolean,
        default: false
      },
      percentage: {
        type: Number,
        default: 25, // Deduct 25% of question points for wrong answer
        min: 0,
        max: 100
      }
    },
    requireStudentInfo: {
      enabled: {
        type: Boolean,
        default: true // Require student info before starting
      },
      fields: [{
        type: String,
        enum: ['name', 'rollNumber', 'email', 'phone', 'studentId']
      }]
    },
    showInstructions: {
      type: Boolean,
      default: true // Show instructions before test
    }
  },
  
  // Test instructions
  instructions: {
    type: String,
    default: ''
  },
  
  // Scheduling
  schedule: {
    startTime: {
      type: Date
    },
    endTime: {
      type: Date
    },
    isScheduled: {
      type: Boolean,
      default: false
    }
  },
  
  // Access control
  assignedDevices: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Device'
  }],
  assignedLabs: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Lab'
  }],
  
  // Metadata
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization'
  },
  
  status: {
    type: String,
    enum: ['draft', 'published', 'active', 'completed', 'archived'],
    default: 'draft'
  },
  
  // Statistics
  stats: {
    totalAttempts: {
      type: Number,
      default: 0
    },
    averageScore: {
      type: Number,
      default: 0
    },
    highestScore: {
      type: Number,
      default: 0
    },
    lowestScore: {
      type: Number
    },
    passRate: {
      type: Number,
      default: 0
    }
  }
}, {
  timestamps: true
});

// Indexes
mcqTestSchema.index({ organizationId: 1, status: 1 });
mcqTestSchema.index({ createdBy: 1 });
mcqTestSchema.index({ 'schedule.startTime': 1, 'schedule.endTime': 1 });
mcqTestSchema.index({ assignedDevices: 1 });

// Virtual for total points
mcqTestSchema.virtual('totalPoints').get(function() {
  return this.questions.reduce((sum, q) => sum + (q.points || 1), 0);
});

// Virtual for question count
mcqTestSchema.virtual('questionCount').get(function() {
  return this.questions.length;
});

// Method to check if test is currently active
mcqTestSchema.methods.isActive = function() {
  if (this.status !== 'active' && this.status !== 'published') return false;
  
  if (this.schedule.isScheduled) {
    const now = new Date();
    if (this.schedule.startTime && now < this.schedule.startTime) return false;
    if (this.schedule.endTime && now > this.schedule.endTime) return false;
  }
  
  return true;
};

// Method to get test without answers (for students) — optimized to avoid deep-cloning entire doc
mcqTestSchema.methods.getStudentView = function() {
  return {
    _id: this._id,
    title: this.title,
    description: this.description,
    subject: this.subject,
    settings: this.settings ? {
      duration: this.settings.duration,
      shuffleQuestions: this.settings.shuffleQuestions,
      shuffleOptions: this.settings.shuffleOptions,
      showResults: this.settings.showResults,
      passingScore: this.settings.passingScore,
      maxAttempts: this.settings.maxAttempts
    } : {},
    instructions: this.instructions,
    questions: this.questions.map(q => ({
      _id: q._id,
      questionText: q.questionText,
      questionType: q.questionType,
      options: q.options,
      points: q.points,
      imageUrl: q.imageUrl
      // correctAnswers and explanation are excluded
    }))
  };
};

// Static method to update test statistics (optimized: select only needed fields)
mcqTestSchema.statics.updateStats = async function(testId) {
  const MCQTestSession = mongoose.model('MCQTestSession');
  
  const sessions = await MCQTestSession.find({ 
    testId, 
    status: 'completed' 
  }).select('score.percentage passed').lean();
  
  if (sessions.length === 0) return;
  
  const scores = sessions.map(s => s.score.percentage);
  const passedCount = sessions.filter(s => s.passed).length;
  
  const stats = {
    totalAttempts: sessions.length,
    averageScore: scores.reduce((a, b) => a + b, 0) / scores.length,
    highestScore: Math.max(...scores),
    lowestScore: Math.min(...scores),
    passRate: (passedCount / sessions.length) * 100
  };
  
  await this.findByIdAndUpdate(testId, { stats });
};

module.exports = mongoose.model('MCQTest', mcqTestSchema);

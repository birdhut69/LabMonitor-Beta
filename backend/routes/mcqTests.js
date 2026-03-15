/**
 * MCQ Test Routes
 * API endpoints for MCQ test management
 */

const express = require('express');
const router = express.Router();
const MCQTest = require('../models/MCQTest');
const MCQTestSession = require('../models/MCQTestSession');
const Device = require('../models/Device');
const Command = require('../models/Command');
const CommandService = require('../services/CommandService');
const Log = require('../models/Log');
const DeviceToken = require('../models/DeviceToken');
const { protect, restrictTo, optionalAuth } = require('../middleware/auth');
const logger = require('../utils/logger');
const { escapeRegex } = require('../utils/escapeRegex');
const jwt = require('jsonwebtoken');
const config = require('../config');
const User = require('../models/User');
const mongoose = require('mongoose');
const { generateQuestions } = require('../services/geminiQuestionGenerator');
const { publishToDevice } = require('../utils/redisPubSub');
const { signPayload } = require('../utils/signing');

/**
 * Flexible auth middleware for student/device endpoints
 * Accepts EITHER a JWT Bearer token (dashboard) OR a device token (agent)
 * Device token can be sent as:
 *   - Authorization: Bearer <deviceToken> (how agent currently sends it)
 *   - x-device-token: <deviceToken> header
 */
async function flexibleAuth(req, res, next) {
  // First try JWT auth (for dashboard users)
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7).trim();
    // If token looks like a JWT (has dots), try JWT validation
    if (token && token.includes('.')) {
      try {
        const decoded = jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
        const user = await User.findById(decoded.userId || decoded.id).select('-passwordHash');
        if (user && user.status !== 'inactive') {
          req.user = user;
          req.userId = user._id;
          return next();
        }
      } catch (e) {
        // JWT validation failed - fall through to device token check
      }
    }
    // Token doesn't have dots or JWT validation failed - try as device token
    if (token) {
      try {
        const row = await DeviceToken.findOne({ token, revoked: false }).lean().exec();
        if (row && (!row.expiresAt || row.expiresAt >= new Date())) {
          req.device = { deviceId: row.deviceId };
          req.deviceToken = token;
          return next();
        }
        // Also try matching against Device collection
        const deviceRow = await Device.findOne({
          $or: [
            { enrollmentToken: token },
            { enrollment_token: token },
            { 'enrollment.token': token },
            { 'tokens.enrollment': token }
          ]
        }).lean().exec();
        if (deviceRow) {
          req.device = { deviceId: deviceRow.deviceId || deviceRow._id?.toString() };
          req.deviceToken = token;
          return next();
        }
      } catch (e) {
        // Device token lookup failed - continue
      }
    }
  }

  // Also check x-device-token header
  const deviceTokenHeader = req.headers['x-device-token'];
  if (deviceTokenHeader) {
    try {
      const row = await DeviceToken.findOne({ token: deviceTokenHeader, revoked: false }).lean().exec();
      if (row && (!row.expiresAt || row.expiresAt >= new Date())) {
        req.device = { deviceId: row.deviceId };
        req.deviceToken = deviceTokenHeader;
        return next();
      }
    } catch (e) {
      // ignore
    }
  }

  return res.status(401).json({ success: false, error: 'Authentication required (JWT or device token)' });
}

// Middleware to check database connection
function dbNotReady(res) {
  if (mongoose.connection.readyState !== 1) {
    res.status(503).json({ success: false, error: 'Database not ready' });
    return true;
  }
  return false;
}

// ============================================================================
// Student/Device Test Endpoints (flexible auth - accepts JWT or device token)
// These MUST be defined BEFORE the admin routes with protect middleware
// because Express matches routes in order and we need flexible auth for agents
// ============================================================================

// GET /api/mcq-tests/device/:deviceId/active - Get active test for device
router.get('/device/:deviceId/active', flexibleAuth, async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    // The :deviceId param may be a MongoDB ObjectId OR a string deviceId (agent hostname).
    // MCQTestSession.deviceId is an ObjectId ref to Device, so we must resolve the
    // string deviceId to the Device's _id first.
    let mongoDeviceId = req.params.deviceId;
    
    if (!mongoose.Types.ObjectId.isValid(mongoDeviceId)) {
      // It's a string deviceId (e.g. "device_xxx" or hostname) — look up the Device
      const device = await Device.findOne({ deviceId: mongoDeviceId }).select('_id').lean();
      if (!device) {
        return res.json({ success: true, data: { hasActiveTest: false } });
      }
      mongoDeviceId = device._id;
    }
    
    const session = await MCQTestSession.getActiveSession(mongoDeviceId);
    
    if (!session || !session.testId) {
      return res.json({ success: true, data: { hasActiveTest: false } });
    }
    
    const test = session.testId;
    
    // Get student view (without answers)
    const testView = test.getStudentView();
    
    // Apply question order
    if (session.questionOrder && session.questionOrder.length > 0) {
      const orderedQuestions = session.questionOrder.map(qId => 
        testView.questions.find(q => q._id.toString() === qId.toString())
      ).filter(Boolean);
      testView.questions = orderedQuestions;
    }
    
    const timeRemaining = await session.getTimeRemaining();
    
    res.json({
      success: true,
      data: {
        hasActiveTest: true,
        test: testView,
        session: {
          _id: session._id,
          status: session.status,
          startedAt: session.startedAt,
          currentQuestionIndex: session.currentQuestionIndex,
          answeredCount: session.answers.length,
          timeRemaining,
          lockdown: session.lockdown
        }
      }
    });
  } catch (error) {
    logger.error({ error }, 'Get active test error');
    res.status(500).json({ success: false, error: 'Failed to get active test' });
  }
});

// POST /api/mcq-tests/session/:sessionId/start - Start test session (student)
router.post('/session/:sessionId/start', flexibleAuth, async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const session = await MCQTestSession.findById(req.params.sessionId)
      .populate('testId');
    
    if (!session) {
      return res.status(404).json({ success: false, error: 'Session not found' });
    }
    
    if (session.status === 'in_progress') {
      return res.json({ success: true, message: 'Session already in progress', session });
    }
    
    if (session.status !== 'pending') {
      return res.status(400).json({ 
        success: false, 
        error: 'Session cannot be started' 
      });
    }
    
    const { studentInfo, ipAddress, userAgent } = req.body;
    
    session.status = 'in_progress';
    session.startedAt = new Date();
    if (studentInfo) session.studentInfo = studentInfo;
    if (ipAddress) session.ipAddress = ipAddress;
    if (userAgent) session.userAgent = userAgent;
    
    await session.save();
    
    // Push SSE to live monitor
    const _testIdForSse = (session.testId?._id || session.testId)?.toString();
    if (_testIdForSse) notifyMcqSseSubscribers(_testIdForSse, 'session-update', { sessionId: session._id, status: 'in_progress' });
    
    res.json({ 
      success: true, 
      data: {
        session, 
        message: 'Test started',
        startedAt: session.startedAt,
        duration: session.testId?.settings?.duration
      }
    });
  } catch (error) {
    logger.error({ error }, 'Start session error');
    res.status(500).json({ success: false, error: 'Failed to start session' });
  }
});

// POST /api/mcq-tests/session/:sessionId/answer - Submit answer (student)
router.post('/session/:sessionId/answer', flexibleAuth, async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const { questionId, selectedOptions } = req.body;
    
    const session = await MCQTestSession.findById(req.params.sessionId);
    
    if (!session) {
      return res.status(404).json({ success: false, error: 'Session not found' });
    }
    
    if (session.status !== 'in_progress') {
      return res.status(400).json({ 
        success: false, 
        error: 'Session is not in progress' 
      });
    }
    
    // Check time remaining
    const timeRemaining = await session.getTimeRemaining();
    if (timeRemaining <= 0) {
      session.status = 'timed_out';
      session.completedAt = new Date();
      await session.calculateScore();
      await session.save();
      
      return res.status(400).json({ 
        success: false, 
        error: 'Time has expired',
        session
      });
    }
    
    // Update or add answer
    const existingAnswerIdx = session.answers.findIndex(
      a => a.questionId.toString() === questionId
    );
    
    const answerData = {
      questionId,
      selectedOptions: selectedOptions || [],
      answeredAt: new Date()
    };
    
    if (existingAnswerIdx >= 0) {
      session.answers[existingAnswerIdx] = answerData;
    } else {
      session.answers.push(answerData);
    }
    
    await session.save();
    
    // Push SSE update (throttled - only on every 3rd answer to reduce traffic)
    if (session.answers.length % 3 === 0 || session.answers.length === 1) {
      const _testIdForSse = (session.testId?._id || session.testId)?.toString();
      if (_testIdForSse) notifyMcqSseSubscribers(_testIdForSse, 'session-update', { sessionId: session._id, answeredCount: session.answers.length });
    }
    
    res.json({ 
      success: true, 
      data: {
        answeredCount: session.answers.length,
        timeRemaining,
        lastSaved: new Date().toISOString()
      },
      error: null
    });
  } catch (error) {
    logger.error({ error }, 'Submit answer error');
    res.status(500).json({ success: false, data: null, error: 'Failed to submit answer' });
  }
});

// POST /api/mcq-tests/session/:sessionId/sync - Bulk sync answers (student/agent)
router.post('/session/:sessionId/sync', flexibleAuth, async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const { answers, currentQuestionIndex } = req.body;
    
    const session = await MCQTestSession.findById(req.params.sessionId);
    
    if (!session) {
      return res.status(404).json({ success: false, data: null, error: 'Session not found' });
    }
    
    if (session.status !== 'in_progress' && session.status !== 'pending') {
      return res.status(400).json({ 
        success: false, 
        data: null,
        error: 'Session is not active',
        sessionStatus: session.status
      });
    }
    
    // Check time remaining
    const timeRemaining = await session.getTimeRemaining();
    if (timeRemaining <= 0 && session.status === 'in_progress') {
      session.status = 'timed_out';
      session.completedAt = new Date();
      await session.calculateScore();
      await session.save();
      
      return res.status(400).json({ 
        success: false, 
        data: null,
        error: 'Time has expired',
        session: {
          status: session.status,
          score: session.score
        }
      });
    }
    
    // Merge answers - keep the most recent for each question
    if (Array.isArray(answers)) {
      for (const incomingAnswer of answers) {
        if (!incomingAnswer.questionId) continue;
        
        const existingIdx = session.answers.findIndex(
          a => a.questionId.toString() === incomingAnswer.questionId.toString()
        );
        
        const answerData = {
          questionId: incomingAnswer.questionId,
          selectedOptions: incomingAnswer.selectedOptions || [],
          answeredAt: incomingAnswer.answeredAt ? new Date(incomingAnswer.answeredAt) : new Date()
        };
        
        if (existingIdx >= 0) {
          // Only update if incoming is newer
          const existingTime = session.answers[existingIdx].answeredAt?.getTime() || 0;
          const incomingTime = answerData.answeredAt.getTime();
          if (incomingTime >= existingTime) {
            session.answers[existingIdx] = answerData;
          }
        } else {
          session.answers.push(answerData);
        }
      }
    }
    
    // Update current question index if provided
    if (typeof currentQuestionIndex === 'number') {
      session.currentQuestionIndex = currentQuestionIndex;
    }
    
    await session.save();
    
    // Log the sync (fire-and-forget, don't block the response)
    Log.create({
      deviceId: session.deviceId,
      type: 'mcq_sync',
      message: `MCQ session synced: ${session.answers.length} answers`,
      details: { 
        sessionId: session._id, 
        answersCount: session.answers.length,
        currentQuestionIndex: session.currentQuestionIndex
      }
    }).catch(err => logger.warn('Sync log write failed', err?.message || err));
    
    res.json({ 
      success: true, 
      data: {
        answeredCount: session.answers.length,
        currentQuestionIndex: session.currentQuestionIndex,
        timeRemaining,
        status: session.status,
        lastSynced: new Date().toISOString()
      },
      error: null
    });
  } catch (error) {
    logger.error({ error }, 'Sync session error');
    res.status(500).json({ success: false, data: null, error: 'Failed to sync session' });
  }
});

// GET /api/mcq-tests/session/:sessionId/recover - Recover session state (agent)
router.get('/session/:sessionId/recover', flexibleAuth, async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const session = await MCQTestSession.findById(req.params.sessionId)
      .populate('testId');
    
    if (!session) {
      return res.status(404).json({ success: false, data: null, error: 'Session not found' });
    }
    
    // Get time remaining
    const timeRemaining = await session.getTimeRemaining();
    
    // Check if session has timed out
    if (timeRemaining <= 0 && session.status === 'in_progress') {
      session.status = 'timed_out';
      session.completedAt = new Date();
      await session.calculateScore();
      await session.save();
    }
    
    // Get test view for student
    const test = session.testId;
    const testView = test ? test.getStudentView() : null;
    
    // Apply question order if shuffled
    if (testView && session.questionOrder?.length > 0) {
      const orderedQuestions = session.questionOrder.map(qId => 
        testView.questions.find(q => q._id.toString() === qId.toString())
      ).filter(Boolean);
      testView.questions = orderedQuestions;
    }
    
    res.json({
      success: true,
      data: {
        session: {
          _id: session._id,
          status: session.status,
          startedAt: session.startedAt,
          currentQuestionIndex: session.currentQuestionIndex,
          answers: session.answers.map(a => ({
            questionId: a.questionId,
            selectedOptions: a.selectedOptions,
            answeredAt: a.answeredAt
          })),
          timeRemaining,
          lockdown: session.lockdown
        },
        test: testView,
        canResume: ['pending', 'in_progress'].includes(session.status) && timeRemaining > 0
      },
      error: null
    });
  } catch (error) {
    logger.error({ error }, 'Recover session error');
    res.status(500).json({ success: false, data: null, error: 'Failed to recover session' });
  }
});

// POST /api/mcq-tests/session/:sessionId/submit - Submit test (student)
router.post('/session/:sessionId/submit', flexibleAuth, async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const session = await MCQTestSession.findById(req.params.sessionId)
      .populate('testId');
    
    if (!session) {
      return res.status(404).json({ success: false, error: 'Session not found' });
    }
    
    if (session.status === 'completed') {
      return res.json({ success: true, message: 'Already submitted', session });
    }
    
    session.status = 'completed';
    session.completedAt = new Date();
    
    if (session.startedAt) {
      session.timeSpent = Math.floor(
        (session.completedAt.getTime() - session.startedAt.getTime()) / 1000
      );
    }
    
    await session.calculateScore();
    await session.save();
    
    // Push SSE to live monitor
    const _testIdForSse2 = (session.testId?._id || session.testId)?.toString();
    if (_testIdForSse2) notifyMcqSseSubscribers(_testIdForSse2, 'session-update', { sessionId: session._id, status: 'completed', score: session.score });
    
    // Update test statistics
    await MCQTest.updateStats(session.testId._id);
    
    // Send command to release lockdown via CommandService
    await CommandService.sendCommand(session.deviceId, 'stop_mcq_test', {
      testId: session.testId._id.toString(),
      sessionId: session._id.toString()
    }, req.user?._id);
    
    const result = {
      score: session.score,
      passed: session.passed,
      timeSpent: session.timeSpent
    };
    
    // Include correct answers if allowed
    if (session.testId.settings.showCorrectAnswers) {
      result.correctAnswers = session.testId.questions.map(q => ({
        questionId: q._id,
        correctAnswers: q.correctAnswers,
        explanation: q.explanation
      }));
    }
    
    res.json({ success: true, data: { result, session } });
  } catch (error) {
    logger.error({ error }, 'Submit test error');
    res.status(500).json({ success: false, error: 'Failed to submit test' });
  }
});

// POST /api/mcq-tests/session/:sessionId/violation - Report lockdown violation (agent)
router.post('/session/:sessionId/violation', flexibleAuth, async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    let { type, details } = req.body;
    
    // Map violation types to valid enum values
    const validTypes = ['focus_lost', 'window_switch', 'window_unfocused', 'screenshot_attempt', 'copy_paste', 'right_click', 'keyboard_shortcut', 'app_switch', 'other'];
    if (!validTypes.includes(type)) {
      // Map common variations
      const typeMap = {
        'window-unfocused': 'window_unfocused',
        'windowUnfocused': 'window_unfocused',
        'focus-lost': 'focus_lost',
        'focusLost': 'focus_lost',
        'app-switch': 'app_switch',
        'appSwitch': 'app_switch'
      };
      type = typeMap[type] || 'other';
    }
    
    // Ensure details is a string or simple object
    if (typeof details === 'object' && details !== null) {
      details = JSON.stringify(details);
    }
    
    // Use atomic $push to avoid loading/saving the full session document
    const result = await MCQTestSession.findByIdAndUpdate(
      req.params.sessionId,
      { 
        $push: { 'lockdown.violations': { type, timestamp: new Date(), details: details || '' } },
        $inc: { 'lockdown.violationCount': 1 }
      },
      { new: true, select: 'lockdown.violationCount testId deviceId' }
    ).lean();
    
    if (!result) {
      return res.status(404).json({ success: false, error: 'Session not found' });
    }
    
    // Push SSE violation alert
    const _testIdForSse3 = (result.testId?._id || result.testId)?.toString();
    if (_testIdForSse3) notifyMcqSseSubscribers(_testIdForSse3, 'session-update', { sessionId: result._id, event: 'violation', violationType: type });
    
    // Log violation (fire-and-forget)
    Log.create({
      deviceId: result.deviceId,
      type: 'mcq_violation',
      message: `MCQ Test lockdown violation: ${type}`,
      details: { sessionId: result._id, type, details }
    }).catch(err => logger.warn('Violation log write failed', err?.message || err));
    
    res.json({ 
      success: true, 
      data: { violationCount: result.lockdown.violationCount } 
    });
  } catch (error) {
    logger.error({ error }, 'Report violation error');
    res.status(500).json({ success: false, error: 'Failed to report violation' });
  }
});

// GET /api/mcq-tests/session/:sessionId/test-data - Get test + session data (agent)
// This is the preferred lookup method since the agent already has the sessionId
// from the start_mcq_test command, avoiding deviceId resolution issues.
router.get('/session/:sessionId/test-data', flexibleAuth, async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const session = await MCQTestSession.findById(req.params.sessionId)
      .populate('testId');
    
    if (!session || !session.testId) {
      return res.json({ success: true, data: { hasActiveTest: false } });
    }
    
    // Only return data for active sessions
    if (!['pending', 'in_progress'].includes(session.status)) {
      return res.json({ success: true, data: { hasActiveTest: false } });
    }
    
    const test = session.testId;
    const testView = test.getStudentView();
    
    // Apply question order
    if (session.questionOrder && session.questionOrder.length > 0) {
      const orderedQuestions = session.questionOrder.map(qId => 
        testView.questions.find(q => q._id.toString() === qId.toString())
      ).filter(Boolean);
      testView.questions = orderedQuestions;
    }
    
    const timeRemaining = await session.getTimeRemaining();
    
    res.json({
      success: true,
      data: {
        hasActiveTest: true,
        test: testView,
        session: {
          _id: session._id,
          status: session.status,
          startedAt: session.startedAt,
          currentQuestionIndex: session.currentQuestionIndex,
          answeredCount: session.answers.length,
          timeRemaining,
          lockdown: session.lockdown
        }
      }
    });
  } catch (error) {
    logger.error({ error }, 'Get session test-data error');
    res.status(500).json({ success: false, error: 'Failed to get test data' });
  }
});

// GET /api/mcq-tests/session/:sessionId/review - Get detailed results (agent/student)
router.get('/session/:sessionId/review', flexibleAuth, async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const session = await MCQTestSession.findById(req.params.sessionId)
      .populate('testId')
      .populate('deviceId', 'name ip').lean();
    
    if (!session) {
      return res.status(404).json({ success: false, error: 'Session not found' });
    }
    
    const test = session.testId;
    const showCorrectAnswers = test.settings?.showCorrectAnswers !== false;
    const showResults = test.settings?.showResults !== false;
    
    // Build question-wise review data
    const questionReview = test.questions.map((question, index) => {
      // Find student's answer for this question
      const studentAnswer = session.answers.find(
        a => a.questionId.toString() === question._id.toString()
      );
      
      const selectedOptions = studentAnswer?.selectedOptions || [];
      const isCorrect = studentAnswer?.isCorrect || false;
      const pointsEarned = studentAnswer?.pointsEarned || 0;
      
      // Map options with selected state
      const options = question.options.map(opt => ({
        id: opt.id,
        text: opt.text,
        isSelected: selectedOptions.includes(opt.id),
        isCorrect: showCorrectAnswers ? question.correctAnswers.includes(opt.id) : undefined
      }));
      
      return {
        index: index + 1,
        questionId: question._id,
        questionText: question.questionText,
        imageUrl: question.imageUrl,
        type: question.type,
        points: question.points || 1,
        pointsEarned,
        isCorrect,
        isAnswered: selectedOptions.length > 0,
        selectedOptions,
        options,
        correctAnswers: showCorrectAnswers ? question.correctAnswers : undefined,
        explanation: showCorrectAnswers ? question.explanation : undefined
      };
    });
    
    // Summary stats
    const summary = {
      testTitle: test.title,
      testDescription: test.description,
      studentName: session.studentInfo?.name || 'Unknown',
      studentRollNumber: session.studentInfo?.rollNumber,
      studentEmail: session.studentInfo?.email,
      deviceName: session.deviceName || session.deviceId?.name,
      score: session.score,
      passed: session.passed,
      passingScore: test.settings?.passingScore || 50,
      timeSpent: session.timeSpent,
      timeLimitMinutes: test.settings?.timeLimitMinutes,
      startedAt: session.startedAt,
      completedAt: session.completedAt,
      totalQuestions: test.questions.length,
      answeredCount: session.answers.filter(a => a.selectedOptions.length > 0).length,
      correctCount: session.score?.correct || 0,
      wrongCount: session.score?.wrong || 0,
      unansweredCount: session.score?.unanswered || 0,
      violationCount: session.lockdown?.violationCount || 0,
      showCorrectAnswers,
      showResults
    };
    
    res.json({ 
      success: true, 
      data: {
        summary,
        questions: questionReview
      }
    });
  } catch (error) {
    logger.error({ error }, 'Get session review error');
    res.status(500).json({ success: false, error: 'Failed to get session review' });
  }
});

// POST /api/mcq-tests/session/:sessionId/student-info - Update student info (agent)
router.post('/session/:sessionId/student-info', flexibleAuth, async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    // Accept both direct fields and nested studentInfo object
    const studentInfo = req.body.studentInfo || req.body;
    const { name, rollNumber, email } = studentInfo;
    
    if (!name) {
      return res.status(400).json({ success: false, error: 'Student name is required' });
    }
    
    const session = await MCQTestSession.findById(req.params.sessionId);
    if (!session) {
      return res.status(404).json({ success: false, error: 'Session not found' });
    }
    
    session.studentInfo = { 
      name: name || '', 
      rollNumber: rollNumber || '', 
      email: email || '' 
    };
    await session.save();
    
    logger.info({ sessionId: req.params.sessionId, studentInfo: session.studentInfo }, 'Student info updated');
    
    res.json({ success: true, data: { message: 'Student info updated', studentInfo: session.studentInfo } });
    
  } catch (error) {
    logger.error({ error }, 'Update student info error');
    res.status(500).json({ success: false, error: 'Failed to update student info' });
  }
});

// ============================================================================
// SSE Stream for live MCQ test status (must be BEFORE router.use(protect))
// EventSource cannot send custom headers, so auth via ?token= query param
// ============================================================================
const MAX_MCQ_SSE_SUBSCRIBERS_PER_TEST = 100;
const _mcqSseSubscribers = new Map(); // testId -> Set<res>

router.get('/:id/stream', (req, res) => {
  const token = req.query.token;
  if (token) {
    try {
      jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
    } catch (err) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
  } else {
    return res.status(401).json({ error: 'Authentication required. Pass ?token=JWT' });
  }

  const testId = req.params.id;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (res.flushHeaders) res.flushHeaders();
  try { if (req.socket && typeof req.socket.setTimeout === 'function') req.socket.setTimeout(0); } catch (e) {}
  try { res.write('retry: 10000\n\n'); } catch (e) {}

  if (!_mcqSseSubscribers.has(testId)) _mcqSseSubscribers.set(testId, new Set());
  const testSubs = _mcqSseSubscribers.get(testId);
  if (testSubs.size >= MAX_MCQ_SSE_SUBSCRIBERS_PER_TEST) {
    return res.status(503).json({ error: 'Too many subscribers for this test' });
  }
  testSubs.add(res);

  req.on('close', () => {
    const subs = _mcqSseSubscribers.get(testId);
    if (subs) { subs.delete(res); if (subs.size === 0) _mcqSseSubscribers.delete(testId); }
    try { res.end(); } catch (_) {}
  });
});

// Helper: push SSE event to all subscribers for a test
function notifyMcqSseSubscribers(testId, event, data) {
  const subs = _mcqSseSubscribers.get(testId);
  if (!subs || subs.size === 0) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of subs) {
    try { res.write(payload); } catch (e) { subs.delete(res); }
  }
}

// ============================================================================
// Admin routes below - require JWT authentication
// ============================================================================
router.use(protect);

// ============================================================================
// MCQ Test CRUD Operations
// ============================================================================

// GET /api/mcq-tests - List all tests
router.get('/', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const { status, limit = 50, page = 1 } = req.query;
    const filter = {};
    
    if (req.user?.organizationId) {
      filter.organizationId = req.user.organizationId;
    }
    
    if (status) {
      filter.status = status;
    }
    
    const tests = await MCQTest.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(parseInt(limit))
      .populate('createdBy', 'username email')
      .select('-questions.correctAnswers -questions.explanation').lean();
    
    const total = await MCQTest.countDocuments(filter);
    
    res.json({
      success: true,
      data: {
        tests,
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          total,
          pages: Math.ceil(total / limit)
        }
      },
      error: null
    });
  } catch (error) {
    logger.error({ error }, 'List MCQ tests error');
    res.status(500).json({ success: false, data: null, error: 'Failed to list tests' });
  }
});

// GET /api/mcq-tests/:id - Get test details
router.get('/:id', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const test = await MCQTest.findById(req.params.id)
      .populate('createdBy', 'username email')
      .populate('assignedDevices', 'name ip isOnline')
      .populate('assignedLabs', 'name').lean();
    
    if (!test) {
      return res.status(404).json({ success: false, data: null, error: 'Test not found' });
    }
    
    res.json({ success: true, data: { test }, error: null });
  } catch (error) {
    logger.error({ error }, 'Get MCQ test error');
    res.status(500).json({ success: false, data: null, error: 'Failed to get test' });
  }
});

// POST /api/mcq-tests - Create new test
router.post('/', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const { title, description, subject, questions, settings, schedule } = req.body;
    
    if (!title) {
      return res.status(400).json({ success: false, data: null, error: 'Title is required' });
    }
    
    if (!questions || questions.length === 0) {
      return res.status(400).json({ success: false, data: null, error: 'At least one question is required' });
    }
    
    // Validate questions
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      if (!q.questionText) {
        return res.status(400).json({ 
          success: false, 
          error: `Question ${i + 1} is missing question text` 
        });
      }
      if (!q.options || q.options.length < 2) {
        return res.status(400).json({ 
          success: false, 
          error: `Question ${i + 1} must have at least 2 options` 
        });
      }
      if (!q.correctAnswers || q.correctAnswers.length === 0) {
        return res.status(400).json({ 
          success: false, 
          error: `Question ${i + 1} must have at least one correct answer` 
        });
      }
      
      // Ensure each option has an ID
      q.options = q.options.map((opt, idx) => ({
        id: opt.id || `opt_${idx}`,
        text: opt.text
      }));
      
      // Remove any client-generated _id to let MongoDB create proper ObjectIds
      delete q._id;
    }
    
    const test = new MCQTest({
      title,
      description,
      subject,
      questions,
      settings: {
        duration: settings?.duration || 30,
        shuffleQuestions: settings?.shuffleQuestions || false,
        shuffleOptions: settings?.shuffleOptions || false,
        showResults: settings?.showResults !== false,
        showCorrectAnswers: settings?.showCorrectAnswers || false,
        allowReview: settings?.allowReview !== false,
        passingScore: settings?.passingScore || 50,
        maxAttempts: settings?.maxAttempts || 1,
        lockdownMode: settings?.lockdownMode !== false
      },
      schedule,
      createdBy: req.user?._id,
      organizationId: req.user?.organizationId,
      status: 'draft'
    });
    
    await test.save();
    
    await Log.create({
      type: 'mcq_test',
      message: `MCQ Test created: ${title}`,
      details: { testId: test._id, questionCount: questions.length }
    });
    
    res.status(201).json({ success: true, data: { test }, error: null });
  } catch (error) {
    logger.error({ error }, 'Create MCQ test error');
    res.status(500).json({ success: false, error: 'Failed to create test' });
  }
});

// PUT /api/mcq-tests/:id - Update test
router.put('/:id', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const test = await MCQTest.findById(req.params.id);
    
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    // Don't allow editing active tests
    if (test.status === 'active') {
      return res.status(400).json({ 
        success: false, 
        error: 'Cannot edit an active test' 
      });
    }
    
    const { title, description, subject, questions, settings, schedule, status } = req.body;
    
    if (title) test.title = title;
    if (description !== undefined) test.description = description;
    if (subject !== undefined) test.subject = subject;
    if (questions) test.questions = questions;
    if (settings) test.settings = { ...test.settings, ...settings };
    if (schedule) test.schedule = { ...test.schedule, ...schedule };
    if (status) test.status = status;
    
    await test.save();
    
    res.json({ success: true, data: { test }, error: null });
  } catch (error) {
    logger.error({ error }, 'Update MCQ test error');
    res.status(500).json({ success: false, error: 'Failed to update test' });
  }
});

// DELETE /api/mcq-tests/:id - Delete test
router.delete('/:id', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const test = await MCQTest.findById(req.params.id).lean();
    
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    // Check for active sessions
    const activeSessions = await MCQTestSession.countDocuments({
      testId: test._id,
      status: { $in: ['pending', 'in_progress'] }
    });
    
    if (activeSessions > 0) {
      return res.status(400).json({ 
        success: false, 
        error: 'Cannot delete test with active sessions' 
      });
    }
    
    await MCQTest.findByIdAndDelete(req.params.id);
    await MCQTestSession.deleteMany({ testId: req.params.id });
    
    res.json({ success: true, data: { message: 'Test deleted successfully' }, error: null });
  } catch (error) {
    logger.error({ error }, 'Delete MCQ test error');
    res.status(500).json({ success: false, error: 'Failed to delete test' });
  }
});

// ============================================================================
// Test Assignment & Distribution
// ============================================================================

// POST /api/mcq-tests/:id/publish - Publish test
router.post('/:id/publish', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const test = await MCQTest.findById(req.params.id);
    
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    if (test.questions.length === 0) {
      return res.status(400).json({ 
        success: false, 
        error: 'Cannot publish test without questions' 
      });
    }
    
    test.status = 'published';
    await test.save();
    
    res.json({ success: true, data: { test }, error: null, message: 'Test published successfully' });
  } catch (error) {
    logger.error({ error }, 'Publish MCQ test error');
    res.status(500).json({ success: false, error: 'Failed to publish test' });
  }
});

// POST /api/mcq-tests/:id/assign - Assign test to devices
router.post('/:id/assign', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const { deviceIds, labIds, startImmediately = true } = req.body;
    
    const test = await MCQTest.findById(req.params.id);
    
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    if (test.status === 'draft') {
      return res.status(400).json({ 
        success: false, 
        error: 'Cannot assign a draft test. Please publish first.' 
      });
    }
    
    // Get target devices with organization scoping for multi-tenancy
    let targetDevices = [];
    
    // Build base query for organization scoping
    const orgQuery = {};
    if (req.user && req.user.organizationId && req.user.role !== 'superadmin') {
      orgQuery.organizationId = req.user.organizationId;
    }
    
    if (deviceIds && deviceIds.length > 0) {
      targetDevices = await Device.find({ _id: { $in: deviceIds }, ...orgQuery }).lean();
    }
    
    if (labIds && labIds.length > 0) {
      const labDevices = await Device.find({ lab: { $in: labIds }, ...orgQuery }).lean();
      targetDevices = [...targetDevices, ...labDevices];
    }
    
    // Remove duplicates
    const deviceMap = new Map();
    targetDevices.forEach(d => deviceMap.set(d._id.toString(), d));
    targetDevices = Array.from(deviceMap.values());
    
    if (targetDevices.length === 0) {
      return res.status(400).json({ 
        success: false, 
        error: 'No devices found to assign' 
      });
    }
    
    // Update test with assigned devices
    test.assignedDevices = targetDevices.map(d => d._id);
    if (startImmediately) {
      test.status = 'active';
    }
    await test.save();
    
    // Create sessions and send commands to devices
    const results = {
      success: [],
      failed: []
    };
    
    for (const device of targetDevices) {
      try {
        // Check if device already has an active session for this test
        const existingSession = await MCQTestSession.findOne({
          testId: test._id,
          deviceId: device._id,
          status: { $in: ['pending', 'in_progress'] }
        }).lean();
        
        if (existingSession) {
          results.failed.push({
            deviceId: device._id,
            deviceName: device.name,
            error: 'Device already has an active session for this test'
          });
          continue;
        }
        
        // Create test session
        const session = new MCQTestSession({
          testId: test._id,
          deviceId: device._id,
          deviceName: device.name,
          status: 'pending',
          organizationId: test.organizationId,
          lockdown: {
            enabled: test.settings.lockdownMode
          }
        });
        
        // Shuffle questions if enabled
        if (test.settings.shuffleQuestions) {
          const questionIds = test.questions.map(q => q._id);
          session.questionOrder = shuffleArray(questionIds);
        } else {
          session.questionOrder = test.questions.map(q => q._id);
        }
        
        await session.save();
        
        // Send command to device to start MCQ test
        if (device.isOnline) {
          await CommandService.sendCommand(device._id, 'start_mcq_test', {
            testId: test._id.toString(),
            sessionId: session._id.toString(),
            testTitle: test.title,
            duration: test.settings.duration,
            questionCount: test.questions.length,
            lockdownMode: test.settings.lockdownMode
          }, req.user?._id);
        }
        
        results.success.push({
          deviceId: device._id,
          deviceName: device.name,
          sessionId: session._id
        });
        
      } catch (err) {
        results.failed.push({
          deviceId: device._id,
          deviceName: device.name,
          error: err.message
        });
      }
    }
    
    await Log.create({
      type: 'mcq_test',
      message: `MCQ Test assigned: ${test.title}`,
      details: { 
        testId: test._id, 
        successCount: results.success.length,
        failedCount: results.failed.length
      }
    });
    
    res.json({
      success: true,
      data: {
        results,
        message: `Test assigned to ${results.success.length} devices`
      }
    });
  } catch (error) {
    logger.error({ error }, 'Assign MCQ test error');
    res.status(500).json({ success: false, error: 'Failed to assign test' });
  }
});

// POST /api/mcq-tests/:id/stop - Stop test for all devices
router.post('/:id/stop', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const test = await MCQTest.findById(req.params.id);
    
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    // End all active sessions
    const activeSessions = await MCQTestSession.find({
      testId: test._id,
      status: { $in: ['pending', 'in_progress'] }
    });
    
    for (const session of activeSessions) {
      session.status = 'completed';
      session.completedAt = new Date();
      if (session.startedAt) {
        session.timeSpent = Math.floor((Date.now() - session.startedAt.getTime()) / 1000);
      }
      await session.calculateScore();
      await session.save();
      
      // Send stop command to device via CommandService
      await CommandService.sendCommand(session.deviceId, 'stop_mcq_test', {
        testId: test._id.toString(),
        sessionId: session._id.toString()
      }, req.user?._id);
    }
    
    test.status = 'completed';
    await test.save();
    await MCQTest.updateStats(test._id);
    
    res.json({ 
      success: true, 
      data: { message: `Test stopped. ${activeSessions.length} sessions ended.` } 
    });
  } catch (error) {
    logger.error({ error }, 'Stop MCQ test error');
    res.status(500).json({ success: false, error: 'Failed to stop test' });
  }
});

// POST /api/mcq-tests/:id/stop - Stop test for all devices
router.post('/:id/stop', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const test = await MCQTest.findById(req.params.id);
    
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    // End all active sessions
    const activeSessions = await MCQTestSession.find({
      testId: test._id,
      status: { $in: ['pending', 'in_progress'] }
    });
    
    for (const session of activeSessions) {
      session.status = 'completed';
      session.completedAt = new Date();
      if (session.startedAt) {
        session.timeSpent = Math.floor((Date.now() - session.startedAt.getTime()) / 1000);
      }
      await session.calculateScore();
      await session.save();
      
      // Send stop command to device via CommandService
      await CommandService.sendCommand(session.deviceId, 'stop_mcq_test', {
        testId: test._id.toString(),
        sessionId: session._id.toString()
      }, req.user?._id);
    }
    
    test.status = 'completed';
    await test.save();
    await MCQTest.updateStats(test._id);
    
    res.json({ 
      success: true, 
      data: { message: `Test stopped. ${activeSessions.length} sessions ended.` } 
    });
  } catch (error) {
    logger.error({ error }, 'Stop MCQ test error');
    res.status(500).json({ success: false, error: 'Failed to stop test' });
  }
});

// POST /api/mcq-tests/kill-all - Force-kill all MCQ tests and windows on specified devices
router.post('/kill-all', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const { deviceIds, lab } = req.body;
    
    // Build device query
    const deviceQuery = {};
    if (req.user && req.user.organizationId && req.user.role !== 'superadmin') {
      deviceQuery.organizationId = req.user.organizationId;
    }
    
    let targetDevices;
    if (deviceIds && Array.isArray(deviceIds) && deviceIds.length > 0) {
      targetDevices = await Device.find({ _id: { $in: deviceIds }, ...deviceQuery, isOnline: true }).lean();
    } else if (lab) {
      targetDevices = await Device.find({ lab, ...deviceQuery, isOnline: true }).lean();
    } else {
      // Kill all online devices
      targetDevices = await Device.find({ ...deviceQuery, isOnline: true }).lean();
    }
    
    // Force-complete all pending/in_progress sessions
    const activeSessions = await MCQTestSession.find({
      status: { $in: ['pending', 'in_progress'] }
    });
    
    for (const session of activeSessions) {
      session.status = 'completed';
      session.completedAt = new Date();
      if (session.startedAt) {
        session.timeSpent = Math.floor((Date.now() - session.startedAt.getTime()) / 1000);
      }
      try { await session.calculateScore(); } catch (e) {}
      await session.save();
    }
    
    // Bulk-insert kill_all_mcq commands for all targeted devices (much faster than sequential)
    const now = new Date();
    const bulkDocs = targetDevices.map(d => ({
      deviceId: d._id,
      command: 'kill_all_mcq',
      params: {},
      status: 'pending',
      attempts: 0,
      createdAt: now
    }));
    let sentCount = 0;
    if (bulkDocs.length > 0) {
      const inserted = await Command.insertMany(bulkDocs, { ordered: false }).catch(err => {
        logger.error({ error: err }, 'Bulk insert kill_all_mcq commands failed');
        return [];
      });
      sentCount = inserted.length;

      // Publish to each device via Redis/WebSocket in parallel
      const signingKey = config.agent && config.agent.signingKey;
      const publishPromises = inserted.map(cmd => {
        const payload = {
          type: 'command',
          id: cmd._id,
          command: cmd.command,
          params: cmd.params,
          createdAt: cmd.createdAt
        };
        try {
          if (signingKey) {
            const sig = signPayload(payload, signingKey);
            if (sig && sig.signature) {
              payload._signature = sig.signature;
              payload._signedAt = sig.ts;
              payload._sigAlgo = 'HMAC-SHA256';
            }
          }
        } catch (_) {}
        return publishToDevice(String(cmd.deviceId), payload).catch(err => {
          logger.warn({ deviceId: cmd.deviceId, error: err.message }, 'Failed to publish kill_all_mcq');
        });
      });
      await Promise.allSettled(publishPromises);
    }
    
    logger.info({ sentCount, sessionsEnded: activeSessions.length }, 'kill-all MCQ command sent (bulk)');
    
    res.json({
      success: true,
      data: {
        message: `Kill-all MCQ sent to ${sentCount} devices. ${activeSessions.length} sessions force-completed.`,
        sentCount,
        sessionsEnded: activeSessions.length
      }
    });
  } catch (error) {
    logger.error({ error }, 'Kill all MCQ error');
    res.status(500).json({ success: false, error: 'Failed to kill all MCQ tests' });
  }
});

// (Student/device endpoints moved above router.use(protect) for flexible auth)

// ============================================================================
// Results & Analytics
// ============================================================================

// GET /api/mcq-tests/:id/results - Get test results
router.get('/:id/results', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const test = await MCQTest.findById(req.params.id).lean();
    
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    const sessions = await MCQTestSession.find({ testId: req.params.id })
      .sort({ completedAt: -1 })
      .populate('deviceId', 'name ip').lean();
    
    res.json({
      success: true,
      data: {
        test: {
          _id: test._id,
          title: test.title,
          stats: test.stats,
          questionCount: test.questions.length
        },
        sessions: sessions.map(s => ({
          _id: s._id,
          deviceId: s.deviceId?._id || s.deviceId,
          deviceName: s.deviceName || s.deviceId?.name,
          studentInfo: s.studentInfo,
          status: s.status,
          score: s.score,
          passed: s.passed,
          timeSpent: s.timeSpent,
          startedAt: s.startedAt,
          completedAt: s.completedAt,
          violationCount: s.lockdown.violationCount
        }))
      }
    });
  } catch (error) {
    logger.error({ error }, 'Get results error');
    res.status(500).json({ success: false, error: 'Failed to get results' });
  }
});

// GET /api/mcq-tests/session/:sessionId/details - Get detailed session result
router.get('/session/:sessionId/details', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const session = await MCQTestSession.findById(req.params.sessionId)
      .populate('testId')
      .populate('deviceId', 'name ip').lean();
    
    if (!session) {
      return res.status(404).json({ success: false, error: 'Session not found' });
    }
    
    res.json({ success: true, data: { session } });
  } catch (error) {
    logger.error({ error }, 'Get session details error');
    res.status(500).json({ success: false, error: 'Failed to get session details' });
  }
});

// (session/:sessionId/review moved to flexible auth section above)

// Helper function to shuffle array
function shuffleArray(array) {
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

// ============================================================================
// Export & Analytics Endpoints
// ============================================================================

// GET /api/mcq-tests/:id/export - Export test results to CSV/Excel format
router.get('/:id/export', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const { format = 'csv' } = req.query;
    
    const test = await MCQTest.findById(req.params.id).lean();
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    const sessions = await MCQTestSession.find({ testId: req.params.id })
      .sort({ completedAt: -1 })
      .populate('deviceId', 'name ip lab').lean();
    
    // Build CSV/Excel data
    const headers = [
      'Device Name',
      'Student Name',
      'Roll Number',
      'Lab',
      'Status',
      'Score (%)',
      'Correct',
      'Wrong',
      'Unanswered',
      'Total Questions',
      'Time Spent (min)',
      'Violations',
      'Started At',
      'Completed At',
      'Passed'
    ];
    
    const rows = sessions.map(s => [
      s.deviceName || s.deviceId?.name || 'Unknown',
      s.studentInfo?.name || '-',
      s.studentInfo?.rollNumber || '-',
      s.deviceId?.lab || '-',
      s.status,
      s.score?.percentage?.toFixed(2) || '0',
      s.score?.correct || 0,
      s.score?.wrong || 0,
      s.score?.unanswered || 0,
      s.score?.total || test.questions.length,
      s.timeSpent ? (s.timeSpent / 60).toFixed(2) : '-',
      s.lockdown?.violationCount || 0,
      s.startedAt ? new Date(s.startedAt).toLocaleString() : '-',
      s.completedAt ? new Date(s.completedAt).toLocaleString() : '-',
      s.passed ? 'Yes' : 'No'
    ]);
    
    if (format === 'json') {
      return res.json({
        success: true,
        data: {
          testTitle: test.title,
          exportedAt: new Date().toISOString(),
          headers,
          rows,
          summary: {
            totalSessions: sessions.length,
            completed: sessions.filter(s => s.status === 'completed').length,
            passed: sessions.filter(s => s.passed).length,
            failed: sessions.filter(s => s.status === 'completed' && !s.passed).length,
            averageScore: sessions.length > 0 
              ? sessions.reduce((acc, s) => acc + (s.score?.percentage || 0), 0) / sessions.length 
              : 0,
            averageTimeSpent: sessions.filter(s => s.timeSpent).length > 0
              ? sessions.reduce((acc, s) => acc + (s.timeSpent || 0), 0) / sessions.filter(s => s.timeSpent).length / 60
              : 0
          }
        }
      });
    }
    
    // Generate CSV
    const escapeCSV = (val) => {
      if (val === null || val === undefined) return '';
      const str = String(val);
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };
    
    let csv = headers.map(escapeCSV).join(',') + '\n';
    rows.forEach(row => {
      csv += row.map(escapeCSV).join(',') + '\n';
    });
    
    // Add summary at the end
    csv += '\n';
    csv += `Test Title,${escapeCSV(test.title)}\n`;
    csv += `Exported At,${new Date().toLocaleString()}\n`;
    csv += `Total Sessions,${sessions.length}\n`;
    csv += `Passed,${sessions.filter(s => s.passed).length}\n`;
    csv += `Failed,${sessions.filter(s => s.status === 'completed' && !s.passed).length}\n`;
    csv += `Average Score,${sessions.length > 0 ? (sessions.reduce((acc, s) => acc + (s.score?.percentage || 0), 0) / sessions.length).toFixed(2) : 0}%\n`;
    
    const filename = `${test.title.replace(/[^a-z0-9]/gi, '_')}_results_${new Date().toISOString().split('T')[0]}.csv`;
    
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
    
  } catch (error) {
    logger.error({ error }, 'Export results error');
    res.status(500).json({ success: false, error: 'Failed to export results' });
  }
});

// GET /api/mcq-tests/:id/analytics - Get detailed analytics for a test
router.get('/:id/analytics', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const test = await MCQTest.findById(req.params.id).lean();
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    // Refresh test stats before getting analytics
    await MCQTest.updateStats(req.params.id);
    
    // Reload test with updated stats
    const updatedTest = await MCQTest.findById(req.params.id).lean();
    
    const sessions = await MCQTestSession.find({ 
      testId: req.params.id,
      status: 'completed'
    }).populate('deviceId', 'name ip lab').lean();
    
    // Calculate question-wise analytics
    const questionAnalytics = test.questions.map((q, idx) => {
      let correct = 0;
      let wrong = 0;
      let unanswered = 0;
      const optionCounts = {};
      
      q.options.forEach(opt => {
        optionCounts[opt.id] = 0;
      });
      
      sessions.forEach(session => {
        const answer = session.answers.find(a => a.questionId?.toString() === q._id?.toString());
        if (!answer || !answer.selectedOptions || answer.selectedOptions.length === 0) {
          unanswered++;
        } else {
          answer.selectedOptions.forEach(optId => {
            if (optionCounts[optId] !== undefined) {
              optionCounts[optId]++;
            }
          });
          if (answer.isCorrect) {
            correct++;
          } else {
            wrong++;
          }
        }
      });
      
      const total = sessions.length;
      return {
        questionNumber: idx + 1,
        questionText: q.questionText.substring(0, 100) + (q.questionText.length > 100 ? '...' : ''),
        type: q.type,
        points: q.points,
        correctAnswers: q.correctAnswers,
        stats: {
          correct,
          wrong,
          unanswered,
          correctPercentage: total > 0 ? (correct / total * 100).toFixed(1) : 0,
          difficulty: total > 0 ? (correct / total < 0.3 ? 'Hard' : correct / total < 0.7 ? 'Medium' : 'Easy') : 'N/A'
        },
        optionDistribution: q.options.map(opt => ({
          id: opt.id,
          text: opt.text.substring(0, 50) + (opt.text.length > 50 ? '...' : ''),
          count: optionCounts[opt.id] || 0,
          percentage: total > 0 ? ((optionCounts[opt.id] || 0) / total * 100).toFixed(1) : 0,
          isCorrect: q.correctAnswers.includes(opt.id)
        }))
      };
    });
    
    // Score distribution
    const scoreRanges = [
      { label: '0-20%', min: 0, max: 20, count: 0 },
      { label: '21-40%', min: 21, max: 40, count: 0 },
      { label: '41-60%', min: 41, max: 60, count: 0 },
      { label: '61-80%', min: 61, max: 80, count: 0 },
      { label: '81-100%', min: 81, max: 100, count: 0 }
    ];
    
    sessions.forEach(s => {
      const pct = s.score?.percentage || 0;
      const range = scoreRanges.find(r => pct >= r.min && pct <= r.max);
      if (range) range.count++;
    });
    
    // Time distribution (in minutes)
    const timeRanges = [
      { label: '< 5 min', max: 5, count: 0 },
      { label: '5-15 min', min: 5, max: 15, count: 0 },
      { label: '15-30 min', min: 15, max: 30, count: 0 },
      { label: '30-45 min', min: 30, max: 45, count: 0 },
      { label: '> 45 min', min: 45, count: 0 }
    ];
    
    sessions.forEach(s => {
      const mins = (s.timeSpent || 0) / 60;
      for (const range of timeRanges) {
        const minOk = range.min === undefined || mins >= range.min;
        const maxOk = range.max === undefined || mins < range.max;
        if (minOk && maxOk) {
          range.count++;
          break;
        }
      }
    });
    
    // Lab-wise performance
    const labPerformance = {};
    sessions.forEach(s => {
      const lab = s.deviceId?.lab || 'Unknown';
      if (!labPerformance[lab]) {
        labPerformance[lab] = { total: 0, passed: 0, totalScore: 0 };
      }
      labPerformance[lab].total++;
      if (s.passed) labPerformance[lab].passed++;
      labPerformance[lab].totalScore += (s.score?.percentage || 0);
    });
    
    const labStats = Object.entries(labPerformance).map(([lab, data]) => ({
      lab,
      totalStudents: data.total,
      passed: data.passed,
      failed: data.total - data.passed,
      passRate: data.total > 0 ? (data.passed / data.total * 100).toFixed(1) : 0,
      averageScore: data.total > 0 ? (data.totalScore / data.total).toFixed(1) : 0
    }));
    
    // Top performers
    const topPerformers = [...sessions]
      .sort((a, b) => (b.score?.percentage || 0) - (a.score?.percentage || 0))
      .slice(0, 10)
      .map(s => ({
        deviceName: s.deviceName || s.deviceId?.name,
        studentName: s.studentInfo?.name || '-',
        rollNumber: s.studentInfo?.rollNumber || '-',
        score: s.score?.percentage?.toFixed(1) || 0,
        timeSpent: s.timeSpent ? Math.round(s.timeSpent / 60) : 0
      }));
    
    // Summary stats
    const completedSessions = sessions.filter(s => s.status === 'completed');
    const summary = {
      totalAssigned: sessions.length,
      completed: completedSessions.length,
      inProgress: sessions.filter(s => s.status === 'in_progress').length,
      passed: sessions.filter(s => s.passed).length,
      failed: completedSessions.filter(s => !s.passed).length,
      passRate: completedSessions.length > 0 
        ? (sessions.filter(s => s.passed).length / completedSessions.length * 100).toFixed(1) 
        : 0,
      averageScore: completedSessions.length > 0
        ? (completedSessions.reduce((acc, s) => acc + (s.score?.percentage || 0), 0) / completedSessions.length).toFixed(1)
        : 0,
      highestScore: completedSessions.length > 0
        ? Math.max(...completedSessions.map(s => s.score?.percentage || 0)).toFixed(1)
        : 0,
      lowestScore: completedSessions.length > 0
        ? Math.min(...completedSessions.map(s => s.score?.percentage || 0)).toFixed(1)
        : 0,
      averageTimeSpent: completedSessions.filter(s => s.timeSpent).length > 0
        ? (completedSessions.reduce((acc, s) => acc + (s.timeSpent || 0), 0) / completedSessions.filter(s => s.timeSpent).length / 60).toFixed(1)
        : 0,
      totalViolations: sessions.reduce((acc, s) => acc + (s.lockdown?.violationCount || 0), 0)
    };
    
    res.json({
      success: true,
      data: {
        test: {
          _id: updatedTest._id,
          title: updatedTest.title,
          subject: updatedTest.subject,
          questionCount: updatedTest.questions.length,
          duration: updatedTest.settings.duration,
          passingScore: updatedTest.settings.passingScore,
          stats: updatedTest.stats
        },
        summary,
        scoreDistribution: scoreRanges,
        timeDistribution: timeRanges,
        questionAnalytics,
        labStats,
        topPerformers,
        lastUpdated: new Date().toISOString()
      }
    });
    
  } catch (error) {
    logger.error({ error }, 'Get analytics error');
    res.status(500).json({ success: false, error: 'Failed to get analytics' });
  }
});

// GET /api/mcq-tests/:id/question-analysis - Get individual question analysis
router.get('/:id/question-analysis/:questionIndex', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const { questionIndex } = req.params;
    const idx = parseInt(questionIndex);
    
    const test = await MCQTest.findById(req.params.id).lean();
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    if (idx < 0 || idx >= test.questions.length) {
      return res.status(400).json({ success: false, error: 'Invalid question index' });
    }
    
    const question = test.questions[idx];
    
    const sessions = await MCQTestSession.find({ 
      testId: req.params.id,
      status: 'completed'
    }).populate('deviceId', 'name lab').lean();
    
    const responses = [];
    let correct = 0, wrong = 0, unanswered = 0;
    const optionCounts = {};
    
    question.options.forEach(opt => {
      optionCounts[opt.id] = 0;
    });
    
    sessions.forEach(session => {
      const answer = session.answers.find(a => a.questionId?.toString() === question._id?.toString());
      const response = {
        deviceName: session.deviceName || session.deviceId?.name,
        studentName: session.studentInfo?.name || '-',
        lab: session.deviceId?.lab || '-',
        selectedOptions: [],
        isCorrect: false,
        timeSpent: answer?.timeSpent || 0
      };
      
      if (!answer || !answer.selectedOptions || answer.selectedOptions.length === 0) {
        unanswered++;
        response.status = 'unanswered';
      } else {
        response.selectedOptions = answer.selectedOptions;
        response.isCorrect = answer.isCorrect;
        response.status = answer.isCorrect ? 'correct' : 'wrong';
        
        answer.selectedOptions.forEach(optId => {
          if (optionCounts[optId] !== undefined) {
            optionCounts[optId]++;
          }
        });
        
        if (answer.isCorrect) {
          correct++;
        } else {
          wrong++;
        }
      }
      
      responses.push(response);
    });
    
    res.json({
      success: true,
      data: {
        question: {
          index: idx,
          questionText: question.questionText,
          type: question.type,
          points: question.points,
          options: question.options,
          correctAnswers: question.correctAnswers,
          explanation: question.explanation
        },
        stats: {
          total: sessions.length,
          correct,
          wrong,
          unanswered,
          correctPercentage: sessions.length > 0 ? (correct / sessions.length * 100).toFixed(1) : 0,
          difficulty: sessions.length > 0 
            ? (correct / sessions.length < 0.3 ? 'Hard' : correct / sessions.length < 0.7 ? 'Medium' : 'Easy') 
            : 'N/A'
        },
        optionDistribution: question.options.map(opt => ({
          id: opt.id,
          text: opt.text,
          count: optionCounts[opt.id] || 0,
          percentage: sessions.length > 0 ? ((optionCounts[opt.id] || 0) / sessions.length * 100).toFixed(1) : 0,
          isCorrect: question.correctAnswers.includes(opt.id)
        })),
        responses
      }
    });
    
  } catch (error) {
    logger.error({ error }, 'Get question analysis error');
    res.status(500).json({ success: false, error: 'Failed to get question analysis' });
  }
});

// POST /api/mcq-tests/:id/retest - Allow retesting for specific devices
router.post('/:id/retest', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const { deviceIds } = req.body;
    
    if (!deviceIds || deviceIds.length === 0) {
      return res.status(400).json({ success: false, error: 'No devices specified' });
    }
    
    const test = await MCQTest.findById(req.params.id).lean();
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    // Delete existing sessions for these devices
    await MCQTestSession.deleteMany({
      testId: req.params.id,
      deviceId: { $in: deviceIds }
    });
    
    // Build query for organization scoping
    const orgQuery = {};
    if (req.user && req.user.organizationId && req.user.role !== 'superadmin') {
      orgQuery.organizationId = req.user.organizationId;
    }
    
    const devices = await Device.find({ _id: { $in: deviceIds }, ...orgQuery }).lean();
    const results = { success: [], failed: [] };
    
    for (const device of devices) {
      try {
        // Create new session
        const session = new MCQTestSession({
          testId: test._id,
          deviceId: device._id,
          deviceName: device.name,
          status: 'pending',
          organizationId: test.organizationId,
          lockdown: {
            enabled: test.settings.lockdownMode
          }
        });
        
        if (test.settings.shuffleQuestions) {
          session.questionOrder = shuffleArray(test.questions.map(q => q._id));
        } else {
          session.questionOrder = test.questions.map(q => q._id);
        }
        
        await session.save();
        
        // Send command to device via CommandService
        if (device.isOnline) {
          await CommandService.sendCommand(device._id, 'start_mcq_test', {
            testId: test._id.toString(),
            sessionId: session._id.toString(),
            testTitle: test.title,
            duration: test.settings.duration,
            questionCount: test.questions.length,
            lockdownMode: test.settings.lockdownMode
          }, req.user?._id);
        }
        
        results.success.push({ deviceId: device._id, deviceName: device.name });
      } catch (err) {
        results.failed.push({ deviceId: device._id, deviceName: device.name, error: err.message });
      }
    }
    
    res.json({
      success: true,
      data: {
        message: `Retest assigned to ${results.success.length} devices`,
        results
      }
    });
    
  } catch (error) {
    logger.error({ error }, 'Retest error');
    res.status(500).json({ success: false, error: 'Failed to assign retest' });
  }
});

// ============================================================================
// Additional Features
// ============================================================================

// POST /api/mcq-tests/:id/duplicate - Duplicate a test
router.post('/:id/duplicate', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const originalTest = await MCQTest.findById(req.params.id);
    if (!originalTest) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    const { title } = req.body;
    
    // Create a copy of the test
    const duplicateData = originalTest.toObject();
    delete duplicateData._id;
    delete duplicateData.createdAt;
    delete duplicateData.updatedAt;
    delete duplicateData.stats;
    delete duplicateData.assignedDevices;
    delete duplicateData.assignedLabs;
    
    // Generate new question IDs
    duplicateData.questions = duplicateData.questions.map(q => {
      delete q._id;
      return q;
    });
    
    duplicateData.title = title || `${originalTest.title} (Copy)`;
    duplicateData.status = 'draft';
    duplicateData.createdBy = req.user?._id;
    duplicateData.organizationId = req.user?.organizationId;
    
    const newTest = new MCQTest(duplicateData);
    await newTest.save();
    
    res.status(201).json({ 
      success: true, 
      data: {
        test: newTest,
        message: 'Test duplicated successfully'
      }
    });
    
  } catch (error) {
    logger.error({ error }, 'Duplicate test error');
    res.status(500).json({ success: false, error: 'Failed to duplicate test' });
  }
});

// GET /api/mcq-tests/:id/preview - Get test preview for teachers
router.get('/:id/preview', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const test = await MCQTest.findById(req.params.id).lean();
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    // Return full test with correct answers for preview
    res.json({
      success: true,
      data: {
        test: {
          _id: test._id,
          title: test.title,
          description: test.description,
          subject: test.subject,
          instructions: test.instructions,
          settings: test.settings,
          questions: test.questions, // Include correct answers for preview
          questionCount: test.questions.length,
          totalPoints: test.questions.reduce((sum, q) => sum + (q.points || 1), 0)
        }
      }
    });
    
  } catch (error) {
    logger.error({ error }, 'Get preview error');
    res.status(500).json({ success: false, error: 'Failed to get preview' });
  }
});

// GET /api/mcq-tests/:id/live-status - Get live test status (optimized)
router.get('/:id/live-status', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const test = await MCQTest.findById(req.params.id).select('title status questions settings.duration').lean();
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    // Only select fields needed for live status display — skip full answers/violations arrays
    const sessions = await MCQTestSession.find({ testId: req.params.id })
      .populate('deviceId', 'name ip isOnline')
      .select('deviceName deviceId studentInfo status currentQuestionIndex startedAt lockdown.violationCount answers')
      .sort({ startedAt: -1 }).lean();
    
    const liveStatus = {
      testId: test._id,
      testTitle: test.title,
      status: test.status,
      totalAssigned: sessions.length,
      notStarted: sessions.filter(s => s.status === 'pending').length,
      inProgress: sessions.filter(s => s.status === 'in_progress').length,
      completed: sessions.filter(s => s.status === 'completed').length,
      timedOut: sessions.filter(s => s.status === 'timed_out').length,
      sessions: sessions.map(s => ({
        _id: s._id,
        deviceName: s.deviceName || s.deviceId?.name,
        deviceOnline: s.deviceId?.isOnline,
        studentInfo: s.studentInfo,
        status: s.status,
        currentQuestion: s.currentQuestionIndex + 1,
        totalQuestions: test.questions.length,
        progress: ((s.currentQuestionIndex + 1) / (test.questions.length || 1) * 100).toFixed(0),
        answeredCount: s.answers.length,
        startedAt: s.startedAt,
        timeRemaining: s.status === 'in_progress' && s.startedAt
          ? Math.max(0, test.settings.duration * 60 - Math.floor((Date.now() - new Date(s.startedAt).getTime()) / 1000))
          : null,
        violations: s.lockdown?.violationCount || 0
      }))
    };
    
    res.json({ success: true, data: { liveStatus } });
    
  } catch (error) {
    logger.error({ error }, 'Get live status error');
    res.status(500).json({ success: false, error: 'Failed to get live status' });
  }
});

// POST /api/mcq-tests/generate-questions - Generate questions using Gemini AI
router.post('/generate-questions', async (req, res) => {
  try {
    const { topic, content, count = 5, difficulty = 'medium' } = req.body;
    
    if (!topic && !content) {
      return res.status(400).json({ success: false, error: 'Topic or content required' });
    }
    
    // Use Gemini AI question generator (free API)
    
    const questions = await generateQuestions({
      topic,
      content,
      count: Math.min(count, 20),
      difficulty
    });
    
    res.json({
      success: true,
      data: {
        questions,
        message: `Generated ${questions.length} questions`,
        generatedAt: new Date().toISOString()
      }
    });
  } catch (error) {
    logger.error({ error }, 'Generate questions error');
    res.status(500).json({ success: false, error: 'Failed to generate questions' });
  }
});

// POST /api/mcq-tests/import-questions - Import questions from JSON
router.post('/import-questions', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const { questions, format = 'json' } = req.body;
    
    if (!questions || !Array.isArray(questions)) {
      return res.status(400).json({ success: false, error: 'Questions array required' });
    }
    
    const validatedQuestions = [];
    const errors = [];
    
    questions.forEach((q, idx) => {
      const question = {
        questionText: q.questionText || q.question || q.text || '',
        questionType: q.questionType || q.type || 'single',
        options: [],
        correctAnswers: [],
        points: q.points || 1,
        explanation: q.explanation || ''
      };
      
      // Parse options - support multiple formats
      if (Array.isArray(q.options)) {
        question.options = q.options.map((opt, optIdx) => ({
          id: opt.id || `opt_${optIdx}`,
          text: opt.text || opt.toString()
        }));
      } else if (q.a && q.b) {
        // Support format: { a: "option A", b: "option B", ... }
        ['a', 'b', 'c', 'd', 'e', 'f'].forEach((letter, optIdx) => {
          if (q[letter]) {
            question.options.push({ id: `opt_${optIdx}`, text: q[letter] });
          }
        });
      }
      
      // Parse correct answers
      if (Array.isArray(q.correctAnswers)) {
        question.correctAnswers = q.correctAnswers;
      } else if (q.correct !== undefined) {
        // Support format: { correct: 0 } or { correct: "a" }
        if (typeof q.correct === 'number') {
          question.correctAnswers = [`opt_${q.correct}`];
        } else if (typeof q.correct === 'string') {
          const letterIdx = q.correct.toLowerCase().charCodeAt(0) - 'a'.charCodeAt(0);
          question.correctAnswers = [`opt_${letterIdx}`];
        }
      } else if (q.answer !== undefined) {
        if (typeof q.answer === 'number') {
          question.correctAnswers = [`opt_${q.answer}`];
        } else if (typeof q.answer === 'string') {
          const letterIdx = q.answer.toLowerCase().charCodeAt(0) - 'a'.charCodeAt(0);
          question.correctAnswers = [`opt_${letterIdx}`];
        }
      }
      
      // Validate
      if (!question.questionText) {
        errors.push({ index: idx, error: 'Missing question text' });
      } else if (question.options.length < 2) {
        errors.push({ index: idx, error: 'At least 2 options required' });
      } else if (question.correctAnswers.length === 0) {
        errors.push({ index: idx, error: 'No correct answer specified' });
      } else {
        validatedQuestions.push(question);
      }
    });
    
    res.json({
      success: true,
      data: {
        importedCount: validatedQuestions.length,
        errorCount: errors.length,
        questions: validatedQuestions,
        errors
      }
    });
    
  } catch (error) {
    logger.error({ error }, 'Import questions error');
    res.status(500).json({ success: false, error: 'Failed to import questions' });
  }
});

// GET /api/mcq-tests/:id/export-questions - Export questions to JSON
router.get('/:id/export-questions', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const { format = 'json' } = req.query;
    
    const test = await MCQTest.findById(req.params.id).lean();
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    const exportData = {
      title: test.title,
      subject: test.subject,
      exportedAt: new Date().toISOString(),
      questionCount: test.questions.length,
      questions: test.questions.map((q, idx) => ({
        number: idx + 1,
        questionText: q.questionText,
        type: q.questionType,
        options: q.options.map(opt => ({
          id: opt.id,
          text: opt.text
        })),
        correctAnswers: q.correctAnswers,
        points: q.points,
        explanation: q.explanation || ''
      }))
    };
    
    if (format === 'download') {
      const filename = `${test.title.replace(/[^a-z0-9]/gi, '_')}_questions.json`;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(JSON.stringify(exportData, null, 2));
    } else {
      res.json({ success: true, data: exportData });
    }
    
  } catch (error) {
    logger.error({ error }, 'Export questions error');
    res.status(500).json({ success: false, error: 'Failed to export questions' });
  }
});

// POST /api/mcq-tests/:id/print-results - Get print-friendly results
router.get('/:id/print-results', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    const test = await MCQTest.findById(req.params.id).lean();
    if (!test) {
      return res.status(404).json({ success: false, error: 'Test not found' });
    }
    
    const sessions = await MCQTestSession.find({ 
      testId: req.params.id,
      status: 'completed'
    })
      .sort({ 'score.percentage': -1 })
      .populate('deviceId', 'name lab').lean();
    
    const printData = {
      test: {
        title: test.title,
        subject: test.subject,
        duration: test.settings.duration,
        passingScore: test.settings.passingScore,
        totalQuestions: test.questions.length,
        totalPoints: test.questions.reduce((sum, q) => sum + (q.points || 1), 0)
      },
      generatedAt: new Date().toLocaleString(),
      summary: {
        totalStudents: sessions.length,
        passed: sessions.filter(s => s.passed).length,
        failed: sessions.filter(s => !s.passed).length,
        averageScore: sessions.length > 0
          ? (sessions.reduce((acc, s) => acc + (s.score?.percentage || 0), 0) / sessions.length).toFixed(1)
          : 0,
        highestScore: sessions.length > 0 ? Math.max(...sessions.map(s => s.score?.percentage || 0)).toFixed(1) : 0,
        lowestScore: sessions.length > 0 ? Math.min(...sessions.map(s => s.score?.percentage || 0)).toFixed(1) : 0
      },
      results: sessions.map((s, idx) => ({
        rank: idx + 1,
        deviceName: s.deviceName || s.deviceId?.name,
        lab: s.deviceId?.lab || '-',
        studentName: s.studentInfo?.name || '-',
        rollNumber: s.studentInfo?.rollNumber || '-',
        score: s.score?.percentage?.toFixed(1) || 0,
        correct: s.score?.correct || 0,
        wrong: s.score?.wrong || 0,
        unanswered: s.score?.unanswered || 0,
        timeSpent: s.timeSpent ? `${Math.floor(s.timeSpent / 60)}:${(s.timeSpent % 60).toString().padStart(2, '0')}` : '-',
        passed: s.passed ? 'PASS' : 'FAIL',
        violations: s.lockdown?.violationCount || 0
      }))
    };
    
    res.json({ success: true, data: { printData } });
    
  } catch (error) {
    logger.error({ error }, 'Print results error');
    res.status(500).json({ success: false, error: 'Failed to get print results' });
  }
});

// (session/:sessionId/student-info and session/:sessionId/start moved to flexible auth section above)

module.exports = router;
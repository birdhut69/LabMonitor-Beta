const express = require('express');
const router = express.Router();
const BroadcastController = require('../controllers/broadcastController');
const { requireAuth, requireAuthOrDevice } = require('../middleware/jwtAuth');

// Basic auth middleware compatibility: use req.user if available
function requireTeacher(req, res, next) {
  const user = req.user || {};
  // Allow teacher, admin, and superadmin roles to start/stop broadcasts
  if (user.role === 'teacher' || user.role === 'admin' || user.role === 'superadmin') return next();
  return res.status(403).json({ error: 'Teacher role required' });
}

router.post('/start', requireAuth, requireTeacher, BroadcastController.startBroadcast);
router.post('/stop', requireAuth, requireTeacher, BroadcastController.stopBroadcast);
router.get('/status', requireAuth, BroadcastController.statusBroadcast);
// Active broadcast endpoints (used by frontend dashboard and agent)
router.get('/active', requireAuth, BroadcastController.getActiveBroadcast);
// Active broadcast for specific device — accepts device token since agents call this
router.get('/active/:deviceId', requireAuthOrDevice, (req, res, next) => {
  const handler = BroadcastController.getActiveBroadcastForDevice || BroadcastController.getActiveBroadcast;
  return handler(req, res, next);
});
// Broadcast history
router.get('/history', requireAuth, BroadcastController.getBroadcastHistory);
// Expose stats endpoint used by frontend dashboard
router.get('/stats', requireAuth, BroadcastController.getBroadcastStats);
// Force stop all broadcasts (teacher and above can stop)
router.post('/force-stop-all', requireAuth, requireTeacher, BroadcastController.forceStopAllBroadcasts);
// Validate exit PIN — agents call this (no user auth required, uses sessionId for scoping)
router.post('/validate-pin', BroadcastController.validatePin);

module.exports = router;
// NOTE: Removed duplicate/legacy route block — keep simple controller-backed routes above.

const express = require('express');
const router = express.Router();
const aiController = require('../controllers/aiController');
const { protect, tenantIsolation } = require('../middleware/auth');
const { requireEntitlement } = require('../middleware/entitlement');

// Food-logging AI only. AI Coach chat, daily suggestions, meal planner,
// shopping list, shakes, kitchen inventory and macro calculation were
// removed for Spark'd Sazon — Diana writes the menu, clients enter targets.

let photoUpload = (_req, _res, next) => next();
try {
  const multer = require('multer');
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 5 } });
  photoUpload = upload.fields([{ name: 'photos', maxCount: 5 }]);
} catch (_) {}

// One short voice clip (60 seconds max on the phone; 4 MB cap, under Vercel's body limit).
let audioUpload = (_req, _res, next) => next();
try {
  const multer = require('multer');
  audioUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 1 } }).single('audio');
} catch (_) {}

router.use(protect);
router.use(tenantIsolation);
router.use(requireEntitlement); // paywall: client data, same gate as /sazon

// POST /api/v1/ai/log-from-description - Parse natural language meal description into food items
router.post('/log-from-description', aiController.logFromDescription);

// POST /api/v1/ai/log-chat - Conversational meal logging with follow-up questions
router.post('/log-chat', photoUpload, aiController.logChat);

// POST /api/v1/ai/log-photo - One-shot photo-only meal logging
router.post('/log-photo', photoUpload, aiController.logPhoto);

// POST /api/v1/ai/transcribe - Voice clip to text when the browser can't transcribe
router.post('/transcribe', audioUpload, aiController.transcribe);

// POST /api/v1/ai/question-voice - One short follow-up in Diana's voice
router.post('/question-voice', aiController.questionVoice);

module.exports = router;

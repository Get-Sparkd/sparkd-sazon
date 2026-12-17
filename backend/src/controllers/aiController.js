const aiService = require('../services/aiService');
const { transcribeAudio } = require('../services/ai/transcribe');
const { synthesizeQuestion } = require('../services/ai/dianaVoice');
const Meal = require('../models/Meal');
const mixpanel = require('../config/mixpanel');

// ── Shared: fetch today's meals and compute consumed totals ──────────────────
async function getTodayConsumed(userId, tenantId) {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const endOfDay = new Date();
  endOfDay.setHours(23, 59, 59, 999);

  const todaysMeals = await Meal.find({
    userId,
    tenantId,
    timestamp: { $gte: startOfDay, $lte: endOfDay },
  });

    return todaysMeals.reduce(
      (acc, meal) => {
        const multiplier = meal.quantity / meal.foodItem.servingSize;
        return {
          calories: acc.calories + meal.foodItem.calories * multiplier,
          protein:  acc.protein  + meal.foodItem.protein  * multiplier,
          carbs:    acc.carbs    + meal.foodItem.carbs     * multiplier,
          fat:      acc.fat      + meal.foodItem.fat       * multiplier,
          fiber:    acc.fiber    + (meal.foodItem.fiber ?? 0) * multiplier,
        };
      },
    { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }
    );
}

// @desc    Conversational meal logging — asks follow-ups until ready to log
// @route   POST /api/v1/ai/log-chat
// @access  Private
const logChat = async (req, res, next) => {
  try {
    const { message = '', mealType = 'snack' } = req.body;
    let { history = [] } = req.body;

    // FormData uploads send history as a JSON string
    if (typeof history === 'string') {
      try {
        history = JSON.parse(history);
      } catch {
        history = [];
      }
    }
    if (!Array.isArray(history)) history = [];

    const photoFiles = req.files?.photos ?? [];
    const images = photoFiles.map((f) => ({ buffer: f.buffer, contentType: f.mimetype || 'image/jpeg' }));

    if (images.length > 5) {
      return res.status(400).json({ success: false, message: 'A maximum of 5 photos is allowed' });
    }

    if (!message.trim() && images.length === 0) {
      return res.status(400).json({ success: false, message: 'Message or at least one photo is required' });
    }

    const validTypes = ['breakfast', 'lunch', 'dinner', 'snack'];
    if (!validTypes.includes(mealType)) {
      return res.status(400).json({ success: false, message: 'Invalid meal type' });
    }

    // No database round trip before Diana answers: what was eaten
    // earlier does not change this order, and speed is the product.
    const result = await aiService.chatAndParseLog(message, history, mealType, undefined, images);

    res.status(200).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
};

// @desc    One-shot photo-only meal logging — no follow-up questions
// @route   POST /api/v1/ai/log-photo
// @access  Private
const logPhoto = async (req, res, next) => {
  try {
    const { mealType = 'snack' } = req.body;
    const photoFiles = req.files?.photos ?? [];
    const images = photoFiles.map((f) => ({ buffer: f.buffer, contentType: f.mimetype || 'image/jpeg' }));

    if (images.length === 0) {
      return res.status(400).json({ success: false, message: 'At least one photo is required' });
    }
    if (images.length > 5) {
      return res.status(400).json({ success: false, message: 'A maximum of 5 photos is allowed' });
    }

    const validTypes = ['breakfast', 'lunch', 'dinner', 'snack'];
    if (!validTypes.includes(mealType)) {
      return res.status(400).json({ success: false, message: 'Invalid meal type' });
    }

    const todayConsumed = await getTodayConsumed(req.user._id, req.tenantId);

    const result = await aiService.photoOnlyParseLog(mealType, todayConsumed, images);

    res.status(200).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
};

// @desc    Parse a natural language meal description into structured food items
// @route   POST /api/v1/ai/log-from-description
// @access  Private
const logFromDescription = async (req, res, next) => {
  try {
    const { description, mealType = 'snack' } = req.body;

    if (!description?.trim()) {
      return res.status(400).json({ success: false, message: 'Description is required' });
    }

    const validTypes = ['breakfast', 'lunch', 'dinner', 'snack'];
    if (!validTypes.includes(mealType)) {
      return res.status(400).json({ success: false, message: 'Invalid meal type' });
    }

    const items = await aiService.parseNaturalMealLog(description);

    res.status(200).json({ success: true, data: { items } });
  } catch (error) {
    next(error);
  }
};

// @desc    Turn a short voice clip into text (recorder fallback for the
//          mic where the browser cannot transcribe, e.g. iPhone home-screen app)
// @route   POST /api/v1/ai/transcribe  (multipart, field "audio")
// @access  Private
const transcribe = async (req, res, next) => {
  try {
    const file = req.file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      return res.status(400).json({ success: false, message: 'No audio was received. Try again, or type it below.' });
    }
    const text = await transcribeAudio({ buffer: file.buffer, mediaType: file.mimetype, userId: req.user._id, durationMs: Number(req.body?.durationMs) || undefined });
    res.status(200).json({ success: true, data: { text } });
  } catch (error) {
    if (error.statusCode && error.code) {
      return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    }
    next(error);
  }
};

// @desc    Read one short AI follow-up question in Diana's ElevenLabs voice
// @route   POST /api/v1/ai/question-voice  ({ text })
// @access  Private (auth + entitlement in aiRoutes; never a public TTS proxy)
const questionVoice = async (req, res, next) => {
  try {
    const result = await synthesizeQuestion(req.body?.text, req.user._id);
    res.set({
      'Content-Type': result.contentType,
      'Content-Length': result.audio.length,
      'Cache-Control': 'private, no-store',
      'X-Sazon-Voice-Model': result.modelId || '',
    });
    return res.status(200).send(result.audio);
  } catch (error) {
    if (error.statusCode && error.code) {
      return res.status(error.statusCode).json({
        success: false, code: error.code, message: error.message,
      });
    }
    return next(error);
  }
};

module.exports = { logFromDescription, logChat, logPhoto, transcribe, questionVoice };

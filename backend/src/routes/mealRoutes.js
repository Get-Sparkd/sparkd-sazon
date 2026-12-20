const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { GridFSBucket } = require('mongodb');
const { compressImage } = require('../utils/compressImage');
const mealController = require('../controllers/mealController');
const { protect, tenantIsolation } = require('../middleware/auth');
const { requireEntitlement } = require('../middleware/entitlement');
const Meal = require('../models/Meal');

// Optional multer for multipart uploads
let upload = null;
try {
  const multer = require('multer');
  upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
} catch (_) {}

const photoUpload = upload
  ? upload.fields([{ name: 'photos', maxCount: 10 }])
  : (_req, _res, next) => next();

// ─── GridFS helpers ───────────────────────────────────────────────────────────

async function uploadToGridFS({ buffer, filename, contentType, metadata }) {
  ({ buffer, filename, contentType } = await compressImage({ buffer, filename, contentType, metadata }));
  const db = mongoose.connection.db;
  const bucket = new GridFSBucket(db);
  return new Promise((resolve, reject) => {
    const stream = bucket.openUploadStream(filename, { contentType, metadata });
    stream.on('finish', () => resolve(stream.id));
    stream.on('error', reject);
    stream.end(buffer);
  });
}

async function deleteFromGridFS(fileId) {
  try {
    const db = mongoose.connection.db;
    const bucket = new GridFSBucket(db);
    await bucket.delete(new mongoose.Types.ObjectId(fileId));
  } catch (_) {}
}

function base64ToBuffer(data) {
  const match = data.match(/^data:([^;]+);base64,(.+)$/);
  const contentType = match?.[1] || 'application/octet-stream';
  const payload = (match?.[2] || data).replace(/\s/g, '');
  return { buffer: Buffer.from(payload, 'base64'), contentType };
}

// All routes are protected and tenant-isolated
router.use(protect);
router.use(tenantIsolation);
router.use(requireEntitlement); // paywall: client data, same gate as /sazon

router.route('/').get(mealController.getMeals).post(mealController.createMeal);

router
  .route('/:id')
  .put(mealController.updateMeal)
  .delete(mealController.deleteMeal);

// POST /api/v1/meals/:id/photos — upload photos to a meal
// Accepts multipart (field: photos) OR JSON with photoBase64List array
router.post('/:id/photos', photoUpload, async (req, res) => {
  try {
    const meal = await Meal.findOne({ _id: req.params.id, userId: req.user._id, tenantId: req.tenantId });
    if (!meal) return res.status(404).json({ success: false, message: 'Meal not found.' });

    const photoFiles = req.files?.photos ?? [];
    const photoBase64List = Array.isArray(req.body.photoBase64List) ? req.body.photoBase64List : null;

    if (photoFiles.length === 0 && !photoBase64List?.length) {
      return res.status(400).json({ success: false, message: 'No photos provided.' });
    }

    let uploads = [];
    if (photoFiles.length > 0) {
      uploads = await Promise.all(photoFiles.map(async (file, idx) => {
        const ext = (file.originalname || '').split('.').pop() || 'jpg';
        const filename = `meal-${meal._id}-${Date.now()}-${idx}.${ext}`;
        const fileId = await uploadToGridFS({
          buffer: file.buffer, filename, contentType: file.mimetype,
          metadata: { kind: 'meal_photo', mealId: meal._id, userId: req.user._id },
        });
        return { fileId, contentType: file.mimetype };
      }));
    } else {
      uploads = await Promise.all(photoBase64List.map(async (item, idx) => {
        const { buffer, contentType } = base64ToBuffer(item);
        const ext = contentType.split('/')[1] || 'jpg';
        const filename = `meal-${meal._id}-${Date.now()}-${idx}.${ext}`;
        const fileId = await uploadToGridFS({
          buffer, filename, contentType,
          metadata: { kind: 'meal_photo', mealId: meal._id, userId: req.user._id },
        });
        return { fileId, contentType };
      }));
    }

    meal.photoFileIds.push(...uploads.map(u => u.fileId));
    meal.photoContentTypes.push(...uploads.map(u => u.contentType));
    await meal.save();

    res.json({ success: true, data: meal });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// DELETE /api/v1/meals/:id/photos/:index — remove a photo by index
router.delete('/:id/photos/:index', async (req, res) => {
  try {
    const meal = await Meal.findOne({ _id: req.params.id, userId: req.user._id, tenantId: req.tenantId });
    if (!meal) return res.status(404).json({ success: false, message: 'Meal not found.' });

    const idx = Number(req.params.index);
    if (Number.isNaN(idx) || idx < 0 || idx >= meal.photoFileIds.length) {
      return res.status(404).json({ success: false, message: 'Photo not found.' });
    }

    const fileId = meal.photoFileIds[idx];
    await deleteFromGridFS(fileId);
    meal.photoFileIds.splice(idx, 1);
    meal.photoContentTypes.splice(idx, 1);
    await meal.save();

    res.json({ success: true, data: meal });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/v1/meals/:id/photos/:index — serve a meal photo from GridFS
router.get('/:id/photos/:index', async (req, res) => {
  try {
    const meal = await Meal.findOne({ _id: req.params.id, userId: req.user._id, tenantId: req.tenantId }).lean();
    const idx = Number(req.params.index);
    if (!meal || !Array.isArray(meal.photoFileIds) || Number.isNaN(idx) || idx < 0 || idx >= meal.photoFileIds.length) {
      return res.status(404).json({ success: false, message: 'Photo not found.' });
    }

    const db = mongoose.connection.db;
    const bucket = new GridFSBucket(db);
    const contentType = meal.photoContentTypes?.[idx] || 'image/jpeg';
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'public, max-age=86400');
    const stream = bucket.openDownloadStream(new mongoose.Types.ObjectId(meal.photoFileIds[idx]));
    stream.on('error', (err) => {
      if (res.headersSent) return res.end();
      res.status(err?.code === 'ENOENT' ? 404 : 500).json({ success: false, message: 'Photo not found.' });
    });
    stream.pipe(res);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;

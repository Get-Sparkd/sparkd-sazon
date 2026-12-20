/**
 * Recipe photos for Diana's Claude — the fix for "the app won't let me add
 * it". Claude can now finish the job itself, three ways, in the order it
 * should try them:
 *
 *   1. createPhotoUploadUrl — PRIMARY. A one-time, 15-minute, HMAC-signed
 *      URL plus the exact curl command. Any agent that can see the image
 *      file and run a shell (Claude Code, Cowork, a script) PUTs the raw
 *      file; no image bytes ever pass through the model or the MCP JSON.
 *   2. uploadRecipePhotoFromUrl — the photo already lives at a public
 *      https URL. The server fetches it with SSRF protection (https/443
 *      only, every DNS answer must be a public IP, the connection is
 *      pinned to a validated address, redirects re-validated, size and
 *      time capped).
 *   3. uploadRecipePhotoBase64 — small images only, for MCP clients that
 *      can attach bytes programmatically. A model should never try to
 *      type out megabytes of base64; the errors say so and point at (1).
 *
 * Storage is exactly the coach panel's: GridFS, photoIsCoachUpload=true
 * (a coach upload overrides the static book photo — sazonService
 * photoUrlFor), old referenced file deleted after the new one is saved.
 * Format is decided by magic bytes, never by
 * filename or a declared content type, dimensions are parsed from the
 * header and capped, and size is capped under Vercel's ~4.5 MB function
 * payload limit. The tool results tell Claude the resize command when a
 * photo is too big instead of sending Diana anywhere.
 *
 * Authorization matches the rest of the coach MCP (recipes.js): recipes
 * are the one global menu, so any valid coach token manages any recipe —
 * deliberately NOT recipe.coachId-scoped, because the seeded menu's owner
 * need not be the token's coach and scoping here would recreate the exact
 * "won't let me" failure. The signed URL is still bound to the issuing
 * coach + one recipe, and that coach is re-checked (role, active) when
 * the URL is redeemed.
 */
const crypto = require('crypto');
const dns = require('dns');
const https = require('https');
const net = require('net');
const mongoose = require('mongoose');
const { GridFSBucket } = require('mongodb');
const CoachRecipe = require('../models/CoachRecipe');
const PhotoUploadToken = require('../models/PhotoUploadToken');
const User = require('../models/User');
const sazon = require('../services/sazon/sazonService');
const { STATIC_MENU_PHOTOS } = require('../data/menu/staticPhotos');
const { publicWebUrl } = require('../config/env');
const { ToolError, notFound } = require('./errors');
const { audit } = require('./audit');
const { compressImage } = require('../utils/compressImage');

// Vercel functions reject request bodies over ~4.5 MB before Express runs.
// 4 MiB raw leaves room for headers; base64 inflates by 4/3 inside a
// JSON-RPC envelope, so 3 MiB decoded (~4.2 MB on the wire) is the ceiling.
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
const MAX_BASE64_PHOTO_BYTES = 3 * 1024 * 1024;
const UPLOAD_URL_TTL_SECONDS = 15 * 60;
const MAX_DIMENSION = 10000;
const MAX_PIXELS = 50_000_000;
const ACCEPTED_FORMATS = ['image/jpeg', 'image/png', 'image/webp'];
const PHOTO_UPLOAD_PATH = '/mcp/photo-upload'; // /mcp/(.*) rewrites to the backend (vercel.json)

const RESIZE_HINT =
  'Shrink it first, then retry: macOS `sips -Z 1600 -s format jpeg photo.jpg --out photo-small.jpg`, '
  + 'or ImageMagick `magick photo.jpg -resize "1600x1600>" -quality 82 photo-small.jpg`. '
  + 'About 1600px on the long side is plenty for a recipe card.';
const CONVERT_HINT =
  'Convert it to JPEG or WebP, then retry: macOS `sips -s format jpeg photo.heic --out photo.jpg`, '
  + 'or ImageMagick `magick photo.heic -quality 82 photo.jpg`.';

function photoError(code, message, { status = 400, ...details } = {}) {
  const err = new ToolError(code, message, details);
  err.statusCode = status;
  return err;
}
const tooLarge = (bytes, cap, field) => photoError(
  'photo_too_large',
  `That photo is ${bytes} bytes; the limit here is ${cap} bytes. ${RESIZE_HINT}`,
  { status: 413, field, bytes, maxBytes: cap, nextStep: RESIZE_HINT }
);

// ── Image sniffing (magic bytes + header dimensions, no decoder) ───────────

function jpegDimensions(buf) {
  let pos = 2; // past SOI
  while (pos + 4 <= buf.length) {
    if (buf[pos] !== 0xff) return null;
    let marker = buf[pos + 1];
    while (marker === 0xff && pos + 2 < buf.length) { pos += 1; marker = buf[pos + 1]; } // padding
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { pos += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null; // EOI / SOS before any frame header
    const length = buf.readUInt16BE(pos + 2);
    if (length < 2 || pos + 2 + length > buf.length) return null;
    // SOF0-15 except DHT (c4), JPG (c8), DAC (cc)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 7) return null;
      return { height: buf.readUInt16BE(pos + 5), width: buf.readUInt16BE(pos + 7) };
    }
    pos += 2 + length;
  }
  return null;
}

function webpDimensions(buf) {
  if (buf.length < 30) return null;
  const chunk = buf.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X') {
    return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  if (chunk === 'VP8 ') {
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (buf[20] !== 0x2f) return null;
    const [b0, b1, b2, b3] = [buf[21], buf[22], buf[23], buf[24]];
    return {
      width: (b0 | ((b1 & 0x3f) << 8)) + 1,
      height: ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10)) + 1,
    };
  }
  return null;
}

/**
 * Decide the real format from the bytes. Returns
 * { contentType, extension, width, height } or throws a ToolError whose
 * message is the next step. Filename / declared types are never trusted —
 * an SVG or HTML file renamed .jpg dies here, which also keeps scriptable
 * content out of an <img> route.
 */
function inspectImage(buf, field = 'photo') {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw photoError('invalid_input',
      'No image bytes arrived. Send the file itself (signed upload URL + curl), a public https image URL, or base64 of the file — not a filename or a description of the photo.',
      { field });
  }
  let info = null;
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    info = { contentType: 'image/jpeg', extension: 'jpg', ...jpegDimensions(buf) };
  } else if (buf.length >= 24
    && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    && buf.subarray(12, 16).toString('ascii') === 'IHDR') {
    info = { contentType: 'image/png', extension: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  } else if (buf.length >= 16
    && buf.subarray(0, 4).toString('ascii') === 'RIFF'
    && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    info = { contentType: 'image/webp', extension: 'webp', ...webpDimensions(buf) };
  }
  if (!info) {
    // Name the usual culprits so Claude converts instead of guessing.
    const brand = buf.length >= 12 ? buf.subarray(4, 12).toString('ascii') : '';
    const looksLike = /ftyp(hei[cfms]|mif1|avif)/.test(brand) ? ' It looks like HEIC/AVIF (a phone original).'
      : buf.subarray(0, 4).toString('ascii') === 'GIF8' ? ' It is a GIF.'
      : /^\s*(<\?xml|<svg|<!doctype|<html)/i.test(buf.subarray(0, 64).toString('utf8')) ? ' It is SVG/HTML text, not a photo.'
      : '';
    throw photoError('unsupported_image',
      `Those bytes are not a JPEG, PNG or WebP photo.${looksLike} ${CONVERT_HINT}`,
      { status: 415, field, acceptedFormats: ACCEPTED_FORMATS, nextStep: CONVERT_HINT });
  }
  if (!info.width || !info.height) {
    throw photoError('unsupported_image',
      `That ${info.contentType} header is truncated or corrupt (no readable dimensions). Re-export the photo and retry — ${CONVERT_HINT}`,
      { status: 415, field, acceptedFormats: ACCEPTED_FORMATS });
  }
  if (info.width > MAX_DIMENSION || info.height > MAX_DIMENSION || info.width * info.height > MAX_PIXELS) {
    throw photoError('photo_too_large',
      `That photo is ${info.width}x${info.height}px; recipe photos cap at ${MAX_DIMENSION}px a side / ${MAX_PIXELS / 1e6} megapixels. ${RESIZE_HINT}`,
      { status: 413, field, width: info.width, height: info.height, nextStep: RESIZE_HINT });
  }
  return info;
}

// ── Shared recipe lookup + GridFS store ─────────────────────────────────────

async function recipeOr404(recipeId) {
  if (!recipeId || !mongoose.isValidObjectId(recipeId)) throw notFound('Recipe', recipeId);
  const recipe = await CoachRecipe.findById(recipeId);
  if (!recipe) {
    throw photoError('not_found',
      `Recipe not found: ${recipeId}. Use an id from get_menu / list_recipes, or create the draft first, then add the photo.`,
      { status: 404, field: 'recipeId', id: String(recipeId) });
  }
  return recipe;
}

const bucket = () => new GridFSBucket(mongoose.connection.db);
const deleteFileQuietly = (fileId) =>
  (fileId ? bucket().delete(new mongoose.Types.ObjectId(fileId)).catch(() => {}) : Promise.resolve());

function photoResult(recipe, extra = {}) {
  const photoUrl = sazon.photoUrlFor(recipe);
  return {
    recipeId: String(recipe._id),
    name: recipe.name,
    status: recipe.status,
    hasPhoto: Boolean(photoUrl),
    // Relative to the API base, like every photoUrl in this app; clients
    // load it authenticated, so it is not a public link to hand out.
    photoUrl,
    photoIsCoachUpload: recipe.photoIsCoachUpload === true,
    ...extra,
  };
}

/**
 * The one write path all three upload methods share — the coach panel's
 * semantics (routes/sazonRoutes.js), ordered so a failure never leaves the
 * recipe pointing at a deleted file: upload new, save the recipe onto it,
 * then delete the old referenced file. No serializeCoachRecipe: a draft
 * whose foods are broken can still get its photo.
 */
async function storeRecipePhoto(coachId, recipe, buf, info, via) {
  // Compress before storing; info is updated to the stored (WebP) format
  // so the recipe's photoContentType and the result below stay truthful.
  const compressed = await compressImage({
    buffer: buf,
    filename: `sazon-recipe-${recipe._id}-${Date.now()}.${info.extension}`,
    contentType: info.contentType,
    metadata: { kind: 'sazon_recipe_photo', recipeId: recipe._id, userId: coachId, via },
  });
  buf = compressed.buffer;
  info = {
    ...info,
    contentType: compressed.contentType,
    extension: compressed.filename ? compressed.filename.split('.').pop() : info.extension,
    width: compressed.width || info.width,
    height: compressed.height || info.height,
  };
  const oldFileId = recipe.photoFileId;
  const fileId = await new Promise((resolve, reject) => {
    const stream = bucket().openUploadStream(
      `sazon-recipe-${recipe._id}-${Date.now()}.${info.extension}`,
      {
        contentType: info.contentType,
        // kind/recipeId/userId match the panel (seedMenu.classifyRecipePhotos
        // keys off the absence of metadata.sourceId); via is provenance only.
        metadata: { kind: 'sazon_recipe_photo', recipeId: recipe._id, userId: coachId, via },
      }
    );
    stream.on('finish', () => resolve(stream.id));
    stream.on('error', reject);
    stream.end(buf);
  });
  try {
    recipe.photoFileId = fileId;
    recipe.photoContentType = info.contentType;
    recipe.photoIsCoachUpload = true; // overrides any static book photo
    await recipe.save();
  } catch (err) {
    await deleteFileQuietly(fileId);
    throw err;
  }
  if (oldFileId && String(oldFileId) !== String(fileId)) await deleteFileQuietly(oldFileId);
  const warnings = [];
  if (Math.max(info.width, info.height) < 600) {
    warnings.push(`Only ${info.width}x${info.height}px — it will look soft on a recipe card. A ~1200-1600px version is better if Diana has one.`);
  }
  if (buf.length > 1_500_000) {
    warnings.push(`${(buf.length / 1048576).toFixed(1)} MB is heavy for a phone card (nothing here resizes server-side). It is saved; a ~1600px JPEG would load faster.`);
  }
  return photoResult(recipe, {
    uploaded: true,
    via,
    photo: { contentType: info.contentType, bytes: buf.length, width: info.width, height: info.height },
    ...(warnings.length ? { warnings } : {}),
    nextStep: recipe.status === 'published'
      ? 'Done — clients see this photo now (the URL is versioned, so no cache to clear).'
      : 'Photo saved on the draft. Publish the recipe when Diana agrees and clients will see it.',
  });
}

// ── 3. Base64 (small images; the signed URL is the main road) ───────────────

/**
 * { recipeId, base64?, dataUrl?, filename? } — exactly one of base64 /
 * dataUrl (a data: URL passed as base64 is also accepted). filename is a
 * label only; format comes from the bytes.
 */
async function uploadRecipePhotoBase64(coachId, { recipeId, base64, dataUrl } = {}) {
  const recipe = await recipeOr404(recipeId);
  if (base64 && dataUrl) {
    throw photoError('invalid_input', 'Send either base64 or dataUrl, not both.', { field: 'dataUrl' });
  }
  let text = String(dataUrl || base64 || '').trim();
  if (!text) {
    throw photoError('invalid_input',
      'No image sent. If you can run shell commands where the file is, call create_recipe_photo_upload_url and curl the file instead — that is the reliable path. Base64 here is only for a client that can attach the bytes for you.',
      { field: 'base64' });
  }
  const data = text.match(/^data:([^;,]*)(;base64)?,([\s\S]*)$/);
  if (data) {
    if (!data[2]) {
      throw photoError('invalid_input',
        'That data URL is not base64 (no ;base64). Send base64 of the JPEG/PNG/WebP file, or use create_recipe_photo_upload_url and curl the file.',
        { field: 'dataUrl' });
    }
    text = data[3]; // declared mediatype ignored on purpose; magic bytes decide
  }
  const compact = text.replace(/\s/g, '');
  // Cap before decoding so a giant string never becomes a giant Buffer.
  if (compact.length > Math.ceil(MAX_BASE64_PHOTO_BYTES / 3) * 4) {
    throw photoError('photo_too_large',
      `That base64 decodes past the ${MAX_BASE64_PHOTO_BYTES}-byte limit for this tool (the whole request must fit Vercel's ~4.5 MB ceiling). `
      + `Do not re-send it smaller by hand: call create_recipe_photo_upload_url and curl the file directly (up to ${MAX_PHOTO_BYTES} bytes). ${RESIZE_HINT}`,
      { status: 413, field: 'base64', maxBytes: MAX_BASE64_PHOTO_BYTES });
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 !== 0) {
    throw photoError('invalid_input',
      'That is not valid base64 of an image file (bad characters or padding — it was probably truncated in transit). '
      + 'Do not try to retype it: call create_recipe_photo_upload_url and curl the file, or upload_recipe_photo_from_url if it has a public https URL.',
      { field: 'base64' });
  }
  const buf = Buffer.from(compact, 'base64');
  if (buf.length > MAX_BASE64_PHOTO_BYTES) throw tooLarge(buf.length, MAX_BASE64_PHOTO_BYTES, 'base64');
  return storeRecipePhoto(coachId, recipe, buf, inspectImage(buf, 'base64'), 'mcp_base64');
}

// ── 1. One-time signed upload URL ────────────────────────────────────────────

// Domain-separated subkey: the app JWT secret itself never signs photo URLs,
// and a photo token can never be mistaken for (or forged into) a session JWT.
function signingKey() {
  const secret = String(process.env.JWT_SECRET || '');
  if (!secret) throw new Error('JWT_SECRET is not configured');
  return crypto.createHmac('sha256', secret).update('sparkd-sazon/mcp-photo-upload/v1').digest();
}
const sign = (payload) => crypto.createHmac('sha256', signingKey()).update(payload).digest('base64url');
const nonceHashOf = (nonce) => crypto.createHash('sha256').update(nonce).digest('hex');

function uploadOrigin(baseUrl) {
  if (baseUrl) return String(baseUrl).replace(/\/$/, '');
  // publicWebUrl: PUBLIC_WEB_URL, else the Vercel production/deployment
  // host — same origin Stripe returns and reset links use, and /mcp/(.*)
  // rewrites to this backend there. Its localhost fallback is the Vite
  // port, wrong for an API curl, so local dev gets the backend port.
  if (process.env.PUBLIC_WEB_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL) {
    return publicWebUrl();
  }
  return `http://localhost:${process.env.PORT || 8000}`;
}

/**
 * { recipeId } (+ internal { baseUrl } override for tests/integration).
 * Returns the signed URL and copy-paste curl for POSIX and PowerShell.
 */
async function createPhotoUploadUrl(coachId, { recipeId } = {}, { baseUrl, ttlSeconds = UPLOAD_URL_TTL_SECONDS } = {}) {
  const recipe = await recipeOr404(recipeId);
  const nonce = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  await PhotoUploadToken.create({
    nonceHash: nonceHashOf(nonce), coachId, recipeId: recipe._id, expiresAt,
  });
  const payload = Buffer.from(JSON.stringify({
    v: 1, coachId: String(coachId), recipeId: String(recipe._id),
    nonce, exp: Math.floor(expiresAt.getTime() / 1000),
  })).toString('base64url');
  const token = `${payload}.${sign(payload)}`;
  const uploadUrl = `${uploadOrigin(baseUrl)}${PHOTO_UPLOAD_PATH}/${token}`;
  return {
    recipeId: String(recipe._id),
    name: recipe.name,
    status: recipe.status,
    uploadUrl,
    // The same one-time URL opened in a phone browser is a tap-to-upload page.
    uploadPageUrl: uploadUrl,
    method: 'PUT',
    expiresAt: expiresAt.toISOString(),
    expiresInSeconds: ttlSeconds,
    oneTime: true,
    maxBytes: MAX_PHOTO_BYTES,
    acceptedFormats: ACCEPTED_FORMATS,
    curlCommand:
      `curl -fS -X PUT -H 'Content-Type: application/octet-stream' --data-binary @'/path/to/photo.jpg' '${uploadUrl}'`,
    powershellCommand:
      `curl.exe -fS -X PUT -H "Content-Type: application/octet-stream" --data-binary "@C:\\path\\to\\photo.jpg" "${uploadUrl}"`,
    instructions: [
      'Replace /path/to/photo.jpg with the real image file and run the curl command yourself — do not ask Diana to upload anything.',
      'Send the raw file as the body (exactly as written above): no multipart form, no JSON, no base64, no extra auth header. The URL is the credential.',
      `JPEG, PNG or WebP, at most ${MAX_PHOTO_BYTES} bytes. ${RESIZE_HINT}`,
      `Phone HEIC will be refused. ${CONVERT_HINT}`,
      'A 200 JSON response with "uploaded": true means the photo is on the recipe. A refused file (wrong format / too big) does NOT burn the URL — fix the file and curl again. A successful upload does: call this tool again for another photo.',
      `The URL expires in ${Math.round(ttlSeconds / 60)} minutes and works for this one recipe only. Treat it like a password until used: do not post it anywhere. On Diana's phone, send her uploadPageUrl instead of any command — it opens a simple pick-a-photo page.`,
    ],
  };
}

function verifyUploadToken(token) {
  const invalidUrl = () => photoError('invalid_upload_url',
    'That upload URL is not valid (truncated or altered in copy/paste is the usual cause). Call create_recipe_photo_upload_url for a fresh one and use it exactly as returned.',
    { status: 401, field: 'uploadUrl' });
  const [payload, signature, ...rest] = String(token || '').split('.');
  if (!payload || !signature || rest.length) throw invalidUrl();
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw invalidUrl();
  let claims;
  try { claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch (_) { throw invalidUrl(); }
  if (claims?.v !== 1 || !claims.nonce
    || !mongoose.isValidObjectId(claims.coachId) || !mongoose.isValidObjectId(claims.recipeId)) {
    throw invalidUrl();
  }
  if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now()) {
    throw photoError('upload_url_expired',
      'That upload link expired. Ask Claude for a fresh photo upload link (create_recipe_photo_upload_link) and try again.',
      { status: 410, field: 'uploadUrl' });
  }
  return claims;
}

/** Raw request body with a hard cap; JSON/urlencoded were eaten upstream. */
function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type === 'application/json' || type === 'application/x-www-form-urlencoded'
      || type.startsWith('multipart/')) {
      req.resume();
      return reject(photoError('invalid_input',
        `Send the raw image file as the body, not ${type || 'a form'}. Use the exact curl command from create_recipe_photo_upload_url (--data-binary @file, Content-Type: application/octet-stream).`,
        { status: 415, field: 'photo' }));
    }
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_PHOTO_BYTES) {
      req.resume(); // drain so the 413 reaches curl instead of a reset
      return reject(tooLarge(declared, MAX_PHOTO_BYTES, 'photo'));
    }
    const chunks = [];
    let bytes = 0;
    let settled = false;
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_PHOTO_BYTES) {
        if (!settled) { settled = true; reject(tooLarge(bytes, MAX_PHOTO_BYTES, 'photo')); }
        return; // keep draining, keep nothing
      }
      chunks.push(chunk);
    });
    req.on('end', () => { if (!settled) { settled = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', (err) => { if (!settled) { settled = true; reject(err); } });
  });
}

/**
 * PUT|POST /mcp/photo-upload/:token  (or /mcp/photo-upload with the token
 * as Authorization: Bearer, for clients that prefer headers). Mounted in
 * mcp/http.js — /mcp/(.*) already rewrites to the backend on Vercel, and
 * no coach MCP token is involved: the signed one-time URL is the whole
 * credential, scoped to one recipe. Image is validated BEFORE the nonce is
 * claimed, so a wrong-format curl can be fixed and retried on the same URL;
 * the claim itself is one atomic update, so races and replays lose.
 */
async function photoUploadHandler(req, res) {
  const started = Date.now();
  const header = String(req.headers.authorization || '');
  const token = req.params?.token
    || (header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '');
  // Morgan logs req.originalUrl on finish; the token must not land in logs.
  req.originalUrl = PHOTO_UPLOAD_PATH;
  let claims = null;
  let claimedAt = null;
  const fail = (err) => {
    if (claims) {
      audit({
        auth: { coachId: claims.coachId, tokenId: null }, tool: 'photo_upload_signed_url',
        kind: 'write', ok: false, errorCode: err.code || 'internal',
        durationMs: Date.now() - started, args: { recipeId: claims.recipeId }, transport: 'http',
      });
    }
    const known = err instanceof ToolError;
    if (!known) console.error('[mcp] photo upload failed:', err?.message);
    return res.status(known ? err.statusCode || 400 : 500).json({
      success: false,
      message: known ? err.message
        : 'The Sazon server hit an error saving that photo. Nothing was changed; call create_recipe_photo_upload_url and try the curl again.',
      error: { code: known ? err.code : 'internal', ...(known ? err.details : {}) },
    });
  };
  try {
    claims = verifyUploadToken(token);
    const [coach, recipe] = await Promise.all([
      User.findById(claims.coachId).select('_id role isActive').lean(),
      CoachRecipe.findById(claims.recipeId),
    ]);
    if (!coach || coach.role !== 'coach' || !coach.isActive) {
      throw photoError('invalid_upload_url',
        'The coach account behind that upload URL is no longer an active coach, so the URL is dead. A current coach MCP token must issue a new one.',
        { status: 401, field: 'uploadUrl' });
    }
    if (!recipe) {
      throw photoError('not_found',
        'That recipe no longer exists, so there is nothing to attach the photo to. Check get_menu / list_recipes for the current id.',
        { status: 404, field: 'recipeId', id: claims.recipeId });
    }
    const buf = await readRawBody(req);
    const info = inspectImage(buf);
    claimedAt = new Date();
    const claimed = await PhotoUploadToken.findOneAndUpdate(
      {
        nonceHash: nonceHashOf(claims.nonce), coachId: claims.coachId,
        recipeId: claims.recipeId, usedAt: null, expiresAt: { $gt: claimedAt },
      },
      { $set: { usedAt: claimedAt } },
      { new: true }
    ).lean();
    if (!claimed) {
      const row = await PhotoUploadToken.findOne({ nonceHash: nonceHashOf(claims.nonce) }).lean();
      throw row?.usedAt
        ? photoError('upload_url_used',
          'That upload URL was already used — each one accepts exactly one photo. If that upload was yours, the photo is saved; for a different photo call create_recipe_photo_upload_url again.',
          { status: 410, field: 'uploadUrl' })
        : photoError('upload_url_expired',
          'That upload URL is expired or no longer on record. Call create_recipe_photo_upload_url again and curl the same file to the new URL.',
          { status: 410, field: 'uploadUrl' });
    }
    let data;
    try {
      data = await storeRecipePhoto(coach._id, recipe, buf, info, 'mcp_signed_url');
    } catch (err) {
      // Server-side failure, not the caller's: hand the one-time URL back.
      await PhotoUploadToken.updateOne(
        { _id: claimed._id, usedAt: claimedAt }, { $set: { usedAt: null } }
      ).catch(() => {});
      throw err;
    }
    audit({
      auth: { coachId: claims.coachId, tokenId: null }, tool: 'photo_upload_signed_url',
      kind: 'write', ok: true, durationMs: Date.now() - started,
      args: { recipeId: claims.recipeId }, transport: 'http',
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return fail(err);
  }
}

// ── 2. Fetch from a public https URL (SSRF-hardened) ────────────────────────
//
// The URL comes from an authenticated coach tool, but Claude may be relaying
// a link from anywhere, so it is treated as hostile: https on 443 only, no
// credentials, hostname resolved by us, EVERY answer must be a public IP
// (a mixed public/private answer is a rebinding attempt), the socket is
// pinned to one validated address with agent:false so no pooled connection
// or second lookup can swap it (TLS still validates the real hostname),
// each redirect hop re-runs the whole check, and time/size/encoding are
// capped while streaming. Magic bytes have the last word, as everywhere.

const IPV4_PRIVATE = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
const ipv4Number = (ip) => ip.split('.').reduce((n, o) => ((n << 8) | Number(o)) >>> 0, 0);

function ipv6Groups(ip) {
  let text = String(ip).toLowerCase().split('%')[0]; // drop any zone id
  const v4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const n = ipv4Number(v4[1]);
    text = `${text.slice(0, v4.index)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = text.split('::');
  const left = head ? head.split(':').filter(Boolean) : [];
  const right = tail ? tail.split(':').filter(Boolean) : [];
  const groups = tail === undefined
    ? left
    : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.length === 8 ? groups.map((g) => parseInt(g, 16)) : null;
}

function isPublicIp(ip) {
  if (net.isIPv4(ip)) {
    const n = ipv4Number(ip);
    return !IPV4_PRIVATE.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      return (n & mask) === (ipv4Number(base) & mask);
    });
  }
  if (net.isIPv6(ip)) {
    const g = ipv6Groups(ip);
    if (!g || g.some((x) => !Number.isFinite(x))) return false;
    if ((g[0] & 0xe000) !== 0x2000) return false; // global unicast 2000::/3 only:
    // kills ::1, ::ffff:127.0.0.1, fc00::/7, fe80::/10, ff00::/8, 64:ff9b::, …
    if (g[0] === 0x2001 && g[1] < 0x0200) return false; // 2001::/23 special registry (Teredo, ORCHID…)
    if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation
    if (g[0] === 0x2002) return false; // 6to4 (embeds an arbitrary IPv4)
    if (g[0] === 0x3fff && (g[1] & 0xf000) === 0) return false; // 3fff::/20 documentation
    return true;
  }
  return false;
}

const fetchRefused = (why) => photoError('invalid_input',
  `${why} Give a direct public https link to the image file itself (not a page, a share link, or anything on a private network), `
  + 'or download the photo where you are and use create_recipe_photo_upload_url + curl — that always works.',
  { field: 'url' });

async function validatedTarget(rawUrl) {
  let url;
  try { url = new URL(rawUrl); } catch (_) { throw fetchRefused('That is not a valid URL.'); }
  if (url.protocol !== 'https:') throw fetchRefused('Only https image URLs are fetched.');
  if (url.username || url.password) throw fetchRefused('URLs with embedded credentials are not fetched.');
  if (url.port && url.port !== '443') throw fetchRefused('Only the standard https port (443) is fetched.');
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || host === 'localhost' || /\.(localhost|local|internal|home\.arpa)$/.test(host)) {
    throw fetchRefused('That hostname is not a public site.');
  }
  url.hash = '';
  let addresses;
  if (net.isIP(host)) {
    addresses = [{ address: host, family: net.isIPv6(host) ? 6 : 4 }];
  } else {
    try {
      addresses = await dns.promises.lookup(host, { all: true, verbatim: true });
    } catch (_) {
      throw fetchRefused(`That hostname does not resolve: ${host}.`);
    }
  }
  if (!addresses.length || !addresses.every((a) => isPublicIp(a.address))) {
    throw fetchRefused('That URL points at a private or reserved network address, so it will not be fetched.');
  }
  // Prefer IPv4 (serverless egress is happiest there); every answer is
  // already proven public, so the choice is reachability, not safety.
  return { url, host, pinned: addresses.find((a) => a.family === 4) || addresses[0] };
}

function fetchOnce({ url, host, pinned }, deadline) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      protocol: 'https:', hostname: host, port: 443,
      path: `${url.pathname}${url.search}`, method: 'GET', agent: false,
      servername: net.isIP(host) ? undefined : host,
      // Pin the socket to the address we validated: Node never re-resolves.
      lookup: (_hostname, options, callback) => {
        if (typeof options === 'function') { callback = options; options = {}; }
        if (options?.all) return callback(null, [pinned]);
        return callback(null, pinned.address, pinned.family);
      },
      headers: {
        Accept: 'image/jpeg,image/png,image/webp',
        'Accept-Encoding': 'identity',
        'User-Agent': 'SparkdSazon-PhotoFetch/1.0',
      },
    }, (res) => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.destroy();
        try { return resolve({ redirect: new URL(res.headers.location, url).toString() }); }
        catch (_) { return reject(fetchRefused('That URL redirects somewhere unparseable.')); }
      }
      if (status !== 200) {
        res.destroy();
        return reject(photoError('fetch_failed',
          `That image URL answered HTTP ${status}. A login-walled or expired link does this — download the photo where you are and use create_recipe_photo_upload_url + curl instead.`,
          { status: 400, field: 'url', upstreamStatus: status }));
      }
      const encoding = String(res.headers['content-encoding'] || 'identity').toLowerCase();
      if (encoding !== 'identity') {
        res.destroy();
        return reject(fetchRefused(`That server sent ${encoding}-encoded bytes despite being asked not to.`));
      }
      const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (type && ![...ACCEPTED_FORMATS, 'application/octet-stream'].includes(type)) {
        res.destroy();
        return reject(fetchRefused(`That URL serves ${type}, not an image file (a web page or share link, most likely).`));
      }
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > MAX_PHOTO_BYTES) {
        res.destroy();
        return reject(tooLarge(declared, MAX_PHOTO_BYTES, 'url'));
      }
      const chunks = [];
      let bytes = 0;
      res.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > MAX_PHOTO_BYTES) { res.destroy(); reject(tooLarge(bytes, MAX_PHOTO_BYTES, 'url')); return; }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ buffer: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.setTimeout(Math.max(1, deadline - Date.now()), () => req.destroy(Object.assign(
      new Error('photo fetch timed out'), { code: 'PHOTO_FETCH_TIMEOUT' }
    )));
    req.on('error', (err) => reject(err instanceof ToolError ? err : photoError('fetch_failed',
      err?.code === 'PHOTO_FETCH_TIMEOUT'
        ? 'That image URL took too long to answer. Download the photo where you are and use create_recipe_photo_upload_url + curl.'
        : 'That image URL could not be reached over https (connection or certificate problem). Download the photo where you are and use create_recipe_photo_upload_url + curl.',
      { field: 'url' })));
    req.end();
  });
}

/** { recipeId, url } — public https image, max 3 redirects, 15s overall. */
async function uploadRecipePhotoFromUrl(coachId, { recipeId, url } = {}) {
  const recipe = await recipeOr404(recipeId);
  if (!url || typeof url !== 'string') throw fetchRefused('No image URL was given.');
  const deadline = Date.now() + 15_000;
  let current = url;
  for (let hop = 0; hop <= 3; hop += 1) {
    if (Date.now() >= deadline) break;
    const result = await fetchOnce(await validatedTarget(current), deadline);
    if (result.buffer) {
      return storeRecipePhoto(coachId, recipe, result.buffer, inspectImage(result.buffer, 'url'), 'mcp_url');
    }
    current = result.redirect; // re-validated from scratch next hop
  }
  throw fetchRefused('That URL redirects too many times or took too long.');
}

// ── Remove ───────────────────────────────────────────────────────────────────

/**
 * Removes Diana's uploaded photo. Idempotent, and honest about book photos:
 * photoUrlFor serves the static book file by externalId alone, so removing
 * an upload from a book recipe reverts to the book photo — there is no
 * "no photo" state for those 55, only "replace it". The seeded GridFS
 * archive is never deleted here.
 */
async function removeRecipePhoto(_coachId, { recipeId } = {}) {
  const recipe = await recipeOr404(recipeId);
  const bookPhoto = STATIC_MENU_PHOTOS.has(recipe.externalId);
  if (recipe.photoIsCoachUpload !== true || !recipe.photoFileId) {
    return photoResult(recipe, {
      removed: false,
      nextStep: bookPhoto
        ? 'Nothing to remove: this is the built-in book photo, which cannot be switched off. Upload a replacement photo to override it.'
        : 'Nothing to remove: this recipe has no uploaded photo.',
    });
  }
  const fileId = recipe.photoFileId;
  recipe.photoFileId = null;
  recipe.photoContentType = null;
  recipe.photoIsCoachUpload = null;
  await recipe.save();
  await deleteFileQuietly(fileId);
  return photoResult(recipe, {
    removed: true,
    revertedToBookPhoto: bookPhoto,
    nextStep: bookPhoto
      ? 'Uploaded photo removed; the built-in book photo shows again. Upload another photo any time to override it.'
      : 'Photo removed. The recipe has no photo until you upload one.',
  });
}

// ── Phone upload link: tap, pick photo, done ────────────────────────────────
//
// The screenshot reality: Diana is on her phone in Claude, which cannot run
// curl or send attachment bytes. So the same one-time signed token also
// opens a standalone page (backend HTML, no SPA, no login): she taps the
// link Claude sends her, picks the photo, and the page POSTs the raw file
// to the very same one-time URL. The page re-encodes through a canvas when
// the browser can decode the pick — that is what makes iPhone HEIC work
// (Safari decodes it), shrinks a 12 MP original to ~1600 px, and strips
// EXIF/location as a side effect. If decoding fails, a JPEG/PNG/WebP goes
// up as-is and the server's magic-byte check still has the last word.

const UPLOAD_LINK_TTL_SECONDS = 60 * 60;

async function createPhotoUploadLink(coachId, { recipeId } = {}, opts = {}) {
  const out = await createPhotoUploadUrl(coachId, { recipeId }, { ttlSeconds: UPLOAD_LINK_TTL_SECONDS, ...opts });
  return {
    recipeId: out.recipeId, name: out.name, status: out.status,
    uploadLink: out.uploadPageUrl,
    expiresAt: out.expiresAt, expiresInSeconds: out.expiresInSeconds, oneTime: true,
    instructions: 'Send Diana this link exactly as it is, in one short line: tap it, pick the recipe photo, done. '
      + 'No login, no app, iPhone photos fine. It works once, for this recipe only, for an hour — treat it like a '
      + 'password and do not post it anywhere else. Afterwards check get_recipe_photo_status; ask for a fresh link '
      + 'if it expired or she wants a different photo.',
  };
}

async function recipePhotoStatus({ recipeId } = {}) {
  const recipe = await recipeOr404(recipeId);
  const pending = await PhotoUploadToken.findOne({
    recipeId: recipe._id, usedAt: null, expiresAt: { $gt: new Date() },
  }).sort({ createdAt: -1 }).lean();
  return photoResult(recipe, {
    pendingUploadLink: pending ? { expiresAt: pending.expiresAt } : null,
    note: recipe.photoIsCoachUpload === true
      ? 'Diana\'s uploaded photo is on the recipe.'
      : sazon.photoUrlFor(recipe)
        ? 'The built-in book photo is showing; an upload would override it.'
        : pending
          ? 'No photo yet — an upload link is still open (see pendingUploadLink).'
          : 'No photo yet. create_recipe_photo_upload_link gives Diana a tap-to-upload link.',
  });
}

const escapeHtml = (t) => String(t || '').replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function uploadPageHtml({ recipeName, state = 'ready', message = '' }) {
  const body = state === 'ready' ? `
    <p class="sub">Add the photo for</p>
    <h1>${escapeHtml(recipeName)}</h1>
    <img id="preview" alt="" hidden>
    <label class="btn" for="photo" id="pick">Pick the photo</label>
    <input id="photo" type="file" accept="image/*" hidden>
    <button class="btn" id="send" hidden>Use this photo</button>
    <p id="status" role="status"></p>
    <p class="fine">One photo, just for this recipe. iPhone photos are fine.</p>`
    : `<h1>${state === 'done' ? 'Photo saved' : 'This link no longer works'}</h1>
    <p class="sub">${escapeHtml(message)}</p>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>Spark'd Sazon — recipe photo</title>
<style>
  *{box-sizing:border-box} body{margin:0;min-height:100svh;display:grid;place-items:center;
  background:#fff;color:#111;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;padding:24px}
  main{width:100%;max-width:420px;text-align:center}
  .brand{letter-spacing:.35em;font-size:12px;text-transform:uppercase}
  .rule{height:1px;background:#c9a45c;margin:14px auto 34px;width:72px}
  .sub{color:#666;margin:0 0 6px} h1{font-family:Georgia,serif;font-weight:500;font-size:30px;margin:0 0 26px}
  #preview{width:100%;max-height:52svh;object-fit:cover;border-radius:18px;margin-bottom:18px}
  .btn{display:block;width:100%;padding:17px;border:0;border-radius:999px;background:#5c1220;color:#fff;
  font-size:17px;font-weight:600;cursor:pointer;text-align:center}
  .btn[disabled]{opacity:.55} #status{min-height:24px;color:#5c1220;margin:16px 0 4px}
  .fine{color:#888;font-size:13px}
</style></head><body><main>
<div class="brand">Spark'd Sazon</div><div class="rule"></div>${body}
</main>
<script>
(function(){
  var input=document.getElementById('photo'); if(!input) return;
  var preview=document.getElementById('preview'), send=document.getElementById('send'),
      pick=document.getElementById('pick'), status=document.getElementById('status'), file=null;
  input.addEventListener('change',function(){
    file=input.files&&input.files[0]; if(!file) return;
    preview.src=URL.createObjectURL(file); preview.hidden=false;
    pick.textContent='Pick a different photo'; send.hidden=false; status.textContent='';
  });
  function shrink(f){
    // Canvas re-encode: HEIC Safari can decode becomes JPEG, big originals
    // shrink to card size, EXIF/location do not ride along.
    return new Promise(function(resolve){
      var img=new Image(), url=URL.createObjectURL(f);
      img.onload=function(){
        try{
          var scale=Math.min(1,1600/Math.max(img.naturalWidth,img.naturalHeight));
          var c=document.createElement('canvas');
          c.width=Math.round(img.naturalWidth*scale); c.height=Math.round(img.naturalHeight*scale);
          c.getContext('2d').drawImage(img,0,0,c.width,c.height);
          c.toBlob(function(b){ URL.revokeObjectURL(url); resolve(b||f); },'image/jpeg',0.85);
        }catch(e){ URL.revokeObjectURL(url); resolve(f); }
      };
      img.onerror=function(){ URL.revokeObjectURL(url); resolve(f); };
      img.src=url;
    });
  }
  send.addEventListener('click',async function(){
    if(!file) return;
    send.disabled=true; status.textContent='Uploading…';
    try{
      var body=await shrink(file);
      var res=await fetch(location.pathname,{method:'POST',
        headers:{'Content-Type':'application/octet-stream'},body:body});
      var data=await res.json().catch(function(){return{}});
      if(res.ok&&data.success){
        document.querySelector('main').innerHTML=
          '<div class="brand">Spark\\'d Sazon</div><div class="rule"></div>'+
          '<h1>Photo saved</h1><p class="sub">That\\'s it — you can close this and go back to Claude.</p>';
        return;
      }
      status.textContent=data.message||'That photo could not be uploaded. Try another one.';
    }catch(e){ status.textContent='Upload failed — check your connection and try again.'; }
    send.disabled=false;
  });
})();
</script></body></html>`;
}

/** GET /mcp/photo-upload/:token — the page. Never burns the token. */
async function photoUploadPageHandler(req, res) {
  req.originalUrl = PHOTO_UPLOAD_PATH; // the token must not land in logs
  res.set({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    // Overrides helmet for this one self-contained page (inline style/script,
    // blob preview, POST back to itself, nothing external).
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src blob:; connect-src 'self'; base-uri 'none'; form-action 'none'",
  });
  const dead = (status, message) => res.status(status).send(uploadPageHtml({ state: 'dead', message }));
  let claims;
  try { claims = verifyUploadToken(req.params?.token); } catch (err) {
    return dead(err.statusCode || 401,
      err.code === 'upload_url_expired'
        ? 'This photo link expired. Ask Claude for a fresh one.'
        : 'This photo link is not valid. Ask Claude for a fresh one.');
  }
  const [row, recipe, coach] = await Promise.all([
    PhotoUploadToken.findOne({ nonceHash: nonceHashOf(claims.nonce) }).lean(),
    CoachRecipe.findById(claims.recipeId).select('name').lean(),
    User.findById(claims.coachId).select('_id role isActive').lean(),
  ]);
  if (!coach || coach.role !== 'coach' || !coach.isActive || !recipe || !row) {
    return dead(410, 'This photo link is no longer on record. Ask Claude for a fresh one.');
  }
  if (row.usedAt) {
    return res.status(200).send(uploadPageHtml({
      state: 'done', message: `The photo for ${recipe.name} is already saved. You can close this.`,
    }));
  }
  if (row.expiresAt <= new Date()) return dead(410, 'This photo link expired. Ask Claude for a fresh one.');
  return res.status(200).send(uploadPageHtml({ recipeName: recipe.name }));
}


module.exports = {
  uploadRecipePhotoBase64,
  createPhotoUploadUrl,
  uploadRecipePhotoFromUrl,
  removeRecipePhoto,
  photoUploadHandler,
  photoUploadPageHandler,
  createPhotoUploadLink,
  recipePhotoStatus,
  UPLOAD_LINK_TTL_SECONDS,
  inspectImage,
  MAX_PHOTO_BYTES,
  MAX_BASE64_PHOTO_BYTES,
  UPLOAD_URL_TTL_SECONDS,
  ACCEPTED_FORMATS,
  PHOTO_UPLOAD_PATH,
  // For tests: the SSRF and token decisions, without a DB or a socket.
  _internals: { isPublicIp, ipv6Groups, validatedTarget, verifyUploadToken, uploadOrigin },
};

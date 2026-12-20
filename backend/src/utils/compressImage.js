const sharp = require('sharp');

// Images are stored in GridFS exactly as uploaded, so a full-resolution
// phone photo (several MB) costs that much database space forever. Every
// GridFS upload path runs its buffer through here first: re-encode to
// WebP at a display-sized resolution. Compression is best-effort — any
// failure returns the original bytes so an upload can never break
// because of it. Non-images (audio, video, anything else) pass through
// untouched; SVG is left alone because re-encoding would rasterize it.

const MAX_DIMENSION = 1200;
const AVATAR_DIMENSION = 512;
const WEBP_QUALITY = 80;

function withWebpExtension(filename) {
  if (!filename || typeof filename !== 'string') return filename;
  return /\.[^.]+$/.test(filename)
    ? filename.replace(/\.[^.]+$/, '.webp')
    : `${filename}.webp`;
}

async function compressImage({ buffer, filename, contentType, metadata } = {}) {
  const original = { buffer, filename, contentType };
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) return original;
  const type = typeof contentType === 'string' ? contentType.toLowerCase() : '';
  if (!type.startsWith('image/') || type.includes('svg')) return original;

  try {
    const maxDimension = metadata && metadata.kind === 'avatar' ? AVATAR_DIMENSION : MAX_DIMENSION;
    // animated: true keeps multi-frame GIFs animated in the WebP output.
    const result = await sharp(buffer, { animated: true })
      .rotate()
      .resize({ width: maxDimension, height: maxDimension, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer({ resolveWithObject: true });
    return {
      buffer: result.data,
      filename: withWebpExtension(filename),
      contentType: 'image/webp',
      width: result.info.width,
      height: result.info.height,
    };
  } catch (_) {
    return original;
  }
}

module.exports = { compressImage };

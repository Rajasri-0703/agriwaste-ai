import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const ALLOWED_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB

export function parseBase64Image(dataUrlOrBase64: string, fallbackMime = 'image/jpeg'): {
  mimeType: string;
  base64: string;
  ext: string;
} {
  let mimeType = fallbackMime.toLowerCase();
  let base64 = dataUrlOrBase64.trim();

  const match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/s.exec(base64);
  if (match) {
    mimeType = match[1].toLowerCase();
    base64 = match[2];
  }

  const ext = ALLOWED_MIME_TO_EXT[mimeType];
  if (!ext) {
    throw new Error('Unsupported image format. Please upload JPG, PNG, or WebP.');
  }

  const approxBytes = Math.ceil((base64.length * 3) / 4);
  if (approxBytes === 0 || approxBytes > MAX_IMAGE_BYTES) {
    throw new Error('Image must be non-empty and under 8 MB.');
  }

  return { mimeType: ext === 'jpg' ? 'image/jpeg' : mimeType, base64, ext };
}

export function saveUploadedImage(dataUrlOrBase64: string, fallbackMime = 'image/jpeg'): {
  imagePath: string;
  mimeType: string;
  base64: string;
} {
  const { mimeType, base64, ext } = parseBase64Image(dataUrlOrBase64, fallbackMime);
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error('Invalid image file size.');
  }

  const filename = `${crypto.randomUUID()}.${ext}`;
  const fullPath = path.resolve(UPLOADS_DIR, filename);
  if (!fullPath.startsWith(UPLOADS_DIR + path.sep)) {
    throw new Error('Invalid upload path.');
  }

  fs.writeFileSync(fullPath, buffer);
  return {
    imagePath: `/api/uploads/${filename}`,
    mimeType,
    base64,
  };
}

export function resolveSafeUploadFile(filename: string): string | null {
  if (!/^[a-zA-Z0-9-]+\.(jpg|jpeg|png|webp)$/.test(filename)) {
    return null;
  }
  const resolved = path.resolve(UPLOADS_DIR, filename);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolved)) {
    return null;
  }
  return resolved;
}

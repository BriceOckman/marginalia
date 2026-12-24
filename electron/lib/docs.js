import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import mammoth from 'mammoth';

import { assertInside } from './paths.js';

/**
 * Where converted DOCX HTML is cached. Resolved lazily so this module can be
 * exercised in tests without pulling in Electron.
 */
async function defaultCacheDir() {
  const { cacheDir } = await import('./settings.js');
  return cacheDir();
}

const SUPPORTED = ['pdf', 'html', 'htm', 'xhtml', 'docx'];

export function listSupported() {
  return SUPPORTED;
}

export function docTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase().replace('.', '');
  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx') return 'docx';
  if (['html', 'htm', 'xhtml'].includes(ext)) return 'html';
  if (ext === 'doc') {
    throw new Error(
      'Legacy .doc files are not supported. Open it in Word and save as .docx first.'
    );
  }
  throw new Error(`Unsupported file type: .${ext}`);
}

function hashBuffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};

/**
 * Standalone HTML files usually reference images sitting next to them. The
 * renderer runs on a custom scheme with no filesystem access, so local images
 * are inlined as data URIs at load time.
 */
/** Total bytes of local images inlined into one HTML document. */
const MAX_INLINED_IMAGE_TOTAL = 32 * 1024 * 1024;

function inlineLocalImages(html, baseDir) {
  let inlinedTotal = 0;
  return html.replace(/(<img\b[^>]*?\ssrc\s*=\s*)(["'])(.*?)\2/gi, (match, prefix, quote, src) => {
    if (/^(data:|https?:|\/\/)/i.test(src)) return match;
    try {
      const abs = assertInside(baseDir, path.resolve(baseDir, decodeURIComponent(src)));
      if (!fs.existsSync(abs)) return match;
      const stat = fs.statSync(abs);
      if (stat.size > 8 * 1024 * 1024) return match;
      if (inlinedTotal + stat.size > MAX_INLINED_IMAGE_TOTAL) return match;
      inlinedTotal += stat.size;
      const mime = MIME_BY_EXT[path.extname(abs).toLowerCase()];
      if (!mime) return match;
      const b64 = fs.readFileSync(abs).toString('base64');
      return `${prefix}${quote}data:${mime};base64,${b64}${quote}`;
    } catch {
      return match;
    }
  });
}

const MAX_DOCX_IMAGES = 100;
const MAX_DOCX_IMAGE_BYTES = 32 * 1024 * 1024;

async function convertDocx(buffer, contentHash, cacheDirPath) {
  let imageCount = 0;
  let imageBytes = 0;
  fs.mkdirSync(cacheDirPath, { recursive: true });
  const cached = path.join(cacheDirPath, `${contentHash}.html`);
  if (fs.existsSync(cached)) {
    return { html: fs.readFileSync(cached, 'utf8'), fromCache: true, cachePath: cached };
  }

  const result = await mammoth.convertToHtml(
    { buffer },
    {
      styleMap: [
        "p[style-name='Title'] => h1.doc-title:fresh",
        "p[style-name='Subtitle'] => p.doc-subtitle:fresh",
        "p[style-name='Quote'] => blockquote:fresh",
        "p[style-name='Intense Quote'] => blockquote.intense:fresh",
        'u => u',
        'strike => s',
      ],
      convertImage: mammoth.images.imgElement(async (image) => {
        // A hostile DOCX can carry thousands of images or a few enormous
        // ones; past the caps the image is dropped, not inlined.
        imageCount += 1;
        const base64 = await image.read('base64');
        imageBytes += base64.length;
        if (imageCount > MAX_DOCX_IMAGES || imageBytes > MAX_DOCX_IMAGE_BYTES) return { src: '' };
        return { src: `data:${image.contentType};base64,${base64}` };
      }),
    }
  );

  fs.writeFileSync(cached, result.value, 'utf8');
  return {
    html: result.value,
    fromCache: false,
    cachePath: cached,
    messages: result.messages.map((m) => `${m.type}: ${m.message}`),
  };
}

/**
 * Returns a uniform document descriptor. PDFs come back as raw bytes for
 * pdf.js; DOCX and HTML come back as an HTML string the renderer sanitizes.
 */
/** Per-type size caps: the whole file is read into memory and parsed. */
const MAX_FILE_BYTES = { pdf: 100 * 1024 * 1024, docx: 50 * 1024 * 1024, html: 50 * 1024 * 1024 };

export async function loadDocument(filePath, { cacheDir } = {}) {
  if (!fs.existsSync(filePath)) throw new Error(`File not found: ${filePath}`);

  const docType = docTypeFor(filePath);
  const fileSize = fs.statSync(filePath).size;
  if (fileSize > MAX_FILE_BYTES[docType]) {
    throw new Error(
      `This ${docType.toUpperCase()} is ${(fileSize / 1024 / 1024).toFixed(0)} MB — over the ${MAX_FILE_BYTES[docType] / 1024 / 1024} MB limit Marginalia will open.`
    );
  }
  const buffer = fs.readFileSync(filePath);
  const contentHash = hashBuffer(buffer);
  const stat = fs.statSync(filePath);

  const base = {
    path: filePath,
    name: path.basename(filePath),
    docType,
    contentHash,
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
  };

  if (docType === 'pdf') {
    return { ...base, bytes: new Uint8Array(buffer) };
  }

  if (docType === 'docx') {
    const converted = await convertDocx(buffer, contentHash, cacheDir ?? (await defaultCacheDir()));
    return {
      ...base,
      html: converted.html,
      conversion: {
        engine: 'mammoth',
        fromCache: converted.fromCache,
        cachePath: converted.cachePath,
        messages: converted.messages ?? [],
      },
    };
  }

  const raw = buffer.toString('utf8');
  return { ...base, html: inlineLocalImages(raw, path.dirname(filePath)) };
}

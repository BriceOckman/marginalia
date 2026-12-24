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
function inlineLocalImages(html, baseDir) {
  return html.replace(/(<img\b[^>]*?\ssrc\s*=\s*)(["'])(.*?)\2/gi, (match, prefix, quote, src) => {
    if (/^(data:|https?:|\/\/)/i.test(src)) return match;
    try {
      const abs = assertInside(baseDir, path.resolve(baseDir, decodeURIComponent(src)));
      if (!fs.existsSync(abs)) return match;
      const stat = fs.statSync(abs);
      if (stat.size > 8 * 1024 * 1024) return match;
      const mime = MIME_BY_EXT[path.extname(abs).toLowerCase()];
      if (!mime) return match;
      const b64 = fs.readFileSync(abs).toString('base64');
      return `${prefix}${quote}data:${mime};base64,${b64}${quote}`;
    } catch {
      return match;
    }
  });
}

async function convertDocx(buffer, contentHash, cacheDirPath) {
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
        const base64 = await image.read('base64');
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
export async function loadDocument(filePath, { cacheDir } = {}) {
  if (!fs.existsSync(filePath)) throw new Error(`File not found: ${filePath}`);

  const docType = docTypeFor(filePath);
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
